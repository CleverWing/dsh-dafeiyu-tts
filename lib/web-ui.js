/**
 * DSH Web UI 设置面板 + 浏览器朗读交互层（零外部依赖，可嵌入 DSH 宿主或独立启动）。
 *
 * 核心体验（针对社区真实痛点逐项补齐）：
 * - 宿主保存密钥，设置页只显示是否已配置
 * - 每条 AI 回复自动挂载「▶ 朗读 / ⏹ 停止 / ⬇ 下载」按钮
 * - IndexedDB 本地音频缓存：命中后重听、下载不再请求合成
 * - 即时打断（Esc 或切句立即 AbortController.abort() 中止云端流与播放）
 * - 蓝牙耳机防吞字：播前/播后自动补齐可配置 120ms 静音缓冲（Web Audio API），播完释放 AudioContext
 * - 按会话绑定独立音色、自动朗读开关、安静模式、跳过代码块/URL/文件路径与一键导出诊断信息
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { DEFAULT_BASE_URL, filterReplyForSpeech } from './client.js';

const pkg = createRequire(import.meta.url)('../package.json');

export const CLIENT_OVERLAY_JS = `(() => {
  'use strict';
  if (window.__dafeiyuTtsOverlayLoaded) return;
  window.__dafeiyuTtsOverlayLoaded = true;

  const API_BASE = window.__DAFEIYU_TTS_API_BASE__ || '/dafeiyu-tts';
  const DB_NAME = 'dafeiyu_tts_audio_cache_v1';
  const STORE_NAME = 'clips';
  const MAX_CACHE_ENTRIES = 120;

  let cfg = {
    defaultVoice: 'deepseek', format: 'mp3', speed: 1.0,
    autoRead: false, quietMode: false, maxAutoReadChars: 180,
    bluetoothPreRollMs: 120, sessionVoices: {}, keyConfigured: false,
  };
  let active = null;
  let lastClip = null;

  function openCacheDb() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = req.onblocked = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function cacheGet(key) {
    // IndexedDB 被禁用或尚未写完时，重听和下载最近一条也不必重新合成。
    if (lastClip?.key === key) return lastClip;
    const db = await openCacheDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function cachePut(key, blob, mime) {
    lastClip = { key, blob, mime };
    const db = await openCacheDb();
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ key, blob, mime, ts: Date.now() });
      const countReq = store.count();
      countReq.onsuccess = () => {
        if (countReq.result > MAX_CACHE_ENTRIES) {
          const cursorReq = store.openCursor();
          let drop = countReq.result - MAX_CACHE_ENTRIES;
          cursorReq.onsuccess = () => {
            const cur = cursorReq.result;
            if (cur && drop > 0) { cur.delete(); drop--; cur.continue(); }
          };
        }
      };
    } catch {}
  }

  async function sha256Hex(str) {
    const data = new TextEncoder().encode(str);
    if (globalThis.crypto?.subtle?.digest) {
      const hash = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    let h = 2166136261;
    for (const b of data) { h ^= b; h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }

  function currentSessionId() {
    const m = location.pathname.match(/\\/sessions?\\/([^/?#]+)/i) || location.search.match(/sessionId=([^&]+)/i);
    return m ? decodeURIComponent(m[1]) : 'default';
  }

  function voiceForCurrentSession() {
    const sid = currentSessionId();
    const s = cfg.sessionVoices && cfg.sessionVoices[sid];
    return {
      voice: (s && s.voice) || cfg.defaultVoice || 'deepseek',
      speed: (s && s.speed) || cfg.speed || 1.0,
      autoRead: !cfg.quietMode && (s?.autoRead ?? cfg.autoRead),
    };
  }

  function finish(job, label = '▶ 朗读') {
    if (active !== job) return;
    active = null;
    job.release?.();
    if (job.btn) { job.btn.textContent = label; job.btn.dataset.playing = '0'; }
  }

  function stopPlayback() {
    if (!active) return;
    const job = active;
    job.ctrl.abort();
    finish(job);
  }

  // 缓冲、解码与播放共用同一任务，停止后不允许旧回调恢复播放或关闭新播放器。
  async function playBlobWithPreRoll(blob, preRollMs, job) {
    const ms = Math.max(0, Math.min(500, Number(preRollMs || 0)));
    if (ms > 0 && typeof AudioContext !== 'undefined') {
      try {
        const arr = await blob.arrayBuffer();
        if (active !== job) return;
        const ctx = new AudioContext();
        job.release = () => ctx.close();
        const decoded = await ctx.decodeAudioData(arr);
        if (active !== job) return;
        const padFrames = Math.round((decoded.sampleRate * ms) / 1000);
        const totalFrames = decoded.length + padFrames * 2;
        const padded = ctx.createBuffer(decoded.numberOfChannels, totalFrames, decoded.sampleRate);
        for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
          padded.getChannelData(ch).set(decoded.getChannelData(ch), padFrames);
        }
        const src = ctx.createBufferSource();
        src.buffer = padded;
        src.connect(ctx.destination);
        job.release = () => {
          src.onended = null;
          try { src.stop(); } catch {}
          ctx.close();
        };
        src.onended = () => finish(job);
        src.start(0);
        return;
      } catch {
        if (active !== job) return;
        job.release?.();
      }
    }
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    job.release = () => {
      audio.onended = audio.onerror = null;
      audio.pause();
      URL.revokeObjectURL(url);
    };
    audio.onended = () => finish(job);
    audio.onerror = () => finish(job, '⚠ 播放失败');
    await audio.play();
  }

  function downloadClip(blob, voice, format) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dafeiyu-' + voice + '-' + Date.now() + '.' + (format === 'opus' ? 'ogg' : format);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  async function loadAndPlay(job, body) {
    const { btn, ctrl } = job;
    if (btn) {
      btn.dataset.playing = '1';
      btn.textContent = '⏹ 加载中…';
    }
    try {
      const cacheKey = await sha256Hex(job.key);
      if (active !== job) return null;
      const hit = await cacheGet(cacheKey);
      if (active !== job) return null;
      let blob = hit?.blob;
      if (!blob) {
        if (cfg.keyConfigured === false) { finish(job, '请先配置密钥'); return null; }
        const res = await fetch(API_BASE + '/api/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        if (res.status === 204) { finish(job); return null; }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        blob = await res.blob();
        if (active !== job) return null;
        void cachePut(cacheKey, blob, res.headers.get('content-type') || 'audio/mpeg');
      }
      job.blob = blob;
      if (job.download) downloadClip(blob, body.voice, body.format);
      if (!job.play) { finish(job); return blob; }
      if (btn) btn.textContent = hit ? '⏹ 播放(缓存)' : '⏹ 停止';
      await playBlobWithPreRoll(blob, cfg.bluetoothPreRollMs, job);
      return blob;
    } catch {
      finish(job, '⚠ 失败');
      return null;
    }
  }

  async function synthesizeAndPlay(text, btn, opts = {}) {
    const cleaned = String(text || '').trim();
    const prof = voiceForCurrentSession();
    const autoRead = Boolean(opts.autoRead);
    if (!cleaned || (autoRead && !prof.autoRead)) return null;
    const voice = opts.voice || prof.voice;
    const speed = Number(opts.speed) || prof.speed;
    const format = opts.format || cfg.format || 'mp3';
    // 沿用手动朗读的缓存键，自动截断的音频不能顶替完整回复。
    const mayTruncate = autoRead && cfg.maxAutoReadChars && [...cleaned].length > cfg.maxAutoReadChars;
    const prefix = mayTruncate ? 'auto:' + cfg.maxAutoReadChars + '|' : '';
    const key = prefix + [voice, format, speed.toFixed(2), cleaned].join('|');
    if (active?.key === key) {
      if (opts.downloadOnly && active.blob) downloadClip(active.blob, voice, format);
      else if (opts.downloadOnly) active.download = true;
      else active.play = true;
      return active.result;
    }
    stopPlayback();
    const job = { key, btn, ctrl: new AbortController(), play: !opts.downloadOnly, download: !!opts.downloadOnly };
    active = job;
    job.result = loadAndPlay(job, { text: cleaned, voice, format, speed, sessionId: currentSessionId(), autoRead });
    return job.result;
  }

  const assistantRow = '[data-chat-flow-kind="assistant-step"]';
  const settledText = '[data-text-interaction-source]';
  function answerBlocks(row) {
    return [...row.querySelectorAll(settledText)].filter(el =>
      !el.closest('[data-variant="think"],[data-turn-process-member],[data-turn-process-hidden],[data-chat-group-part="reasoning"],[hidden],[aria-hidden="true"]')
    );
  }

  function messageText(node) {
    // 读取此刻可见的回复，排除按钮文字；播放状态变化不应改变正文或缓存键。
    const bars = node.querySelectorAll('.dfy-tts-msg-bar');
    for (const bar of bars) bar.style.display = 'none';
    try {
      if (!node.matches?.(assistantRow)) return node.innerText || '';
      return answerBlocks(node).map(block => {
        const copy = block.cloneNode(true);
        const omit = ['button', '[aria-hidden="true"]', '[hidden]'];
        if (cfg.skipCodeBlocks) omit.push('pre');
        if (cfg.skipTables) omit.push('table');
        copy.querySelectorAll(omit.join(',')).forEach(el => el.remove());
        return copy.textContent || '';
      }).filter(Boolean).join('\\n');
    }
    finally { for (const bar of bars) bar.style.display = 'inline-flex'; }
  }

  function decorateMessageNode(node) {
    if (!node || node.dataset.dfyTtsMounted === '1') return;
    node.dataset.dfyTtsMounted = '1';
    const bar = document.createElement('div');
    bar.className = 'dfy-tts-msg-bar';
    bar.style.cssText = 'display:inline-flex;gap:6px;margin-top:6px;align-items:center;';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.textContent = '▶ 朗读';
    playBtn.title = '无缓存时会合成并消耗额度';
    playBtn.style.cssText = 'padding:3px 10px;border-radius:999px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:12px;cursor:pointer;';
    playBtn.onclick = () => {
      if (playBtn.dataset.playing === '1') { stopPlayback(); return; }
      return synthesizeAndPlay(messageText(node), playBtn);
    };

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.textContent = '⬇ 音频';
    dlBtn.title = '下载此条音频，无缓存时会合成并消耗额度';
    dlBtn.style.cssText = 'padding:3px 9px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:12px;cursor:pointer;';
    dlBtn.onclick = () => synthesizeAndPlay(messageText(node), playBtn, { downloadOnly: true });

    bar.append(playBtn, dlBtn);
    node.appendChild(bar);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') stopPlayback();
  });
  window.addEventListener('pagehide', stopPlayback);
  window.addEventListener('focus', refreshConfig);

  async function refreshConfig() {
    try {
      const r = await fetch(API_BASE + '/api/config');
      if (r.ok) cfg = await r.json();
    } catch {}
  }

  window.dafeiyuTts = {
    play: (text, opts) => synthesizeAndPlay(text, null, opts),
    stop: stopPlayback,
    refreshConfig,
    getConfig: () => ({ ...cfg }),
  };

  const streaming = new WeakSet();
  const playedTurns = new Set();
  function syncRow(row) {
    if (!row.matches?.(assistantRow)) { decorateMessageNode(row); return; }
    if (row.matches('[data-turn-process-member],[data-turn-process-hidden],[data-chat-group-part="reasoning"]')) return;
    if (row.querySelector('[data-streaming="true"]')) { streaming.add(row); return; }
    if (!answerBlocks(row).length) return;
    decorateMessageNode(row);
    // Never auto-send chat history on page load or after a virtualized row is remounted.
    if (!streaming.delete(row) || !cfg.keyConfigured || !voiceForCurrentSession().autoRead ||
        document.hidden || !row.isConnected) return;
    const id = row.dataset.chatTurn || row.dataset.chatNodeKey;
    if (!id) return;
    const key = JSON.stringify([currentSessionId(), id]);
    if (playedTurns.has(key)) return;
    const text = messageText(row);
    if (!text.trim()) return;
    playedTurns.add(key);
    if (playedTurns.size > 128) playedTurns.delete(playedTurns.values().next().value);
    void synthesizeAndPlay(text, row.querySelector('.dfy-tts-msg-bar button'), { autoRead: true });
  }
  refreshConfig().then(() => {
    const selector = assistantRow + ', [data-role="assistant"], .assistant-message, .message-assistant';
    const obs = new MutationObserver(records => {
      const rows = new Set();
      for (const record of records) {
        const parent = record.target.closest?.(selector);
        if (parent) rows.add(parent);
        for (const node of record.addedNodes) {
          if (node.matches?.(selector)) rows.add(node);
          node.querySelectorAll?.(selector).forEach(el => rows.add(el));
        }
      }
      rows.forEach(syncRow);
    });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-streaming', 'data-text-interaction-source', 'data-chat-group-part'] });
      document.querySelectorAll(selector).forEach(syncRow);
    }
  });
})();`;

export function renderSettingsHtml(apiBase = '/dafeiyu-tts') {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>大肥鱼云端 TTS 设置</title>
<style>
  :root { color-scheme:light dark; --bg:#f7f9fc; --card:#ffffff; --ink:#0f172a; --dim:#475569; --line:#dce5ee; --accent:#0369a1; --on-accent:white; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0b1120; --card:#111c33; --ink:#f1f5f9; --dim:#a8b6cd; --line:#334155; --accent:#38bdf8; --on-accent:#041322; }
  }
  * { box-sizing: border-box; }
  [hidden] { display:none !important; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font:14px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
  .wrap { max-width:860px; margin:0 auto; display:grid; gap:16px; }
  .card { min-width:0; background:var(--card); border:1px solid var(--line); border-radius:14px; padding:18px 20px; }
  h1 { margin:0 0 6px; font-size:20px; }
  h2 { margin:0 0 8px; font-size:16px; }
  .dim { color:var(--dim); font-size:13px; margin:0; }
  .row { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:10px; }
  label { display:flex; flex-direction:column; gap:5px; min-width:0; font-weight:600; font-size:13px; }
  input, select, textarea { width:100%; padding:8px 10px; border-radius:8px; border:1px solid var(--line); background:var(--bg); color:var(--ink); font:inherit; }
  .checks { display:flex; flex-wrap:wrap; gap:14px; margin:10px 0; }
  .checks label { flex-direction:row; align-items:center; gap:6px; font-weight:500; }
  .checks input { width:auto; }
  .btns { display:flex; flex-wrap:wrap; align-items:center; gap:10px 14px; margin-top:12px; }
  a { color:var(--accent); text-underline-offset:3px; }
  audio { display:block; margin-top:10px; width:100%; }
  button { padding:8px 16px; border-radius:999px; border:1px solid var(--line); background:var(--card); color:var(--ink); font-weight:700; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:var(--on-accent); }
  button:disabled { opacity:.55; cursor:not-allowed; }
  .status { font-size:13px; color:var(--accent); }
  .status:not(:empty) { margin-top:8px; }
  pre { margin:10px 0 0; padding:10px; border-radius:8px; background:var(--bg); border:1px solid var(--line); font-size:12px; overflow:auto; max-height:180px; }
  @media (max-width:640px) { body { padding:12px; } .row { grid-template-columns:1fr; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>大肥鱼云端 TTS</h1>
  <div class="card">
    <h2>1. 先听官方预录样音</h2>
    <p class="dim">免密钥，不消耗额度。点击后从官网下载预录 MP3，不会发送你的文本或调用合成接口。</p>
    <div class="btns">
      <button class="primary" id="demoBtn">▶ 试听官方预录</button>
      <a href="https://tts.licoai.tech/?src=plugin&amp;entry=plugin#register" target="_blank" rel="noopener noreferrer">到官网获取服务和 API Key ↗</a>
      <a href="https://tts.licoai.tech/dsh-voice/?src=plugin" target="_blank" rel="noopener noreferrer">查看接入说明 ↗</a>
    </div>
    <audio id="demoAudio" controls preload="none" aria-label="官方预录样音" hidden></audio>
    <div class="status" id="demoStatus" role="status"></div>
  </div>

  <div class="card">
    <h2>2. 保存密钥，拉取音色验证连接</h2>
    <div class="row">
      <label>API Key（保存在本地宿主）<input id="apiKey" type="password" autocomplete="off" placeholder="粘贴密钥，留空保留原密钥"></label>
      <label>API Base URL（通常无需更改）<input id="baseUrl" type="url" placeholder="${DEFAULT_BASE_URL}"></label>
    </div>
    <p class="dim" id="keyMeta">正在读取配置…</p>
    <div class="btns">
      <button class="primary" id="saveBtn" disabled>保存设置</button>
      <button id="refreshVoicesBtn" disabled>拉取音色验证（不合成）</button>
      <button id="testBtn" disabled>查询额度</button>
    </div>
    <div class="status" id="statusMsg" role="status"></div>
  </div>

  <div class="card">
    <h2>3. 用自己的额度合成短句</h2>
    <div class="row">
      <div><label>默认音色<select id="defaultVoice">
        <option value="deepseek">大肥鱼 (deepseek)</option>
        <option value="claude">小克 (claude)</option>
        <option value="gemini2">吉奇猫 (gemini2)</option>
        <option value="gpt2">龙娘 (gpt2)</option>
        <option value="gemini">吉奇猫 · 旧版 (gemini)</option>
        <option value="gpt">龙娘 · 旧版 (gpt)</option>
      </select></label>
      <input id="customVoice" aria-label="自定义音色 ID" maxlength="64" placeholder="填写自定义音色 ID" hidden></div>
      <label>输出格式<select id="format">
        <option value="mp3">MP3（推荐）</option>
        <option value="opus">Opus / OGG</option>
        <option value="wav">WAV</option>
      </select></label>
    </div>
    <div class="row">
      <label>语速（0.5 ~ 2.0）<input id="speed" type="number" min="0.5" max="2.0" step="0.05" value="1.0"></label>
      <label>消息朗读 · 蓝牙首尾静音缓冲 (ms)<input id="bluetoothPreRollMs" type="number" min="0" max="500" step="20" value="120"></label>
    </div>
    <label>测试短句<input id="previewText" maxlength="80" value="行，我记住了。"></label>
    <div class="btns">
      <button class="primary" id="previewBtn" disabled>▶ 合成短句（消耗额度）</button>
      <button id="stopBtn" disabled>⏹ 停止</button>
    </div>
    <p class="dim">合成会将短句发到所配置的服务。用下方播放器重听不会再次合成。</p>
    <audio id="previewAudio" controls preload="none" aria-label="合成短句" hidden></audio>
    <div class="status" id="previewStatus" role="status"></div>
  </div>

  <div class="card">
    <h2>4. 自动朗读与文本过滤</h2>
    <p class="dim">插件和音色工坊的自动朗读只开一边，避免同一条回复重复合成、消耗额度。安静模式暂停本插件所有会话的自动朗读，仍可手动朗读。</p>
    <div class="checks">
      <label><input type="checkbox" id="autoRead"> 每轮回复结束自动朗读</label>
      <label><input type="checkbox" id="quietMode"> 安静模式（暂不自动出声）</label>
      <label><input type="checkbox" id="skipCodeBlocks" checked> 自动跳过代码块</label>
      <label><input type="checkbox" id="skipTables" checked> 自动跳过表格</label>
      <label><input type="checkbox" id="skipUrls" checked> 自动跳过 URL</label>
      <label><input type="checkbox" id="skipFilePaths" checked> 自动跳过文件路径</label>
    </div>
    <div class="row">
      <label>自动朗读最多字数（防长文念经，0 不限）<input id="maxAutoReadChars" type="number" min="0" max="2000" value="180"></label>
      <label>自定义正则过滤（每行一条）<textarea id="customStripPatterns" rows="2" placeholder="例如：\\（[^）]+\\）"></textarea></label>
    </div>
    <div class="btns">
      <button class="primary" id="saveAllBtn" disabled>保存全部设置</button>
      <button id="diagBtn">查看诊断 JSON</button>
    </div>
    <div class="status" id="saveStatus" role="status"></div>
    <pre id="diagOut" hidden></pre>
  </div>
</div>
<script>
const API = ${JSON.stringify(apiBase)};
const $ = (id) => document.getElementById(id);
const setStatus = (t) => { $('statusMsg').textContent = t || ''; };
const demo = $('demoAudio');
const preview = $('previewAudio');
const presetVoices = Array.from($('defaultVoice').options, o => [o.value, o.textContent]);
const selectedVoice = () => $('defaultVoice').value || $('customVoice').value.trim();
let voices = new Map();
let savedBase = null;
let configured = false;
let busy = false;
let previewRequest = null;
let clip = null;

// 预录播放与带密钥的请求完全分开：页面加载时不设置远程音频源。
$('demoBtn').onclick = async () => {
  if (!demo.src) demo.src = 'https://tts.licoai.tech/audio/site_chuckle.mp3';
  demo.hidden = false;
  $('demoStatus').textContent = '';
  try { await demo.play(); }
  catch { $('demoStatus').textContent = '样音暂时无法播放，请检查网络或前往官网试听。'; }
};
demo.onplay = () => preview.pause();
preview.onplay = () => demo.pause();

function showVoices(current) {
  const options = new Map(presetVoices);
  for (const [id, name] of voices) if (!options.has(id)) options.set(id, name);
  if (current && !options.has(current)) options.set(current, current + '（当前设置）');
  $('defaultVoice').replaceChildren(
    ...Array.from(options, ([id, name]) => new Option(name, id)),
    new Option('自定义音色 ID…', '')
  );
  $('defaultVoice').value = current;
  $('customVoice').hidden = !!current;
}

function previewBody() {
  return JSON.stringify({
    text: $('previewText').value.trim(), voice: selectedVoice(),
    format: $('format').value, speed: Number($('speed').value || 1),
  });
}

function connectionChanged() {
  return !!$('apiKey').value.trim() || $('baseUrl').value.trim() !== savedBase;
}

function syncControls() {
  const locked = savedBase === null || busy || !!previewRequest;
  const canConnect = !locked && configured && !connectionChanged();
  $('saveBtn').disabled = $('saveAllBtn').disabled = locked;
  $('refreshVoicesBtn').disabled = $('testBtn').disabled = $('previewBtn').disabled = !canConnect;
  $('previewBtn').textContent = clip?.body === previewBody() ? '▶ 重播短句（不再合成）' : '▶ 合成短句（消耗额度）';
  $('stopBtn').disabled = !previewRequest && !clip;
  if (savedBase !== null) {
    $('keyMeta').textContent = connectionChanged() ? '密钥或地址已修改，请先保存设置。'
      : configured ? '已配置密钥，可先拉取音色验证，再选择是否合成。' : '尚未配置密钥。可先听预录样音，或到官网获取服务。';
  }
}

$('defaultVoice').onchange = () => {
  $('customVoice').hidden = !!$('defaultVoice').value;
  syncControls();
};
for (const id of ['apiKey', 'baseUrl', 'customVoice', 'format', 'speed', 'previewText']) {
  $(id).oninput = syncControls;
}

async function requestJson(path, patch) {
  const r = await fetch(API + path, patch && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

function applyConfig(c) {
  savedBase = $('baseUrl').value = c.baseUrl || '';
  configured = !!c.keyConfigured;
  showVoices(c.defaultVoice || 'deepseek');
  if (['aac', 'pcm'].includes(c.format) && !$('format').querySelector('option[value="' + c.format + '"]')) {
    $('format').add(new Option(c.format.toUpperCase(), c.format));
  }
  $('format').value = c.format || 'mp3';
  $('speed').value = c.speed ?? 1.0;
  $('bluetoothPreRollMs').value = c.bluetoothPreRollMs ?? 120;
  $('autoRead').checked = !!c.autoRead;
  $('quietMode').checked = !!c.quietMode;
  $('skipCodeBlocks').checked = c.skipCodeBlocks !== false;
  $('skipTables').checked = c.skipTables !== false;
  $('skipUrls').checked = c.skipUrls !== false;
  $('skipFilePaths').checked = c.skipFilePaths !== false;
  $('maxAutoReadChars').value = c.maxAutoReadChars ?? 180;
  $('customStripPatterns').value = (c.customStripPatterns || []).join('\\n');
  syncControls();
}

$('saveBtn').onclick = $('saveAllBtn').onclick = async () => {
  if ($('saveBtn').disabled) return;
  const saveStatus = t => { setStatus(t); $('saveStatus').textContent = t; };
  const patch = {
    baseUrl: $('baseUrl').value.trim(),
    defaultVoice: selectedVoice(),
    format: $('format').value,
    speed: Number($('speed').value || 1),
    bluetoothPreRollMs: Number($('bluetoothPreRollMs').value || 120),
    autoRead: $('autoRead').checked,
    quietMode: $('quietMode').checked,
    skipCodeBlocks: $('skipCodeBlocks').checked,
    skipTables: $('skipTables').checked,
    skipUrls: $('skipUrls').checked,
    skipFilePaths: $('skipFilePaths').checked,
    maxAutoReadChars: Number($('maxAutoReadChars').value || 0),
    customStripPatterns: $('customStripPatterns').value.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean),
  };
  if (!patch.defaultVoice) { saveStatus('请先选择音色或填写自定义音色 ID。'); return; }
  if ($('apiKey').value.trim()) patch.apiKey = $('apiKey').value.trim();
  busy = true;
  syncControls();
  try {
    const c = await requestJson('/api/config', patch);
    if (patch.apiKey || c.baseUrl !== savedBase) { voices.clear(); releaseClip(); }
    $('apiKey').value = '';
    applyConfig(c);
    saveStatus('设置已保存到本地宿主。');
  } catch { saveStatus('保存失败，请检查配置和本地宿主状态。'); }
  finally { busy = false; syncControls(); }
};

$('testBtn').onclick = async () => {
  if ($('testBtn').disabled || connectionChanged()) return;
  busy = true;
  syncControls();
  setStatus('正在查询额度…');
  try {
    const usage = await requestJson('/api/usage');
    const seconds = usage?.plan?.remaining_s;
    setStatus(seconds != null && Number.isFinite(Number(seconds)) && Number(seconds) >= 0
      ? '剩余额度：' + seconds + ' 秒。' : '接口未返回剩余时长，请到官网查看套餐详情。');
  } catch { setStatus('额度查询失败，请核对密钥与服务地址。'); }
  finally { busy = false; syncControls(); }
};

$('refreshVoicesBtn').onclick = async () => {
  if ($('refreshVoicesBtn').disabled || connectionChanged()) return;
  busy = true;
  syncControls();
  setStatus('正在拉取音色，不会发起合成…');
  try {
    const data = await requestJson('/api/voices');
    const rows = data.voices ?? data.data ?? data;
    if (!Array.isArray(rows)) throw new Error('Invalid voice list');
    const next = new Map();
    for (const v of rows) {
      const id = String(typeof v === 'string' ? v : v?.id || v?.voice_id || '').trim();
      if (id) next.set(id, v.name ? v.name + ' (' + id + ')' : id);
    }
    if (!next.size) { setStatus('未返回可用音色，已保留原选择。请到官网确认服务状态。'); return; }
    voices = next;
    showVoices($('defaultVoice').value);
    setStatus('连接正常，服务返回 ' + voices.size + ' 个音色。' +
      (voices.has(selectedVoice()) ? '可在下一步合成短句。' : '当前选择未在列表中，合成前请确认音色可用。'));
  } catch { setStatus('拉取音色失败，请核对密钥、服务地址和网络。'); }
  finally { busy = false; syncControls(); }
};

function releaseClip() {
  if (!clip) return;
  preview.pause();
  preview.removeAttribute('src');
  preview.hidden = true;
  URL.revokeObjectURL(clip.url);
  clip = null;
}

$('previewBtn').onclick = async () => {
  if ($('previewBtn').disabled || connectionChanged()) return;
  const status = $('previewStatus');
  if (!selectedVoice() || !$('previewText').value.trim()) { status.textContent = '请先选择音色并填写短句。'; return; }
  if ($('format').value === 'pcm') { status.textContent = '浏览器无法直接播放裸 PCM，请选择 MP3 或 WAV。'; return; }
  const body = previewBody();
  const ctrl = previewRequest = new AbortController();
  syncControls();
  demo.pause();
  preview.pause();
  try {
    if (clip?.body !== body) {
      status.textContent = '正在合成短句…';
      const r = await fetch(API + '/api/speak', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: ctrl.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = await r.blob();
      if (ctrl.signal.aborted) return;
      releaseClip();
      clip = { body, url: URL.createObjectURL(blob) };
      preview.src = clip.url;
      preview.hidden = false;
    }
    preview.currentTime = 0;
    status.textContent = '已合成，可直接重听。';
    await preview.play();
  } catch {
    if (!ctrl.signal.aborted) status.textContent = clip?.body === body
      ? '已合成，请点击播放器重试播放，无需再次合成。'
      : '合成失败，请检查音色、密钥及剩余额度。';
  } finally {
    if (previewRequest === ctrl) { previewRequest = null; syncControls(); }
  }
};

$('stopBtn').onclick = () => {
  previewRequest?.abort();
  previewRequest = null;
  preview.pause();
  preview.currentTime = 0;
  $('previewStatus').textContent = '已停止。已发出的合成请求仍可能消耗额度。';
  syncControls();
};
window.addEventListener('pagehide', event => {
  if (previewRequest) $('stopBtn').onclick();
  if (!event.persisted) releaseClip();
});

$('diagBtn').onclick = async () => {
  const el = $('diagOut');
  el.hidden = false;
  try {
    const diag = await requestJson('/api/diagnostics');
    const { apiKey, keyMasked, settingsPath, sessionVoices, customStripPatterns, baseUrl, defaultVoice, ...config } = diag.config;
    el.textContent = JSON.stringify({ ...diag, config }, null, 2);
  } catch { el.textContent = '无法读取诊断信息。'; }
};

requestJson('/api/config').then(applyConfig).catch(() => {
  $('keyMeta').textContent = '无法读取设置，请确认本地宿主已启动并刷新。仍可试听官方预录。';
});
</script>
</body>
</html>`;
}

function isLoopbackReq(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * 构建统一的 HTTP 请求处理器，既可挂到 DSH 宿主 webServer，也可由 CLI 独立启动。
 */
export function createWebUiHandler({ store, getClient, prefix = '/dafeiyu-tts' }) {
  const normPrefix = prefix.replace(/\/+$/, '');
  return async function handleWebUi(req, res) {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const p = urlObj.pathname;
    if (!p.startsWith(normPrefix)) return false;
    const origin = req.headers?.origin;
    const host = req.headers?.host;
    if (!isLoopbackReq(req) || (origin && origin !== `http://${host}` && origin !== `https://${host}`) ||
        req.headers?.['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'loopback_only' }));
      return true;
    }
    if (req.method === 'POST' && req.headers && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      res.writeHead(415, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'json_required' }));
      return true;
    }
    const sub = p.slice(normPrefix.length) || '/';

    try {
      if (req.method === 'GET' && (sub === '/' || sub === '/settings')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderSettingsHtml(normPrefix));
        return true;
      }
      if (req.method === 'GET' && sub === '/client.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(CLIENT_OVERLAY_JS);
        return true;
      }
      if (req.method === 'GET' && sub === '/api/config') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(store.publicView()));
        return true;
      }
      if (req.method === 'POST' && sub === '/api/config') {
        const patch = await readJsonBody(req);
        const updated = store.update(patch);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(updated));
        return true;
      }
      if (req.method === 'GET' && sub === '/api/voices') {
        const data = await getClient().listVoices();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
        return true;
      }
      if (req.method === 'GET' && sub === '/api/usage') {
        const data = await getClient().getUsage();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
        return true;
      }
      if (req.method === 'GET' && sub === '/api/diagnostics') {
        const diag = {
          plugin: pkg.name,
          version: pkg.version,
          node: process.version,
          platform: process.platform,
          config: store.publicView(),
          timestamp: new Date().toISOString(),
        };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(diag, null, 2));
        return true;
      }
      if (req.method === 'POST' && sub === '/api/speak') {
        const body = await readJsonBody(req);
        const cfg = store.get();
        const prof = store.voiceForSession(body.sessionId);
        if (body.autoRead && !prof.autoRead) {
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
        const filterOpts = {
          skipCodeBlocks: cfg.skipCodeBlocks,
          skipTables: cfg.skipTables,
          skipUrls: cfg.skipUrls,
          skipFilePaths: cfg.skipFilePaths,
          customStripPatterns: cfg.customStripPatterns,
          maxChars: body.autoRead ? cfg.maxAutoReadChars : 0,
        };
        const cleaned = filterReplyForSpeech(body.text || '', filterOpts);
        const ctrl = new AbortController();
        // 请求体正常读完也会触发 req.close，只有响应提前断开才应取消上游。
        res.once?.('close', () => { if (!res.writableEnded) ctrl.abort(); });
        const result = await getClient().speak(cleaned, {
          voice: body.voice || prof.voice,
          format: body.format || cfg.format,
          speed: body.speed ?? prof.speed,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return true;
        res.writeHead(200, {
          'Content-Type': result.contentType,
          'Content-Length': String(result.audio.length),
          'Cache-Control': 'no-store',
          'X-DaFeiYu-Voice': result.voice,
        });
        res.end(result.audio);
        return true;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return true;
    } catch (err) {
      if (res.destroyed) return true;
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(err?.message || err) }));
      return true;
    }
  };
}

export function createStandaloneUiServer({ store, getClient, host = '127.0.0.1', port = 18095 }) {
  const handler = createWebUiHandler({ store, getClient, prefix: '/dafeiyu-tts' });
  const server = http.createServer(async (req, res) => {
    if (req.url === '/' || req.url === '') {
      res.writeHead(302, { Location: '/dafeiyu-tts/settings' });
      res.end();
      return;
    }
    const handled = await handler(req, res);
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });
  return { server, host, port };
}
