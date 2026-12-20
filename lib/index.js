/**
 * @cleverwing/dsh-dafeiyu-tts —— DeepSeek Harness 云端音频插件。
 *
 * 自动注册：
 * 1. 6 个原生 Agent 工具：
 *    - `dafeiyu_tts_speak`: 语音合成（官方及个人音色，支持 mp3/opus/wav/speed）
 *    - `dafeiyu_tts_asmr`: 44.1kHz 真双耳立体声 AI 娘 ASMR（舔耳/口腔音/采耳/扫麦/史莱姆/吹气）
 *    - `dafeiyu_tts_song_list`: 免费浏览云端 Seed-VC 翻唱成品曲库
 *    - `dafeiyu_tts_song_request`: 点歌 / 让 AI 娘学会一首歌唱给用户听（失败自动退额）
 *    - `dafeiyu_tts_voices`: 查询账户可用音色
 *    - `dafeiyu_tts_usage`: 查询本周已用与剩余合成时长
 * 2. 宿主服务：`ctx.dafeiyuTts`，不覆盖音色工坊提供的 speechSynthesis。
 * 3. Web UI 设置与浏览器播放层：`/dafeiyu-tts/settings` 与 `/dafeiyu-tts/client.js`（自动朗读/缓存/打断/蓝牙缓冲）
 * 4. 会话级自动朗读事件监听（`session/event` / `turn/end`）：支持安静模式、跳过代码与按会话选音色
 */
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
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
// Cordis 4 treats every object key as a required service. A service named
// "optional" never appears; use a nested injection for the Web host instead.
export const inject = ['tools'];
const pkg = createRequire(import.meta.url)('../package.json');

export const SYSTEM_PROMPT_VOICE_HINT = [
  `大肥鱼 TTS v${pkg.version}：先通过 dafeiyu_tts_voices 查询可用音色。`,
  '合成文本会发送到云端，需付费额度；只在用户明确要求后合成语音、ASMR 或点歌。不在聊天中索取密钥。',
  `可在正文中使用 ${CORE_SPEECH_TAGS.join('、')}；不要单发标签。`,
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
    version: pkg.version,
    store,
    getClient,
    stripSpeechTags,
    filterReplyForSpeech,
    officialVoices: OFFICIAL_VOICES,
    coreTags: CORE_SPEECH_TAGS,
    async speak(text, opts = {}) {
      const cfg = store.get();
      const fmt = opts.format || cfg.format || 'wav';
      const ext = { mp3:'mp3', opus:'ogg', ogg:'ogg', pcm:'pcm', aac:'aac', wav:'wav' }[fmt] || 'wav';
      const file = opts.outPath === false ? undefined : (opts.outPath || path.join(outDir, `dfy-${randomUUID()}.${ext}`));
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
      // Legacy consumers that request a binary audio response.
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
      const file = opts.outPath === false ? undefined : (opts.outPath || path.join(outDir, `dfy-asmr-${randomUUID()}.${fmt === 'mp3' ? 'mp3' : 'wav'}`));
      return getClient().asmr({ ...opts, format: fmt, outPath: file });
    },
    listSongs: signal => getClient().listSongs(signal),
    requestSong(opts = {}) {
      const file = opts.outPath || (opts.poll ? path.join(outDir, `dfy-song-${randomUUID()}.mp3`) : undefined);
      return getClient().requestSong({ ...opts, outPath: file });
    },
    listVoices: signal => getClient().listVoices(signal),
    getUsage: signal => getClient().getUsage(signal),
    listModels: signal => getClient().listModels(signal),
    stop() {
      if (activeAutoAbort) {
        try { activeAutoAbort.abort(); } catch {}
        activeAutoAbort = null;
      }
    },
  };

  // Modern hosts let the workshop own its provider registry; this is not a registry.
  const managedHost = typeof ctx?.inject === 'function';
  const legacy = !managedHost && typeof ctx?.webServer?.register !== 'function';
  if (ctx && typeof ctx.provide === 'function') {
    ctx.provide('dafeiyuTts', serviceApi);
    if (legacy && !ctx.speechSynthesis) ctx.provide('speechSynthesis', serviceApi);
  } else if (ctx) {
    ctx.dafeiyuTts = serviceApi;
    if (legacy && !ctx.speechSynthesis) ctx.speechSynthesis = serviceApi;
  }

  // 注册 DSH Web UI 路由（设置页 + 浏览器朗读交互脚本 + 宿主代理接口）
  const webUiHandler = createWebUiHandler({ store, getClient, prefix: '/dafeiyu-tts' });
  serviceApi.webUiHandler = webUiHandler;
  function mountWeb(webCtx) {
    const mount = () => webCtx.webServer.register({ kind: 'prefix', path: '/dafeiyu-tts', handler: webUiHandler });
    if (typeof webCtx.effect === 'function') webCtx.effect(mount);
    else mount();
    webCtx.on?.('webserver/index-inject', table => {
      table.push({ kind: 'script-src', placement: 'body', src: '/dafeiyu-tts/client.js' });
    });
  }
  if (managedHost) {
    ctx.inject(['webServer'], mountWeb);
  } else if (!legacy) {
    mountWeb(ctx);
  } else if (typeof ctx?.webServer?.registerRoute === 'function') {
    ctx.webServer.registerRoute('/dafeiyu-tts', webUiHandler);
  } else if (typeof ctx?.webServer?.use === 'function') {
    ctx.webServer.use('/dafeiyu-tts', webUiHandler);
  }

  // 会话事件自动朗读 Hook（监听 turn/end 与新轮次即时打断）
  if (legacy && typeof ctx?.on === 'function') {
    const recentTurns = new Map();
    ctx.on('turn/start', () => serviceApi.stop());
    ctx.on('turn/end', async (evt) => {
      let ctrl;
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
        if (evt?.turnId != null) {
          const turnKey = JSON.stringify([evt.sessionId, evt.turnId]);
          if (recentTurns.has(turnKey)) return;
          recentTurns.set(turnKey, true);
          if (recentTurns.size > 128) recentTurns.delete(recentTurns.keys().next().value);
        }
        serviceApi.stop();
        ctrl = new AbortController();
        activeAutoAbort = ctrl;
        const res = await serviceApi.speak(cleaned, {
          voice: prof.voice,
          speed: prof.speed,
          format: cfg.format,
          signal: ctrl.signal,
        });
        if (!ctrl.signal.aborted && typeof ctx.emit === 'function') {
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
        if (activeAutoAbort === ctrl) activeAutoAbort = null;
      }
    });
  }

  // DSH requires a schema and renderer even for tools that only return JSON.
  const tools = ctx?.tools;
  if (tools && typeof tools.register === 'function') {
    const register = def => tools.register({
      ...def,
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted();
        const value = await def.execute(args, exec?.signal);
        // Neither binary audio nor a personal invitation belongs in an agent transcript.
        const { audio, referral, ...result } = value;
        return Object.fromEntries(Object.entries(result).filter(([, v]) => v !== undefined));
      },
    });

    register({
      name: 'dafeiyu_tts_speak',
      description: '按用户要求将指定正文发到大肥鱼云端合成语音，消耗套餐时长。支持 [轻笑]、[叹气] 等语气标签。返回音频文件信息。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要朗读的台词正文，可含 [轻笑]/[叹气]/[亲亲] 等标签，不可为空。' },
          voice: { type: 'string', description: '音色 ID：deepseek（大肥鱼）/ claude（小克）/ gemini2（吉奇猫 2）/ gpt2（龙娘 2）或账户可用 ID。' },
          format: { type: 'string', enum: ['wav', 'mp3', 'opus', 'pcm'], description: '音频格式，默认按插件设置（推荐 mp3 省流量或 wav 无损）。' },
          speed: { type: 'number', description: '语速倍率 0.5–2.0，默认 1.0。' },
          outPath: { type: 'string', description: '可选：保存音频的目标路径。' },
        },
        required: ['text'],
      },
      async execute(args, signal) {
        const res = await serviceApi.speak(args.text, {
          signal,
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

    register({
      name: 'dafeiyu_tts_asmr',
      description: '生成 44.1kHz 真双耳立体声 AI 娘 ASMR（舔耳/口腔音/采耳/扫麦/史莱姆/吹耳 + 贴耳轻语，15–300 秒，1:1 按秒扣费）。',
      parameters: {
        type: 'object',
        properties: {
          triggers: { type: 'array', items: { type: 'string' }, description: '触发音列表，支持中英文：舔耳(earlick)/口腔音(mouth)/采耳(earpick)/扫麦(brush)/史莱姆(slime)/吹耳(blow)。' },
          voice: { type: 'string', description: '角色声线：claude / deepseek / gemini2 / gpt2。' },
          duration: { type: 'number', description: '生成时长（秒，15–300，默认 30）。' },
          ear: { type: 'string', enum: ['left', 'right', 'sweep', 'surround'], description: '双耳声像，默认 sweep（左右交替）。' },
          viewer: { type: 'string', description: '称呼，默认「主人」。' },
          text: { type: 'string', description: '可选极短贴耳轻语（传 "__NONE__" 为纯触发音）。' },
          format: { type: 'string', enum: ['wav', 'mp3'], description: '输出格式，默认 wav。' },
          outPath: { type: 'string', description: '可选：保存文件路径。' },
        },
        required: ['triggers'],
      },
      async execute(args, signal) {
        const res = await serviceApi.asmr({ ...args, signal });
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

    register({
      name: 'dafeiyu_tts_song_list',
      description: '免费浏览云端 Seed-VC 翻唱成品曲库及当前 API Key 已解锁状态。',
      parameters: { type: 'object', properties: {} },
      execute: (_, signal) => serviceApi.listSongs(signal),
    });

    register({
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
      timeoutMs: 380000,
      execute: (args, signal) => serviceApi.requestSong({ ...args, poll: args.poll !== false, signal }),
    });

    register({
      name: 'dafeiyu_tts_voices',
      description: '列出当前大肥鱼 TTS 账户可用音色与个人克隆 ID，不发起合成。',
      parameters: { type: 'object', properties: {} },
      execute: (_, signal) => serviceApi.listVoices(signal),
    });

    register({
      name: 'dafeiyu_tts_usage',
      description: '查询当前大肥鱼 TTS API Key 本周已用与剩余语音合成时长。',
      parameters: { type: 'object', properties: {} },
      execute: (_, signal) => serviceApi.getUsage(signal),
    });
  }

  return serviceApi;
}

export * from './client.js';
export * from './settings-store.js';
export * from './web-ui.js';
