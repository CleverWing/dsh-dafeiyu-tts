import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { SettingsStore, DEFAULT_SETTINGS } from '../lib/settings-store.js';
import { CLIENT_OVERLAY_JS, createWebUiHandler, renderSettingsHtml } from '../lib/web-ui.js';

const html = renderSettingsHtml('/local');
const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
const audioResponse = () => new Response('sample', { headers: { 'Content-Type': 'audio/mpeg' } });
const objectUrls = { createObjectURL: () => 'blob:local', revokeObjectURL() {} };

// 在没有浏览器、外网和实际凭证的环境里运行页面生成的脚本。
async function settingsPage(config = {}, speak = audioResponse) {
  const calls = [];
  const fields = {};
  class Option {
    constructor(text, value) { this.textContent = text; this.value = value; }
  }
  for (const [, id] of html.matchAll(/\bid="(\w+)"/g)) {
    fields[id] = {
      src: '', plays: 0,
      get value() { return this.input ?? ''; },
      set value(next) { this.input = String(next); },
      async play() { this.plays++; this.onplay?.(); },
      pause() {},
      removeAttribute(name) { this[name] = ''; },
      replaceChildren(...options) { this.options = options; },
    };
  }
  for (const [, id, content] of html.matchAll(/<select id="(\w+)">([\s\S]+?)<\/select>/g)) {
    fields[id].options = Array.from(content.matchAll(/<option value="(.*?)">(.*?)<\/option>/g),
      ([, value, text]) => new Option(text, value));
  }
  fields.previewText.value = '测试短句。';
  const fetch = async (path, init = {}) => {
    const patch = init.body && JSON.parse(init.body);
    calls.push({ path, patch, signal: init.signal });
    if (path === '/local/api/config') {
      const { apiKey, ...saved } = { ...DEFAULT_SETTINGS, ...config, ...patch };
      return Response.json({ ...saved, keyConfigured: !!apiKey || !!saved.keyConfigured });
    }
    if (path === '/local/api/voices') return Response.json({ voices: [{ id: 'gpt2' }, { id: 'other' }] });
    if (path === '/local/api/usage') return Response.json({ plan: {} });
    if (path === '/local/api/speak') return speak();
    throw new Error('unexpected route');
  };
  runInNewContext(script, {
    document: { getElementById: id => fields[id] }, window: { addEventListener() {} },
    Option, URL: objectUrls, AbortController, fetch,
  });
  await tick();
  return { fields, calls };
}

test('official sample is click-only, keyless and isolated from synthesis', async () => {
  assert.match(html, /href="https:\/\/tts\.licoai\.tech\/\?src=plugin&amp;entry=plugin#register"/);
  assert.match(html, /href="https:\/\/tts\.licoai\.tech\/dsh-voice\/\?src=plugin"/);
  assert.match(html, /插件和音色工坊.*只开一边/);
  assert.doesNotMatch(html, /v0\.2\.0|20 套|<audio[^>]*\bsrc=/);
  const { fields, calls } = await settingsPage({ keyConfigured: false });
  assert.equal(fields.demoAudio.src, '');
  assert.equal(fields.previewBtn.disabled, true);
  await fields.demoBtn.onclick();
  assert.equal(fields.demoAudio.src, 'https://tts.licoai.tech/audio/site_chuckle.mp3');
  assert.equal(fields.demoAudio.plays, 1);
  await fields.refreshVoicesBtn.onclick();
  await fields.previewBtn.onclick();
  assert.deepEqual(calls.map(c => c.path), ['/local/api/config']);
});

test('a changed connection must be saved before verification or paid synthesis', async () => {
  const { fields, calls } = await settingsPage({ keyConfigured: true });
  fields.apiKey.value = 'offline-placeholder';
  fields.apiKey.oninput();
  await fields.refreshVoicesBtn.onclick();
  await fields.previewBtn.onclick();
  assert.equal(calls.length, 1);
  await fields.saveBtn.onclick();
  assert.equal(fields.apiKey.value, '');
  await fields.refreshVoicesBtn.onclick();
  assert.deepEqual(calls.map(c => c.path), ['/local/api/config', '/local/api/config', '/local/api/voices']);
});

test('voice verification preserves preferred, legacy and custom options without synthesizing', async () => {
  const { fields, calls } = await settingsPage({ keyConfigured: true, defaultVoice: 'custom', bluetoothPreRollMs: 0 });
  await fields.refreshVoicesBtn.onclick();
  const ids = fields.defaultVoice.options.map(o => o.value);
  assert.deepEqual(ids.slice(0, 6), ['deepseek', 'claude', 'gemini2', 'gpt2', 'gemini', 'gpt']);
  assert.equal(ids.filter(id => id === 'gpt2').length, 1);
  assert.ok(ids.includes('custom') && ids.includes('other'));
  assert.equal(fields.defaultVoice.value, 'custom');
  await fields.testBtn.onclick();
  assert.doesNotMatch(fields.statusMsg.textContent, /不限量/);
  await fields.saveBtn.onclick();
  assert.deepEqual(calls.map(c => c.path), ['/local/api/config', '/local/api/voices', '/local/api/usage', '/local/api/config']);
  assert.equal(calls.at(-1).patch.defaultVoice, 'custom');
  assert.equal(calls.at(-1).patch.bluetoothPreRollMs, 0);
  assert.equal('apiKey' in calls.at(-1).patch, false);
});

test('paid preview coalesces repeated clicks, replays locally and ignores stopped requests', async () => {
  let complete;
  const { fields, calls } = await settingsPage({ keyConfigured: true, defaultVoice: 'gemini' },
    () => new Promise(resolve => { complete = () => resolve(audioResponse()); }));
  await fields.refreshVoicesBtn.onclick();
  const first = fields.previewBtn.onclick();
  await fields.previewBtn.onclick();
  complete();
  await first;
  await fields.previewBtn.onclick();
  assert.equal(fields.previewAudio.plays, 2);
  assert.equal(calls.filter(c => c.path.endsWith('/speak')).length, 1);
  assert.equal(calls.at(-1).patch.voice, 'gemini');
  fields.previewText.value = '下一句。';
  const next = fields.previewBtn.onclick();
  fields.stopBtn.onclick();
  assert.equal(calls.at(-1).signal.aborted, true);
  complete();
  await next;
  assert.equal(fields.previewAudio.plays, 2);
});

async function overlay(config, AudioContext) {
  const calls = [], players = [], events = {}, downloads = [];
  const window = { addEventListener: (type, fn) => { events[type] = fn; } };
  const message = {
    dataset: {},
    appendChild(bar) { this.bar = bar; },
    querySelectorAll() { return [this.bar]; },
    get innerText() {
      return '正文。' + (this.bar.style.display === 'none' ? '' : this.bar.children.map(b => b.textContent).join(' '));
    },
  };
  const document = {
    body: {}, querySelectorAll: () => [message],
    createElement: () => ({
      dataset: {}, style: {}, append(...children) { this.children = children; },
      click() { downloads.push(this.download); },
    }),
  };
  runInNewContext(CLIENT_OVERLAY_JS, {
    window, document, location: { pathname: '/', search: '' }, AbortController, TextEncoder,
    MutationObserver: class { observe() {} }, URL: objectUrls, setTimeout: fn => fn(), AudioContext,
    Audio: class { async play() { players.push(this); } pause() {} },
    fetch: async (path, init) => {
      if (path.endsWith('/config')) return Response.json({ keyConfigured: true, ...config });
      calls.push(JSON.parse(init.body));
      return audioResponse();
    },
  });
  await tick();
  return { api: window.dafeiyuTts, calls, players, events, downloads, buttons: message.bar.children };
}

test('manual read/download share one request, exclude UI text and replay even without IndexedDB', async () => {
  const { buttons: [play, save], api, calls, players, downloads } = await overlay({ bluetoothPreRollMs: 0 });
  await Promise.all([play.onclick(), save.onclick(), api.play('正文。')]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, '正文。');
  assert.equal(downloads.length, 1);
  assert.equal(players.length, 1);
  players[0].onended();
  await play.onclick();
  assert.equal(players.length, 2);
  assert.equal(calls.length, 1);
  api.stop();
});

test('manual replay reuses full automatic clips but not potentially truncated clips', async () => {
  const { api, calls } = await overlay({ autoRead: true, maxAutoReadChars: 3, bluetoothPreRollMs: 0 });
  for (const text of ['短句。', '超过三字。']) {
    await api.play(text, { autoRead: true });
    api.stop();
    await api.play(text);
    api.stop();
  }
  assert.deepEqual(calls.map(c => c.autoRead), [true, true, false]);
});

const quiet = {
  autoRead: true, quietMode: true,
  sessionVoices: { default: { autoRead: true, voice: 'gpt', speed: 1.2 } },
};

test('quiet mode beats session opt-in; manual playback still pads both ends and releases audio', async () => {
  let source, padded, closed = 0;
  class AudioContext {
    async decodeAudioData() {
      return { sampleRate: 1000, length: 2, numberOfChannels: 1, getChannelData: () => [0.5, 1] };
    }
    createBuffer(_, size) {
      padded = new Float32Array(size);
      return { getChannelData: () => padded };
    }
    createBufferSource() { return source = { start() {}, stop() {}, connect() {} }; }
    close() { closed++; }
  }
  const { api, calls, events } = await overlay({ ...quiet, bluetoothPreRollMs: 120 }, AudioContext);
  await api.play('自动。', { autoRead: true });
  const cancelled = api.play('停止。');
  events.keydown({ key: 'Escape' });
  await cancelled;
  assert.equal(calls.length, 0);
  await api.play('手动。');
  assert.equal(calls[0].voice, 'gpt');
  assert.equal(calls[0].speed, 1.2);
  assert.equal(padded.length, 242);
  assert.deepEqual([...padded.slice(119, 123)], [0, 0.5, 1, 0]);
  source.onended();
  assert.equal(closed, 1);
});

test('host blocks quiet automatic speech and does not abort manual speech on normal request close', async () => {
  class InMemoryStore extends SettingsStore {
    load() { return this._sanitize({ ...DEFAULT_SETTINGS, ...quiet, ...this.overrides }); }
  }
  const store = new InMemoryStore('unused');
  assert.equal(store.voiceForSession('default').autoRead, false);
  const audible = new InMemoryStore('unused', { quietMode: false, autoRead: false });
  assert.equal(audible.voiceForSession('default').autoRead, true);
  let signal;
  const handler = createWebUiHandler({
    store,
    getClient: () => ({
      async speak(_, opts) {
        signal = opts.signal;
        await tick();
        return { contentType: 'audio/mpeg', voice: opts.voice, audio: Buffer.from('sample') };
      },
    }),
  });
  async function speak(autoRead, disconnect = false) {
    const req = Object.assign(new EventEmitter(), {
      method: 'POST', url: '/dafeiyu-tts/api/speak', socket: { remoteAddress: '127.0.0.1' },
    });
    const res = Object.assign(new EventEmitter(), {
      writeHead(code) { this.status = code; },
      end() { this.writableEnded = true; this.emit('close'); },
    });
    const handled = handler(req, res);
    req.emit('data', Buffer.from(JSON.stringify({ autoRead, text: '正文。', sessionId: 'default' })));
    req.emit('end');
    await Promise.resolve();
    req.emit('close');
    if (disconnect) res.emit('close');
    await handled;
    return res.status;
  }
  assert.equal(await speak(true), 204);
  assert.equal(signal, undefined);
  assert.equal(await speak(false), 200);
  assert.equal(signal.aborted, false);
  assert.equal(await speak(false, true), undefined);
  assert.equal(signal.aborted, true);
});
