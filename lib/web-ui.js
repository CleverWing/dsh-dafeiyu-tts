/**
 * DSH Web UI 设置面板 + 浏览器朗读交互层（零外部依赖，可嵌入 DSH 宿主或独立启动）。
 *
 * 核心体验（针对社区真实痛点逐项补齐）：
 * - 宿主保存密钥，浏览器只看掩码状态，安全不泄露
 * - 每条 AI 回复自动挂载「▶ 朗读 / ⏹ 停止 / ⬇ 下载」按钮
 * - IndexedDB 本地音频缓存：重听同一条回复 0 二次计费
 * - 即时打断（Esc 或切句立即 AbortController.abort() 中止云端流与播放）
 * - 蓝牙耳机防吞字：播前/播后自动补齐可配置 120ms 静音缓冲（Web Audio API），播完自动释放 AudioContext 不阻挡系统睡眠
 * - 按会话绑定独立音色、自动朗读开关、安静模式、跳过代码块/URL/文件路径与一键导出诊断信息
 */
import http from 'node:http';
import { filterReplyForSpeech } from './client.js';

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
  let activeAbort = null;
  let activeCtx = null;
  let activeSource = null;
  let activeAudioEl = null;
  let activeBtn = null;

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
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function cacheGet(key) {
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
    if (crypto?.subtle?.digest) {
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
      autoRead: s && typeof s.autoRead === 'boolean' ? s.autoRead : Boolean(cfg.autoRead && !cfg.quietMode),
    };
  }

  function stopPlayback() {
    if (activeAbort) { try { activeAbort.abort(); } catch {} activeAbort = null; }
    if (activeSource) { try { activeSource.stop(); } catch {} activeSource = null; }
    if (activeCtx) { try { activeCtx.close(); } catch {} activeCtx = null; }
    if (activeAudioEl) { try { activeAudioEl.pause(); activeAudioEl.src = ''; } catch {} activeAudioEl = null; }
    if (activeBtn) { activeBtn.textContent = '▶ 朗读'; activeBtn.dataset.playing = '0'; activeBtn = null; }
  }

  // 带蓝牙防吞字静音缓冲的播放器：播完立刻 close AudioContext，绝不阻止 Windows 睡眠
  async function playBlobWithPreRoll(blob, preRollMs, onEnd) {
    const ms = Math.max(0, Math.min(500, Number(preRollMs || 0)));
    if (ms > 0 && typeof AudioContext !== 'undefined') {
      try {
        const arr = await blob.arrayBuffer();
        const ctx = new AudioContext();
        activeCtx = ctx;
        const decoded = await ctx.decodeAudioData(arr.slice(0));
        const padFrames = Math.round((decoded.sampleRate * ms) / 1000);
        const totalFrames = decoded.length + padFrames * 2;
        const padded = ctx.createBuffer(decoded.numberOfChannels, totalFrames, decoded.sampleRate);
        for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
          padded.getChannelData(ch).set(decoded.getChannelData(ch), padFrames);
        }
        const src = ctx.createBufferSource();
        src.buffer = padded;
        src.connect(ctx.destination);
        activeSource = src;
        src.onended = () => {
          if (activeCtx === ctx) { try { ctx.close(); } catch {} activeCtx = null; activeSource = null; }
          onEnd();
        };
        src.start(0);
        return;
      } catch {
        if (activeCtx) { try { activeCtx.close(); } catch {} activeCtx = null; }
      }
    }
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    activeAudioEl = audio;
    const cleanup = () => {
      URL.revokeObjectURL(url);
      if (activeAudioEl === audio) activeAudioEl = null;
      onEnd();
    };
    audio.onended = cleanup;
    audio.onerror = cleanup;
    await audio.play();
  }

  async function synthesizeAndPlay(text, btn, opts = {}) {
    stopPlayback();
    const cleaned = String(text || '').trim();
    if (!cleaned) return null;
    const prof = voiceForCurrentSession();
    const voice = opts.voice || prof.voice;
    const speed = opts.speed || prof.speed;
    const format = opts.format || cfg.format || 'mp3';

    if (btn) {
      activeBtn = btn;
      btn.dataset.playing = '1';
      btn.textContent = '⏹ 合成中…';
    }
    const cacheKey = await sha256Hex([voice, format, speed.toFixed(2), cleaned].join('|'));
    const hit = await cacheGet(cacheKey);
    let blob = hit ? hit.blob : null;

    if (!blob) {
      const ctrl = new AbortController();
      activeAbort = ctrl;
      try {
        const res = await fetch(API_BASE + '/api/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleaned, voice, format, speed, sessionId: currentSessionId(), autoRead: Boolean(opts.autoRead) }),
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const mime = res.headers.get('content-type') || 'audio/mpeg';
        blob = await res.blob();
        await cachePut(cacheKey, blob, mime);
      } catch (err) {
        if (activeAbort === ctrl) activeAbort = null;
        if (btn && activeBtn === btn) { btn.textContent = err.name === 'AbortError' ? '▶ 朗读' : '⚠ 失败'; btn.dataset.playing = '0'; activeBtn = null; }
        return null;
      } finally {
        if (activeAbort === ctrl) activeAbort = null;
      }
    }

    if (opts.downloadOnly) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'dafeiyu-' + voice + '-' + Date.now() + '.' + (format === 'mp3' ? 'mp3' : format === 'opus' ? 'ogg' : 'wav');
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      if (btn) { btn.textContent = '▶ 朗读'; btn.dataset.playing = '0'; activeBtn = null; }
      return blob;
    }

    if (btn) btn.textContent = hit ? '⏹ 播放(缓存)' : '⏹ 停止';
    await playBlobWithPreRoll(blob, cfg.bluetoothPreRollMs, () => {
      if (btn && activeBtn === btn) { btn.textContent = '▶ 朗读'; btn.dataset.playing = '0'; activeBtn = null; }
    });
    return blob;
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
    playBtn.style.cssText = 'padding:3px 10px;border-radius:999px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:12px;cursor:pointer;';
    playBtn.onclick = () => {
      if (playBtn.dataset.playing === '1') { stopPlayback(); return; }
      synthesizeAndPlay(node.innerText || '', playBtn);
    };

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.textContent = '⬇ 音频';
    dlBtn.style.cssText = 'padding:3px 9px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:12px;cursor:pointer;';
    dlBtn.onclick = () => synthesizeAndPlay(node.innerText || '', playBtn, { downloadOnly: true });

    bar.append(playBtn, dlBtn);
    node.appendChild(bar);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (activeAbort || activeSource || activeAudioEl)) {
      stopPlayback();
    }
  });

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

  refreshConfig().then(() => {
    const obs = new MutationObserver(() => {
      document.querySelectorAll('[data-role="assistant"], .assistant-message, .message-assistant').forEach(decorateMessageNode);
    });
    if (document.body) {
      obs.observe(document.body, { childList: true, subtree: true });
      document.querySelectorAll('[data-role="assistant"], .assistant-message, .message-assistant').forEach(decorateMessageNode);
    }
  });
})();`;

export function renderSettingsHtml(apiBase = '/dafeiyu-tts') {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>大肥鱼云端 TTS 设置 · dsh-dafeiyu-tts v0.2.0</title>
<style>
  :root { --bg:#f7f9fc; --card:#ffffff; --ink:#0f172a; --dim:#475569; --line:#dce5ee; --accent:#0284c7; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0b1120; --card:#111c33; --ink:#f1f5f9; --dim:#94a3b8; --line:#233352; --accent:#38bdf8; }
  }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font:14px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
  .wrap { max-width:860px; margin:0 auto; display:grid; gap:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:18px 20px; }
  h1 { margin:0 0 6px; font-size:20px; }
  h2 { margin:0 0 12px; font-size:16px; }
  .dim { color:var(--dim); font-size:13px; margin:0; }
  .row { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:10px; }
  label { display:flex; flex-direction:column; gap:5px; font-weight:600; font-size:13px; }
  input, select, textarea { width:100%; padding:8px 10px; border-radius:8px; border:1px solid var(--line); background:var(--bg); color:var(--ink); font:inherit; }
  .checks { display:flex; flex-wrap:wrap; gap:14px; margin:10px 0; }
  .checks label { flex-direction:row; align-items:center; gap:6px; font-weight:500; }
  .checks input { width:auto; }
  .btns { display:flex; flex-wrap:wrap; gap:10px; margin-top:12px; }
  button { padding:8px 16px; border-radius:999px; border:1px solid var(--line); background:var(--card); color:var(--ink); font-weight:700; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#041322; }
  .status { margin-top:10px; font-size:13px; color:var(--accent); min-height:20px; }
  pre { margin:10px 0 0; padding:10px; border-radius:8px; background:var(--bg); border:1px solid var(--line); font-size:12px; overflow:auto; max-height:180px; }
  @media (max-width:640px) { .row { grid-template-columns:1fr; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>大肥鱼云端 TTS（v0.2.0 双端插件）</h1>
    <p class="dim">0 本地显存 · 上海直连 · 20 套内置声线 + 10 秒免费克隆 + 真双耳 ASMR + Seed-VC 点歌 · 设置持久化落盘重启不丢</p>
  </div>

  <div class="card">
    <h2>1. 密钥与连接（密钥仅存本地宿主，不暴露浏览器）</h2>
    <div class="row">
      <label>API Base URL<input id="baseUrl" placeholder="https://tts.licoai.tech/tts-api"></label>
      <label>API Key（留空保持已保存密钥）<input id="apiKey" type="password" placeholder="dfy_sk_..."></label>
    </div>
    <p class="dim" id="keyMeta">正在读取配置…</p>
    <div class="btns">
      <button class="primary" id="saveBtn">保存设置</button>
      <button id="testBtn">测试连接 &amp; 查额度</button>
      <button id="refreshVoicesBtn">拉取全部音色</button>
      <button id="diagBtn">导出诊断 JSON</button>
    </div>
    <div class="status" id="statusMsg"></div>
    <pre id="diagOut" hidden></pre>
  </div>

  <div class="card">
    <h2>2. 音色、格式、语速与蓝牙防吞字</h2>
    <div class="row">
      <label>默认音色<select id="defaultVoice">
        <option value="deepseek">大肥鱼 (deepseek)</option>
        <option value="claude">小克 (claude)</option>
        <option value="gemini">吉奇猫 (gemini)</option>
        <option value="gpt">龙娘 (gpt)</option>
        <option value="fish-ad-xuejie">AD 学姐 (fish-ad-xuejie)</option>
        <option value="fish-luoli-mengmei">萝莉萌妹 (fish-luoli-mengmei)</option>
        <option value="fish-sp-yujieyin">SP 御姐音 (fish-sp-yujieyin)</option>
        <option value="qwen-sichuan-female-zh">四川话女声 (qwen-sichuan-female-zh)</option>
      </select></label>
      <label>输出格式（推荐 mp3 省 10 倍流量）<select id="format">
        <option value="mp3">MP3 (128kbps · 省流量 / 适配 QQ)</option>
        <option value="opus">Opus / OGG (64kbps · 极轻量)</option>
        <option value="wav">WAV (44.1kHz 无损)</option>
      </select></label>
    </div>
    <div class="row">
      <label>语速（0.5 ~ 2.0）<input id="speed" type="number" min="0.5" max="2.0" step="0.05" value="1.0"></label>
      <label>蓝牙耳机首尾防吞字静音 (ms)<input id="bluetoothPreRollMs" type="number" min="0" max="500" step="20" value="120"></label>
    </div>
    <div class="row">
      <label>快速试听台词<input id="previewText" value="[轻笑] 行，这事我记住了！大肥鱼云端声带已就绪！"></label>
      <div style="display:flex;align-items:flex-end;gap:8px;">
        <button class="primary" id="previewBtn">▶ 试听当前配置</button>
        <button id="stopBtn">⏹ 立即打断</button>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>3. 自动朗读、安静模式与文本清洗规则</h2>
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
  </div>
</div>
<script>
const API = ${JSON.stringify(apiBase)};
const $ = (id) => document.getElementById(id);
const setStatus = (t) => { $('statusMsg').textContent = t || ''; };
let activeAudio = null;

async function loadCfg() {
  const r = await fetch(API + '/api/config');
  const c = await r.json();
  $('baseUrl').value = c.baseUrl || '';
  $('defaultVoice').value = c.defaultVoice || 'deepseek';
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
  $('keyMeta').textContent = c.keyConfigured
    ? '密钥已配置（' + c.keyMasked + ' · 来源：' + c.keySource + '）· 配置文件：' + c.settingsPath
    : '尚未配置 API Key，请前往 https://tts.licoai.tech/ 或 B 站小店「大肥鱼TTS」领取 dfy_sk_ 密钥。';
}

$('saveBtn').onclick = async () => {
  const patch = {
    baseUrl: $('baseUrl').value.trim(),
    defaultVoice: $('defaultVoice').value,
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
  if ($('apiKey').value.trim()) patch.apiKey = $('apiKey').value.trim();
  const r = await fetch(API + '/api/config', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(patch) });
  if (r.ok) { $('apiKey').value = ''; setStatus('✓ 设置已保存至本地配置文件（重启 DSH 不丢失）'); loadCfg(); }
  else setStatus('保存失败：' + await r.text());
};

$('testBtn').onclick = async () => {
  setStatus('正在验证 /v1/models 与周额度…');
  const r = await fetch(API + '/api/usage');
  const t = await r.text();
  if (r.ok) {
    const u = JSON.parse(t);
    const rem = u?.plan?.remaining_s != null ? (u.plan.remaining_s / 3600).toFixed(2) + ' 小时' : '不限量';
    setStatus('✓ 连接正常！当前套餐：' + (u?.plan?.name || u?.plan?.id || 'active') + '，本周剩余：' + rem);
  } else setStatus('连接失败：' + t);
};

$('refreshVoicesBtn').onclick = async () => {
  setStatus('正在拉取 20 套内置音色与个人克隆音色…');
  const r = await fetch(API + '/api/voices');
  if (!r.ok) { setStatus('拉取失败：' + await r.text()); return; }
  const data = await r.json();
  const sel = $('defaultVoice');
  const cur = sel.value;
  sel.replaceChildren(...(data.voices || []).map((v) => {
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = (v.name || v.id) + ' (' + v.id + ')';
    return o;
  }));
  if (cur) sel.value = cur;
  setStatus('✓ 已加载 ' + (data.voices || []).length + ' 套可用音色');
};

$('previewBtn').onclick = async () => {
  if (activeAudio) { activeAudio.pause(); activeAudio = null; }
  setStatus('合成试听中…');
  const r = await fetch(API + '/api/speak', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ text: $('previewText').value, voice: $('defaultVoice').value, format: $('format').value, speed: Number($('speed').value || 1) })
  });
  if (!r.ok) { setStatus('试听失败：' + await r.text()); return; }
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  activeAudio = new Audio(url);
  activeAudio.onended = () => { URL.revokeObjectURL(url); activeAudio = null; setStatus('试听播放完成'); };
  await activeAudio.play();
  setStatus('正在播放（' + $('format').value.toUpperCase() + ' · ' + (blob.size / 1024).toFixed(1) + ' KB）');
};

$('stopBtn').onclick = () => { if (activeAudio) { activeAudio.pause(); activeAudio = null; setStatus('已立即停止'); } };

$('diagBtn').onclick = async () => {
  const r = await fetch(API + '/api/diagnostics');
  const el = $('diagOut');
  el.hidden = false;
  el.textContent = await r.text();
};

loadCfg();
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
    if (!isLoopbackReq(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'loopback_only' }));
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
          plugin: '@cleverwing/dsh-dafeiyu-tts',
          version: '0.2.0',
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
        req.on('close', () => ctrl.abort());
        const result = await getClient().speak(cleaned, {
          voice: body.voice || prof.voice,
          format: body.format || cfg.format,
          speed: body.speed ?? prof.speed,
          signal: ctrl.signal,
        });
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
