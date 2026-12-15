/**
 * @cleverwing/dsh-dafeiyu-tts v0.2.0 —— DeepSeek Harness (DSH 0.2.x & 0.3.x) 双端云端音频插件。
 *
 * 自动注册：
 * 1. 6 个原生 Agent 工具：
 *    - `dafeiyu_tts_speak`: 活人感语音合成（20 内置声线 + 10s 克隆，支持 mp3/opus/wav/speed）
 *    - `dafeiyu_tts_asmr`: 44.1kHz 真双耳立体声 AI 娘 ASMR（舔耳/口腔音/采耳/扫麦/史莱姆/吹气）
 *    - `dafeiyu_tts_song_list`: 免费浏览云端 Seed-VC 翻唱成品曲库
 *    - `dafeiyu_tts_song_request`: 点歌 / 让 AI 娘学会一首歌唱给用户听（失败自动退额）
 *    - `dafeiyu_tts_voices`: 查询全部 20 套内置声线与个人克隆声线
 *    - `dafeiyu_tts_usage`: 查询本周已用与剩余合成时长
 * 2. 宿主服务提供：`ctx.dafeiyuTts` 与标准 `speechSynthesis` 服务（无缝联动 dsh-pet / dsh-qqbot / dsh-novel）
 * 3. Web UI 设置与浏览器播放层：`/dafeiyu-tts/settings` 与 `/dafeiyu-tts/client.js`（自动朗读/缓存/打断/蓝牙缓冲）
 * 4. 会话级自动朗读事件监听（`session/event` / `turn/end`）：支持安静模式、跳过代码与按会话选音色
 */
import os from 'node:os';
import path from 'node:path';
import {
  CORE_SPEECH_TAGS,
  DaFeiYuTtsClient,
  DEFAULT_BASE_URL,
  filterReplyForSpeech,
  OFFICIAL_VOICES,
  stripSpeechTags,
} from './client.js';
import { SettingsStore } from './settings-store.js';
import { createWebUiHandler } from './web-ui.js';

export const name = 'dsh-dafeiyu-tts';
export const inject = { optional: ['tools', 'webServer', 'settings', 'speechSynthesis'] };

export const SYSTEM_PROMPT_VOICE_HINT = [
  '【大肥鱼云端音频平台（tts.licoai.tech）v0.2.0 已启用】',
  '同一把 API Key 统一解锁：活人感 TTS（dafeiyu_tts_speak，20 声线 + 10 秒免费克隆）、44.1kHz 真双耳 ASMR（dafeiyu_tts_asmr）与 Seed-VC 点歌翻唱（dafeiyu_tts_song_list / dafeiyu_tts_song_request）。',
  `支持在台词正文自然穿插以下 12 个零漏读语气标签：${CORE_SPEECH_TAGS.join('、')}；严禁只发纯标签不配正文，自然停顿请用「……」。`,
].join('\n');

export function apply(ctx, config = {}) {
  const store = new SettingsStore(config.settingsPath, {
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    ...(config.defaultVoice ? { defaultVoice: config.defaultVoice } : {}),
    ...(config.format ? { format: config.format } : {}),
  });

  const outDir = config.outputDir || path.join(os.tmpdir(), 'dafeiyu-tts-out');
  const getClient = () => {
    const s = store.get();
    return new DaFeiYuTtsClient({
      baseUrl: s.baseUrl || DEFAULT_BASE_URL,
      apiKey: store.effectiveApiKey(),
      defaultVoice: s.defaultVoice || 'deepseek',
      fetch: config.fetch,
    });
  };

  let activeAutoAbort = null;

  const serviceApi = {
    name,
    version: '0.2.0',
    store,
    getClient,
    stripSpeechTags,
    filterReplyForSpeech,
    officialVoices: OFFICIAL_VOICES,
    coreTags: CORE_SPEECH_TAGS,
    async speak(text, opts = {}) {
      const cfg = store.get();
      const fmt = opts.format || cfg.format || 'wav';
      const ext = fmt === 'mp3' ? 'mp3' : (fmt === 'opus' || fmt === 'ogg') ? 'ogg' : 'wav';
      const file = opts.outPath === false ? undefined : (opts.outPath || path.join(outDir, `dfy-${Date.now()}.${ext}`));
      return getClient().speak(text, {
        voice: opts.voice || cfg.defaultVoice,
        format: fmt,
        sampleRate: opts.sampleRate,
        speed: opts.speed ?? cfg.speed,
        signal: opts.signal,
        outPath: file,
      });
    },
    async synthesize(opts = {}) {
      // Compatible with standard DSH `speechSynthesis` consumers (dsh-pet / dsh-qqbot / dsh-novel)
      const res = await serviceApi.speak(opts.text || opts.input || '', {
        voice: opts.voice,
        format: opts.format || 'mp3',
        sampleRate: opts.sampleRate,
        speed: opts.speed,
        signal: opts.signal,
        outPath: opts.outPath ?? false,
      });
      return {
        audio: res.audio,
        mime: res.contentType,
        format: res.format,
        voice: res.voice,
        displayText: res.displayText,
      };
    },
    async asmr(opts = {}) {
      const fmt = opts.format || 'wav';
      const file = opts.outPath === false ? undefined : (opts.outPath || path.join(outDir, `dfy-asmr-${Date.now()}.${fmt}`));
      return getClient().asmr({ ...opts, format: fmt, outPath: file });
    },
    listSongs: () => getClient().listSongs(),
    requestSong(opts = {}) {
      const file = opts.outPath || (opts.poll ? path.join(outDir, `dfy-song-${Date.now()}.mp3`) : undefined);
      return getClient().requestSong({ ...opts, outPath: file });
    },
    listVoices: () => getClient().listVoices(),
    getUsage: () => getClient().getUsage(),
    listModels: () => getClient().listModels(),
    stop() {
      if (activeAutoAbort) {
        try { activeAutoAbort.abort(); } catch {}
        activeAutoAbort = null;
      }
    },
  };

  if (ctx && typeof ctx.provide === 'function') {
    ctx.provide('dafeiyuTts', serviceApi);
    if (!ctx.speechSynthesis) {
      try { ctx.provide('speechSynthesis', serviceApi); } catch {}
    }
  } else if (ctx) {
    ctx.dafeiyuTts = serviceApi;
    if (!ctx.speechSynthesis) ctx.speechSynthesis = serviceApi;
  }

  // 注册 DSH Web UI 路由（设置页 + 浏览器朗读交互脚本 + 宿主代理接口）
  const webUiHandler = createWebUiHandler({ store, getClient, prefix: '/dafeiyu-tts' });
  serviceApi.webUiHandler = webUiHandler;
  if (ctx?.webServer) {
    try {
      if (typeof ctx.webServer.registerRoute === 'function') {
        ctx.webServer.registerRoute('/dafeiyu-tts', webUiHandler);
      } else if (typeof ctx.webServer.use === 'function') {
        ctx.webServer.use('/dafeiyu-tts', webUiHandler);
      }
    } catch {}
  }

  // 会话事件自动朗读 Hook（监听 turn/end 与新轮次即时打断）
  if (ctx && typeof ctx.on === 'function') {
    ctx.on('turn/start', () => serviceApi.stop());
    ctx.on('turn/end', async (evt) => {
      try {
        const cfg = store.get();
        const prof = store.voiceForSession(evt?.sessionId);
        if (!prof.autoRead || !store.effectiveApiKey()) return;
        const raw = evt?.text || evt?.summary || '';
        const cleaned = filterReplyForSpeech(raw, {
          skipCodeBlocks: cfg.skipCodeBlocks,
          skipTables: cfg.skipTables,
          skipUrls: cfg.skipUrls,
          skipFilePaths: cfg.skipFilePaths,
          customStripPatterns: cfg.customStripPatterns,
          maxChars: cfg.maxAutoReadChars,
        });
        if (!cleaned) return;
        serviceApi.stop();
        const ctrl = new AbortController();
        activeAutoAbort = ctrl;
        const res = await serviceApi.speak(cleaned, {
          voice: prof.voice,
          speed: prof.speed,
          format: cfg.format,
          signal: ctrl.signal,
        });
        if (typeof ctx.emit === 'function') {
          ctx.emit('dafeiyu-tts/audio-ready', {
            sessionId: evt?.sessionId,
            voice: res.voice,
            savedPath: res.savedPath,
            displayText: res.displayText,
          });
        }
      } catch {
        // auto-read errors never disrupt chat
      } finally {
        activeAutoAbort = null;
      }
    });
  }

  // 动态注册 6 个原生 DSH Agent 工具（与 tts.licoai.tech/skill.md 完全一致）
  const tools = ctx?.tools;
  if (tools && typeof tools.register === 'function') {
    const registerSafe = (def) => {
      try { tools.register(def); } catch {}
    };

    registerSafe({
      name: 'dafeiyu_tts_speak',
      description: '使用大肥鱼云端 TTS (tts.licoai.tech) 将台词合成为活人感语音（0 显存，20 套内置声线 + 10 秒克隆，支持 [轻笑]/[叹气]/[亲亲] 等 12 个零漏读语气词、mp3/wav/opus 与语速调节）。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要朗读的台词正文，可含 [轻笑]/[叹气]/[亲亲] 等标签，不可为空。' },
          voice: { type: 'string', description: '音色 ID：deepseek（大肥鱼）/ claude（小克）/ gemini（吉奇猫）/ gpt（龙娘）/ fish-ad-xuejie 等 20 套内置声线或个人克隆 ID。' },
          format: { type: 'string', enum: ['wav', 'mp3', 'opus', 'pcm'], description: '音频格式，默认按插件设置（推荐 mp3 省流量或 wav 无损）。' },
          speed: { type: 'number', description: '语速倍率 0.5–2.0，默认 1.0。' },
          outPath: { type: 'string', description: '可选：保存音频的目标路径。' },
        },
        required: ['text'],
      },
      async execute(args) {
        const res = await serviceApi.speak(args.text, {
          voice: args.voice,
          format: args.format,
          speed: args.speed,
          outPath: args.outPath,
        });
        return {
          ok: true,
          voice: res.voice,
          format: res.format,
          savedPath: res.savedPath,
          bytes: res.audio.length,
          displayText: res.displayText,
          remainingSeconds: res.remainingSeconds,
        };
      },
    });

    registerSafe({
      name: 'dafeiyu_tts_asmr',
      description: '生成 44.1kHz 真双耳立体声 AI 娘 ASMR（舔耳/口腔音/采耳/扫麦/史莱姆/吹耳 + 贴耳轻语，15–300 秒，1:1 按秒扣费）。',
      parameters: {
        type: 'object',
        properties: {
          triggers: { type: 'array', items: { type: 'string' }, description: '触发音列表，支持中英文：舔耳(earlick)/口腔音(mouth)/采耳(earpick)/扫麦(brush)/史莱姆(slime)/吹耳(blow)。' },
          voice: { type: 'string', description: '角色声线：claude（默认）/ deepseek / gemini / gpt。' },
          duration: { type: 'number', description: '生成时长（秒，15–300，默认 30）。' },
          ear: { type: 'string', enum: ['left', 'right', 'sweep', 'surround'], description: '双耳声像，默认 sweep（左右交替）。' },
          viewer: { type: 'string', description: '称呼，默认「主人」。' },
          text: { type: 'string', description: '可选极短贴耳轻语（传 "__NONE__" 为纯触发音）。' },
          format: { type: 'string', enum: ['wav', 'mp3'], description: '输出格式，默认 wav。' },
          outPath: { type: 'string', description: '可选：保存文件路径。' },
        },
        required: ['triggers'],
      },
      async execute(args) {
        const res = await serviceApi.asmr(args);
        return {
          ok: true,
          voice: res.voice,
          triggers: res.triggers,
          duration: res.duration,
          format: res.format,
          savedPath: res.savedPath,
          bytes: res.audio.length,
          billedSeconds: res.billedSeconds,
        };
      },
    });

    registerSafe({
      name: 'dafeiyu_tts_song_list',
      description: '免费浏览云端 Seed-VC 翻唱成品曲库及当前 API Key 已解锁状态。',
      parameters: { type: 'object', properties: {} },
      execute: () => serviceApi.listSongs(),
    });

    registerSafe({
      name: 'dafeiyu_tts_song_request',
      description: '按歌名或 B 站 BV 号点歌 / 让 AI 娘用 Seed-VC 学会一首歌唱给用户听（按歌曲时长 1:1 扣费，同周期不重复扣费，失败自动退款）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '中文/英文歌名（与 bvid 二选一）。' },
          bvid: { type: 'string', description: 'B 站视频 BV 号（与 query 二选一）。' },
          voice: { type: 'string', description: '翻唱角色声线，默认 deepseek。' },
          poll: { type: 'boolean', description: '是否等待翻唱完成并下载 320kbps mix.mp3，默认 true。' },
          outPath: { type: 'string', description: '可选：成品 MP3 保存路径。' },
        },
      },
      execute: (args) => serviceApi.requestSong({ ...args, poll: args.poll !== false }),
    });

    registerSafe({
      name: 'dafeiyu_tts_voices',
      description: '列出当前大肥鱼 TTS 账户可用的全部 20 套内置声线与个人免费克隆声线 ID。',
      parameters: { type: 'object', properties: {} },
      execute: () => serviceApi.listVoices(),
    });

    registerSafe({
      name: 'dafeiyu_tts_usage',
      description: '查询当前大肥鱼 TTS API Key 本周已用与剩余语音合成时长。',
      parameters: { type: 'object', properties: {} },
      execute: () => serviceApi.getUsage(),
    });
  }

  return serviceApi;
}

export * from './client.js';
export * from './settings-store.js';
export * from './web-ui.js';
