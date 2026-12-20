/**
 * 持久化插件配置存储（默认写入 ~/.dsh/dafeiyu-tts/settings.json）。
 * - 密钥可来自宿主本地文件或环境变量，公开配置不返回明文密钥
 * - 支持按会话/角色卡绑定独立音色、自动朗读、安静模式与自定义正则过滤
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BASE_URL } from './client.js';

export const DEFAULT_SETTINGS = Object.freeze({
  baseUrl: DEFAULT_BASE_URL,
  apiKey: '',
  defaultVoice: 'deepseek',
  format: 'mp3',
  speed: 1.0,
  autoRead: false,
  quietMode: false,
  maxAutoReadChars: 180,
  skipCodeBlocks: true,
  skipTables: true,
  skipUrls: true,
  skipFilePaths: true,
  customStripPatterns: [],
  bluetoothPreRollMs: 120,
  sessionVoices: {},
});

export function defaultSettingsPath() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'dafeiyu-tts', 'settings.json');
}

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 12) return '****';
  return `${s.slice(0, 10)}…${s.slice(-4)}`;
}

export class SettingsStore {
  constructor(filePath = defaultSettingsPath(), initialOverrides = {}) {
    this.filePath = path.resolve(filePath);
    this.overrides = initialOverrides || {};
    this._state = this.load();
  }

  load() {
    let saved = {};
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) saved = raw;
      }
    } catch {
      saved = {};
    }
    return this._sanitize({ ...DEFAULT_SETTINGS, ...saved, ...this.overrides });
  }

  _sanitize(obj) {
    const allowedFormats = new Set(['mp3', 'wav', 'opus', 'aac', 'pcm']);
    const format = String(obj.format || '').trim().toLowerCase();
    const defaultVoice = String(obj.defaultVoice || '').trim().slice(0, 64) || DEFAULT_SETTINGS.defaultVoice;
    const speed = Number(obj.speed);
    const maxChars = Number(obj.maxAutoReadChars);
    const preRoll = Number(obj.bluetoothPreRollMs);
    const sessionVoices = {};
    if (obj.sessionVoices && typeof obj.sessionVoices === 'object' && !Array.isArray(obj.sessionVoices)) {
      for (const [sid, cfg] of Object.entries(obj.sessionVoices)) {
        if (!sid || typeof cfg !== 'object' || !cfg) continue;
        sessionVoices[String(sid).slice(0, 128)] = {
          voice: String(cfg.voice || '').trim().slice(0, 64) || defaultVoice,
          speed: Number.isFinite(Number(cfg.speed)) ? Math.max(0.5, Math.min(2.0, Number(cfg.speed))) : 1.0,
          autoRead: typeof cfg.autoRead === 'boolean' ? cfg.autoRead : null,
        };
      }
    }
    return {
      baseUrl: String(obj.baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, ''),
      apiKey: String(obj.apiKey || '').trim(),
      defaultVoice,
      format: allowedFormats.has(format) ? format : DEFAULT_SETTINGS.format,
      speed: Number.isFinite(speed) ? Math.max(0.5, Math.min(2.0, speed)) : 1.0,
      autoRead: Boolean(obj.autoRead),
      quietMode: Boolean(obj.quietMode),
      maxAutoReadChars: Number.isFinite(maxChars) ? Math.max(0, Math.min(2000, Math.round(maxChars))) : 180,
      skipCodeBlocks: obj.skipCodeBlocks !== false,
      skipTables: obj.skipTables !== false,
      skipUrls: obj.skipUrls !== false,
      skipFilePaths: obj.skipFilePaths !== false,
      customStripPatterns: Array.isArray(obj.customStripPatterns)
        ? obj.customStripPatterns.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30)
        : [],
      bluetoothPreRollMs: Number.isFinite(preRoll) ? Math.max(0, Math.min(500, Math.round(preRoll))) : 120,
      sessionVoices,
    };
  }

  get() {
    return { ...this._state, sessionVoices: { ...this._state.sessionVoices } };
  }

  effectiveApiKey() {
    return this._state.apiKey || String(process.env.DAFEIYU_TTS_API_KEY || '').trim();
  }

  publicView() {
    const key = this.effectiveApiKey();
    const { apiKey: _hidden, ...rest } = this._state;
    return {
      ...rest,
      keyConfigured: Boolean(key),
      keyMasked: maskApiKey(key),
      keySource: this._state.apiKey ? 'settings' : (process.env.DAFEIYU_TTS_API_KEY ? 'env' : 'none'),
      settingsPath: this.filePath,
    };
  }

  voiceForSession(sessionId) {
    const sid = String(sessionId || '').trim();
    const s = sid ? this._state.sessionVoices[sid] : null;
    return {
      voice: s?.voice || this._state.defaultVoice,
      speed: s?.speed ?? this._state.speed,
      autoRead: !this._state.quietMode && (s?.autoRead ?? this._state.autoRead),
    };
  }

  update(patch) {
    if (!patch || typeof patch !== 'object') return this.publicView();
    const next = { ...this._state };
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'apiKey') {
        if (v === '__CLEAR__') next.apiKey = '';
        else if (typeof v === 'string' && v.trim()) next.apiKey = v.trim();
      } else if (k in DEFAULT_SETTINGS) {
        next[k] = v;
      }
    }
    this._state = this._sanitize(next);
    this.save();
    return this.publicView();
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this._state, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }
}
