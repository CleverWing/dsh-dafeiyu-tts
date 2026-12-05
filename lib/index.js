/**
 * @cleverwing/dsh-dafeiyu-tts —— DeepSeek Harness (DSH) 原生语音合成插件入口。
 *
 * 自动向 DSH 注册 3 个语音工具并暴露 `ctx.dafeiyuTts` 服务：
 * - `dafeiyu_tts_speak`: 合成大肥鱼/小克/吉奇猫/龙娘或克隆音色 WAV（0 显存占用）
 * - `dafeiyu_tts_voices`: 查看当前账户可用官方声线与个人克隆声线
 * - `dafeiyu_tts_usage`: 查询本周已用与剩余合成额度
 */
import os from 'node:os';
import path from 'node:path';
import {
  CORE_SPEECH_TAGS,
  DaFeiYuTtsClient,
  DEFAULT_BASE_URL,
  OFFICIAL_VOICES,
  stripSpeechTags,
} from './client.js';

export const name = 'dsh-dafeiyu-tts';
export const inject = { optional: ['tools'] };

export const SYSTEM_PROMPT_VOICE_HINT = [
  '【大肥鱼云端语音（tts.licoai.tech）已启用】',
  '调用 `dafeiyu_tts_speak` 可用 0 显存云端合成活人感语音（可选音色：deepseek 大肥鱼 / claude 小克 / gemini 吉奇猫 / gpt 龙娘，或个人克隆 ID）。',
  `支持在台词正文自然穿插以下 12 个零漏读语气标签：${CORE_SPEECH_TAGS.join('、')}；严禁只发纯标签不配正文，自然停顿请用「……」。`,
].join('\n');

export function apply(ctx, config = {}) {
  const client = new DaFeiYuTtsClient({
    baseUrl: config.baseUrl || DEFAULT_BASE_URL,
    apiKey: config.apiKey || '',
    defaultVoice: config.defaultVoice || 'deepseek',
  });

  const outDir = config.outputDir || path.join(os.tmpdir(), 'dafeiyu-tts-out');

  const serviceApi = {
    client,
    stripSpeechTags,
    officialVoices: OFFICIAL_VOICES,
    coreTags: CORE_SPEECH_TAGS,
    async speak(text, opts = {}) {
      const file = opts.outPath || path.join(outDir, `dfy-${Date.now()}.wav`);
      return client.speak(text, { ...opts, outPath: file });
    },
    listVoices: () => client.listVoices(),
    getUsage: () => client.getUsage(),
  };

  if (ctx && typeof ctx.provide === 'function') {
    ctx.provide('dafeiyuTts', serviceApi);
  } else if (ctx) {
    ctx.dafeiyuTts = serviceApi;
  }

  // 若宿主提供了 DSH tools 注册器，动态注册 3 个原生工具
  const tools = ctx?.tools;
  if (tools && typeof tools.register === 'function') {
    const registerSafe = (def) => {
      try {
        tools.register(def);
      } catch (_) {}
    };
    registerSafe({
      name: 'dafeiyu_tts_speak',
      description: '使用大肥鱼云端 TTS (tts.licoai.tech) 将中文台词合成为 44.1kHz 高自然度 WAV 语音（本地 0 显存，支持 [轻笑][叹气][亲亲] 等 12 个语气词）。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要朗读的中文台词正文，可含 [轻笑]/[叹气]/[亲亲] 等标签，不可为空。' },
          voice: { type: 'string', description: '音色 ID：deepseek（大肥鱼）/ claude（小克）/ gemini（吉奇猫）/ gpt（龙娘）或个人克隆 ID。' },
          outPath: { type: 'string', description: '可选：保存 WAV 的目标路径。' },
        },
        required: ['text'],
      },
      async execute(args) {
        const res = await serviceApi.speak(args.text, { voice: args.voice, outPath: args.outPath });
        return {
          ok: true,
          voice: res.voice,
          savedPath: res.savedPath,
          bytes: res.audio.length,
          displayText: res.displayText,
        };
      },
    });
    registerSafe({
      name: 'dafeiyu_tts_voices',
      description: '列出当前大肥鱼 TTS 账户可用的官方音色与个人克隆音色 ID。',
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
