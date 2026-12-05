/**
 * 大肥鱼云端 TTS (https://tts.licoai.tech/tts-api/) 零依赖客户端与防坑工具库。
 * - 支持 4 套官方定版声线（deepseek / claude / gemini / gpt）与个人 10 秒克隆声线
 * - 内置 12 个实测零漏读中文副语言标签规范、纯标签防空保护、字幕方括号自动剥离
 * - 支持 WAV 头严格校验与本地 OpenAI 兼容 /v1/audio/speech 桥接
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export const DEFAULT_BASE_URL = 'https://tts.licoai.tech/tts-api';
export const API_KEY_REGEX = /^dfy_sk_[A-Za-z0-9_-]{43}$/;
export const MAX_BODY_BYTES = 32000;

export const OFFICIAL_VOICES = Object.freeze({
  deepseek: '大肥鱼（爽朗直爽鲸鱼娘）',
  claude: '小克（温柔治愈深夜电台）',
  gemini: '吉奇猫（灵动俏皮猫系声线）',
  gpt: '龙娘（清冷矜持优雅克制）',
});

/** 实测零漏读的 12 个一级核心副语言标签 */
export const CORE_SPEECH_TAGS = Object.freeze([
  '[轻笑]', '[偷笑]', '[giggles]', '[大笑]',
  '[叹气]', '[gasps]', '[打哈欠]', '[亲亲]',
  '[清嗓子]', '[嗯]', '[哼]', '[呼气]',
]);

const TAG_NORMALIZE_MAP = Object.freeze({
  '[咯咯笑]': '[giggles]',
  '[吸气]': '[gasps]',
  '[飞吻]': '[亲亲]',
  '[波波]': '[亲亲]',
  '[kiss]': '[亲亲]',
});

const UNSUPPORTED_TAGS_RE = /\[(?:pause|停顿|鼓掌|掌声|拍手|clapping|cheering|sneeze|打喷嚏|思考|thinking)\]/gi;
const BRACKET_TAG_RE = /\[[^\]\r\n]{1,32}\]/g;

/** 剥离方括号语音标签，供桌宠气泡、OBS 字幕与公屏安全展示。 */
export function stripSpeechTags(text) {
  return String(text ?? '')
    .replace(BRACKET_TAG_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 规范化送往 TTS 的正文：映射高稳别名、移除无效标签，并禁止仅含标签的无正文输入。 */
export function prepareTtsText(rawText) {
  let text = String(rawText ?? '').trim();
  for (const [alias, canonical] of Object.entries(TAG_NORMALIZE_MAP)) {
    text = text.replaceAll(alias, canonical);
  }
  text = text.replace(UNSUPPORTED_TAGS_RE, '……').trim();
  const visible = stripSpeechTags(text);
  if (!visible) {
    throw new Error('朗读正文不能为空（禁止仅发送无正文的声音标签）');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES - 256) {
    throw new Error('单次朗读文本过长（超过 32KB 限制），请分段合成');
  }
  return text;
}

export function isValidWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return false;
  return buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WAVE';
}

export function resolveApiKey(explicitKey) {
  const key = String(explicitKey || process.env.DAFEIYU_TTS_API_KEY || '').trim();
  if (!key) {
    throw new Error('缺少大肥鱼 TTS API Key，请设置环境变量 DAFEIYU_TTS_API_KEY 或前往 https://tts.licoai.tech/ 获取');
  }
  return key;
}

export class DaFeiYuTtsClient {
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || process.env.DAFEIYU_TTS_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.apiKey = opts.apiKey || '';
    this.defaultVoice = String(opts.defaultVoice || 'deepseek');
    this.timeoutMs = Number(opts.timeoutMs || 60000);
    this.fetchImpl = opts.fetch || globalThis.fetch;
  }

  _key() {
    return resolveApiKey(this.apiKey);
  }

  async health() {
    const res = await this.fetchImpl(`${this.baseUrl}/health`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`health HTTP ${res.status}`);
    return res.json();
  }

  async listVoices() {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/voices`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`voices HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  async getUsage() {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/usage`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`usage HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /**
   * 合成语音，返回 { audio: Buffer, displayText: string, voice: string, savedPath?: string }。
   */
  async speak(text, opts = {}) {
    const prepared = prepareTtsText(text);
    const voice = String(opts.voice || this.defaultVoice || 'deepseek').trim();
    const format = String(opts.format || 'wav').trim().toLowerCase();
    const body = JSON.stringify({ text: prepared, voice, format });
    const res = await this.fetchImpl(`${this.baseUrl}/v1/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this._key()}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DaFeiYu TTS HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (format === 'wav' && !isValidWav(audio)) {
      throw new Error('服务端返回内容不是有效的 WAV 音频');
    }
    let savedPath;
    if (opts.outPath) {
      savedPath = path.resolve(opts.outPath);
      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      fs.writeFileSync(savedPath, audio);
    }
    return {
      audio,
      displayText: stripSpeechTags(prepared),
      spokenText: prepared,
      voice,
      format,
      savedPath,
    };
  }
}

/**
 * 启动本地 OpenAI 兼容 /v1/audio/speech 代理服务（供 SillyTavern / AstrBot / Coopanion / OpenClaw 零代码接入）。
 * 自动将 OpenAI 常见音色名（alloy/nova/shimmer/onyx）或大肥鱼官方 ID 映射到大肥鱼云端 TTS。
 */
const OPENAI_VOICE_MAP = Object.freeze({
  alloy: 'deepseek',
  nova: 'gemini',
  shimmer: 'claude',
  onyx: 'gpt',
  echo: 'deepseek',
  fable: 'claude',
});

export function createOpenAiCompatProxy(client, opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = Number(opts.port ?? 18094);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '').split('?')[0];
      if (req.method === 'GET' && (urlPath === '/health' || urlPath === '/v1/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, service: 'dsh-dafeiyu-tts-proxy', voices: Object.keys(OFFICIAL_VOICES) }));
        return;
      }
      if (req.method === 'POST' && (urlPath === '/v1/audio/speech' || urlPath === '/audio/speech')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = JSON.parse(raw || '{}');
        const input = body.input ?? body.text ?? '';
        const reqVoice = String(body.voice || client.defaultVoice || 'deepseek').trim();
        const mappedVoice = OPENAI_VOICE_MAP[reqVoice.toLowerCase()] || reqVoice;
        const result = await client.speak(input, { voice: mappedVoice, format: 'wav' });
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': String(result.audio.length),
          'X-DaFeiYu-Voice': result.voice,
        });
        res.end(result.audio);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found', hint: 'POST /v1/audio/speech' }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(err?.message || err) }));
    }
  });
  return { server, host, port };
}
