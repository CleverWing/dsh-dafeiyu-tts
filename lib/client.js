/**
 * 大肥鱼云端 TTS (https://tts.licoai.tech/tts-api/) v0.2.0 零依赖客户端与防坑工具库。
 * - 支持 20 套内置声线（含大肥鱼/小克/吉奇猫/龙娘 + 方言/日韩/二次元）与个人 10 秒免费克隆声线
 * - 支持全部 6 项云端能力：活人感 TTS、44.1kHz 真双耳 ASMR、Seed-VC 点歌翻唱、音色目录、模型目录与周用量
 * - 支持 mp3/opus/aac/wav/pcm、sample_rate (16k/24k/44.1k)、speed (0.5–2.0)、AbortSignal 即时打断
 * - 内置智能文本清洗（自动跳过代码块/表格/URL/文件路径/颜文字，保留 12 个实测零漏读语气标签）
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

const UNSUPPORTED_TAGS_RE = /\[(?:pause|停顿|鼓掌|掌声|拍手|热烈鼓掌|欢呼|clapping|cheering|sneeze|打喷嚏|思考|thinking)\]/gi;
const BRACKET_TAG_RE = /\[[^\]\r\n]{1,32}\]/g;
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const MD_TABLE_LINE_RE = /^\s*\|.*\|\s*$/gm;
const MD_LINK_RE = /\[([^\]]{1,80})\]\((?:https?:\/\/|mailto:)[^)]+\)/g;
const RAW_URL_RE = /https?:\/\/[^\s\u4e00-\u9fff]+/g;
const FILE_PATH_RE = /(?:[A-Za-z]:\\|\/(?:Users|home|srv|etc|var|opt|tmp)\/)[^\s\u4e00-\u9fff，。！？；：]+/g;
const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9:_-]{0,32}(?:\s+[^<>]{0,160})?\/?>/g;
const KAOMOJI_RE = /[(\（][^\w\u4e00-\u9fff]{2,18}[)\）]/g;

/** 剥离方括号语音标签，供桌宠气泡、OBS 字幕与公屏安全展示。 */
export function stripSpeechTags(text) {
  return String(text ?? '')
    .replace(BRACKET_TAG_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 智能过滤 AI 回复用于朗读：跳过代码块、Markdown 表格、URL、本地文件路径、HTML 与颜文字，
 * 可选自定义正则与安静模式最大字数截断，同时完整保留 Drama 3 `[标签]`。
 */
export function filterReplyForSpeech(rawText, opts = {}) {
  const {
    skipCodeBlocks = true,
    skipTables = true,
    skipUrls = true,
    skipFilePaths = true,
    customStripPatterns = [],
    maxChars = 0,
  } = opts;

  let text = String(rawText ?? '');
  if (skipCodeBlocks) text = text.replace(FENCED_CODE_RE, ' ');
  if (skipTables) text = text.replace(MD_TABLE_LINE_RE, ' ');
  text = text.replace(MD_LINK_RE, '$1');
  if (skipUrls) text = text.replace(RAW_URL_RE, ' ');
  if (skipFilePaths) text = text.replace(FILE_PATH_RE, ' ');

  // 保护方括号语气标签
  const stashed = [];
  text = text.replace(BRACKET_TAG_RE, (m) => {
    stashed.push(m);
    return `\u001eTAG${stashed.length - 1}\u001e`;
  });

  text = text
    .replace(HTML_TAG_RE, ' ')
    .replace(/[<>]/g, ' ')
    .replace(KAOMOJI_RE, ' ')
    .replace(/`([^`\r\n]{1,60})`/g, '$1')
    .replace(/`/g, '')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1');

  for (const pat of customStripPatterns || []) {
    if (!pat) continue;
    try {
      const rx = pat instanceof RegExp ? pat : new RegExp(String(pat), 'g');
      text = text.replace(rx, ' ');
    } catch {
      // ignore invalid user regex
    }
  }

  stashed.forEach((tok, i) => {
    text = text.replaceAll(`\u001eTAG${i}\u001e`, tok);
  });

  text = text.replace(/[ \t]{2,}/g, ' ').replace(/\n{2,}/g, '。').trim();

  if (maxChars > 0 && [...text].length > maxChars) {
    const slice = [...text].slice(0, maxChars).join('');
    const cut = Math.max(
      slice.lastIndexOf('。'),
      slice.lastIndexOf('！'),
      slice.lastIndexOf('？'),
      slice.lastIndexOf('!'),
      slice.lastIndexOf('?'),
    );
    text = (cut >= Math.floor(maxChars * 0.45) ? slice.slice(0, cut + 1) : slice).trim();
  }
  return text;
}

/** 规范化送往 TTS 的正文：映射高稳别名、移除无效标签，并禁止仅含标签的无正文输入。 */
export function prepareTtsText(rawText, filterOpts = null) {
  let text = filterOpts ? filterReplyForSpeech(rawText, filterOpts) : String(rawText ?? '').trim();
  for (const [alias, canonical] of Object.entries(TAG_NORMALIZE_MAP)) {
    text = text.replaceAll(alias, canonical);
  }
  text = text.replace(UNSUPPORTED_TAGS_RE, '……').trim();
  const visible = stripSpeechTags(text);
  if (!visible) {
    throw new Error('朗读正文不能为空（禁止仅发送无正文的声音标签或纯代码）');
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

function combineSignals(timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(externalSignal.reason || new Error('Aborted'));
  if (externalSignal.aborted) { ctrl.abort(externalSignal.reason); return ctrl.signal; }
  externalSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', () => ctrl.abort(timeoutSignal.reason), { once: true });
  return ctrl.signal;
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

  async listModels() {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`models HTTP ${res.status}: ${await res.text()}`);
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
   * 合成活人感语音（支持 wav/pcm/mp3/opus/aac、sampleRate、speed、AbortSignal 打断）。
   */
  async speak(text, opts = {}) {
    const prepared = prepareTtsText(text, opts.filterOpts || null);
    const voice = String(opts.voice || this.defaultVoice || 'deepseek').trim();
    const format = String(opts.format || 'wav').trim().toLowerCase();
    const reqObj = { text: prepared, voice, format };
    if (opts.sampleRate) reqObj.sample_rate = Number(opts.sampleRate);
    if (opts.speed && Number(opts.speed) !== 1) reqObj.speed = Number(opts.speed);
    if (opts.sanitize === false) reqObj.sanitize = false;

    const res = await this.fetchImpl(`${this.baseUrl}/v1/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this._key()}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(reqObj),
      signal: combineSignals(this.timeoutMs, opts.signal),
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
    const contentType = res.headers?.get?.('content-type') || (format === 'mp3' ? 'audio/mpeg' : 'audio/wav');
    const remainingSeconds = res.headers?.get?.('x-plan-remaining-seconds') || null;
    const cacheStatus = res.headers?.get?.('x-tts-cache') || null;
    return {
      audio,
      contentType,
      displayText: stripSpeechTags(prepared),
      spokenText: prepared,
      voice,
      format,
      savedPath,
      remainingSeconds,
      cacheStatus,
    };
  }

  /**
   * 合成 44.1kHz 真双耳立体声 AI 娘 ASMR（POST /v1/asmr）。
   */
  async asmr(opts = {}) {
    const triggers = Array.isArray(opts.triggers)
      ? opts.triggers
      : String(opts.triggers || 'earlick').split(/[,\s，、/]+/).filter(Boolean);
    const format = String(opts.format || 'wav').trim().toLowerCase();
    const payload = {
      voice: String(opts.voice || this.defaultVoice || 'claude').trim(),
      triggers,
      duration: Math.max(15, Math.min(300, Number(opts.duration || 30))),
      ear: String(opts.ear || 'sweep').trim(),
      viewer: String(opts.viewer ?? '主人'),
      text: String(opts.text ?? ''),
      format,
    };
    const res = await this.fetchImpl(`${this.baseUrl}/v1/asmr`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this._key()}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
      signal: combineSignals(Number(opts.timeoutMs || 210000), opts.signal),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DaFeiYu ASMR HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    let savedPath;
    if (opts.outPath) {
      savedPath = path.resolve(opts.outPath);
      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      fs.writeFileSync(savedPath, audio);
    }
    return {
      audio,
      format,
      voice: payload.voice,
      triggers: payload.triggers,
      duration: payload.duration,
      savedPath,
      billedSeconds: res.headers?.get?.('x-billed-seconds') || null,
      remainingSeconds: res.headers?.get?.('x-plan-remaining-seconds') || null,
    };
  }

  /** 免费浏览云端 Seed-VC 翻唱成品曲库（GET /v1/songs）。 */
  async listSongs() {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/songs`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`songs HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 免费模糊搜索点歌候选列表（本地成品库 + B站在线候选，GET /v1/songs/search）。 */
  async searchSongs(query, limit = 8) {
    const q = encodeURIComponent(String(query || '').trim());
    const res = await this.fetchImpl(`${this.baseUrl}/v1/songs/search?q=${q}&limit=${Number(limit) || 8}`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`songs search HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 长文本（最高 10,000 字）或多角色有声剧异步合成任务（POST /v1/speech/jobs）。 */
  async createSpeechJob(opts = {}) {
    const payload = {
      format: String(opts.format || 'mp3').trim().toLowerCase(),
      gap_ms: Number(opts.gapMs ?? opts.gap_ms ?? 200),
    };
    if (Array.isArray(opts.segments) && opts.segments.length) payload.segments = opts.segments;
    else {
      payload.text = String(opts.text || '');
      payload.voice = String(opts.voice || this.defaultVoice || 'deepseek');
    }
    const res = await this.fetchImpl(`${this.baseUrl}/v1/speech/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this._key()}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: combineSignals(Number(opts.timeoutMs || 30000), opts.signal),
    });
    if (!res.ok) throw new Error(`speech job HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 查询长文本异步合成任务状态（GET /v1/speech/jobs/<jobId>）。 */
  async getSpeechJob(jobId) {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/speech/jobs/${encodeURIComponent(jobId)}`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`speech job status HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 下载已完成的长文本异步合成音频（GET /v1/speech/jobs/<jobId>/audio）。 */
  async downloadSpeechJobAudio(jobId, outPath) {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/speech/jobs/${encodeURIComponent(jobId)}/audio`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`speech job audio HTTP ${res.status}: ${await res.text()}`);
    const audio = Buffer.from(await res.arrayBuffer());
    let savedPath;
    if (outPath) {
      savedPath = path.resolve(outPath);
      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      fs.writeFileSync(savedPath, audio);
    }
    return { audio, savedPath, bytes: audio.length };
  }

  /** 文生音色：用自然语言描述生成 10–14s 参考样本与 MP3 试听（POST /v1/voice-design）。 */
  async designVoice(opts = {}) {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/voice-design`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this._key()}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        description: String(opts.description || ''),
        ...(opts.sampleText ? { sampleText: String(opts.sampleText) } : {}),
        ...(opts.pitch !== undefined ? { pitch: Number(opts.pitch) } : {}),
        ...(opts.speed !== undefined ? { speed: Number(opts.speed) } : {}),
      }),
      signal: combineSignals(Number(opts.timeoutMs || 60000), opts.signal),
    });
    if (!res.ok) throw new Error(`voice design HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 查询单曲翻唱任务状态（GET /v1/songs/<bvid>?voice=...）。 */
  async getSongStatus(bvid, voice) {
    const v = encodeURIComponent(String(voice || this.defaultVoice || 'deepseek'));
    const res = await this.fetchImpl(`${this.baseUrl}/v1/songs/${encodeURIComponent(bvid)}?voice=${v}`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`song status HTTP ${res.status}: ${await res.text()}`);
    return res.json();
  }

  /** 下载已解锁成品 320kbps mix.mp3。 */
  async downloadSongMix(bvid, voice, outPath) {
    const v = encodeURIComponent(String(voice || this.defaultVoice || 'deepseek'));
    const res = await this.fetchImpl(`${this.baseUrl}/v1/songs/${encodeURIComponent(bvid)}/mix.mp3?voice=${v}`, {
      headers: { Authorization: `Bearer ${this._key()}` },
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`song download HTTP ${res.status}: ${await res.text()}`);
    const audio = Buffer.from(await res.arrayBuffer());
    let savedPath;
    if (outPath) {
      savedPath = path.resolve(outPath);
      fs.mkdirSync(path.dirname(savedPath), { recursive: true });
      fs.writeFileSync(savedPath, audio);
    }
    return { audio, savedPath, bytes: audio.length };
  }

  /**
   * 点歌 / Seed-VC 学唱一首歌（POST /v1/songs/request），可选自动轮询并下载 mix.mp3。
   */
  async requestSong(opts = {}) {
    const voice = String(opts.voice || this.defaultVoice || 'deepseek').trim();
    const payload = { voice };
    if (opts.bvid) payload.bvid = String(opts.bvid).trim();
    else if (opts.query) payload.query = String(opts.query).trim();
    else throw new Error('点歌需要提供 query（歌名）或 bvid');

    const res = await this.fetchImpl(`${this.baseUrl}/v1/songs/request`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this._key()}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
      signal: combineSignals(Number(opts.timeoutMs || 60000), opts.signal),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`DaFeiYu Song Request HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const info = await res.json();
    if (!opts.poll && !opts.outPath) return info;

    let status = info.status;
    const bvid = info.bvid;
    const maxWaitMs = Number(opts.maxPollMs || 240000);
    const start = Date.now();
    while (status !== 'done' && status !== 'error') {
      if (opts.signal?.aborted) throw new Error('点歌轮询已取消');
      if (Date.now() - start > maxWaitMs) throw new Error('翻唱合成等待超时，请稍后继续轮询');
      await new Promise((r) => setTimeout(r, 3000));
      const st = await this.getSongStatus(bvid, voice);
      status = st.status;
    }
    if (status === 'error') {
      throw new Error('翻唱任务失败（服务端已自动全额退还本次扣除秒数）');
    }
    const dl = await this.downloadSongMix(bvid, voice, opts.outPath);
    return { ...info, status: 'done', ...dl };
  }
}

const OPENAI_VOICE_MAP = Object.freeze({
  alloy: 'deepseek',
  echo: 'deepseek',
  nova: 'gemini',
  shimmer: 'claude',
  fable: 'claude',
  onyx: 'gpt',
  coral: 'gemini',
  sage: 'gpt',
  ash: 'fish-ad-xuejie',
});

/**
 * 启动本地 OpenAI 兼容 /v1/models + /v1/voices + /v1/audio/speech 代理服务。
 */
export function createOpenAiCompatProxy(client, opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = Number(opts.port ?? 18094);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '').split('?')[0];
      if (req.method === 'GET' && urlPath === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, service: 'dsh-dafeiyu-tts-proxy', voices: Object.keys(OFFICIAL_VOICES) }));
        return;
      }
      if (req.method === 'GET' && urlPath === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          object: 'list',
          data: [
            { id: 'drama-3', object: 'model', created: 1764547200, owned_by: 'dafeiyu-tts' },
            { id: 'tts-1', object: 'model', created: 1764547200, owned_by: 'dafeiyu-tts' },
            { id: 'tts-1-hd', object: 'model', created: 1764547200, owned_by: 'dafeiyu-tts' },
          ],
        }));
        return;
      }
      if (req.method === 'GET' && (urlPath === '/v1/voices' || urlPath === '/v1/audio/voices')) {
        const voices = await client.listVoices();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(voices));
        return;
      }
      if (req.method === 'POST' && (urlPath === '/v1/audio/speech' || urlPath === '/audio/speech')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const input = body.input ?? body.text ?? '';
        const reqVoice = String(body.voice || client.defaultVoice || 'deepseek').trim();
        const mappedVoice = OPENAI_VOICE_MAP[reqVoice.toLowerCase()] || reqVoice;
        const fmt = String(body.response_format || body.format || 'wav').trim().toLowerCase();
        const result = await client.speak(input, {
          voice: mappedVoice,
          format: fmt,
          sampleRate: body.sample_rate,
          speed: body.speed,
        });
        res.writeHead(200, {
          'Content-Type': result.contentType,
          'Content-Length': String(result.audio.length),
          'X-DaFeiYu-Voice': result.voice,
        });
        res.end(result.audio);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not_found', hint: 'GET /v1/models, GET /v1/voices, POST /v1/audio/speech' }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(err?.message || err) }));
    }
  });
  return { server, host, port };
}
