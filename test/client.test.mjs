import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createOpenAiCompatProxy,
  DaFeiYuTtsClient,
  filterReplyForSpeech,
  isValidWav,
  prepareTtsText,
  stripSpeechTags,
} from '../lib/client.js';
import { maskApiKey, SettingsStore } from '../lib/settings-store.js';
import { createStandaloneUiServer } from '../lib/web-ui.js';
import { apply } from '../lib/index.js';

function fakeWavBuffer() {
  const buf = Buffer.alloc(64);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(56, 4);
  buf.write('WAVE', 8, 'ascii');
  return buf;
}

test('stripSpeechTags, filterReplyForSpeech, and prepareTtsText clean LLM artifacts while keeping Drama 3 tags', () => {
  assert.equal(stripSpeechTags('[轻笑] 行，[亲亲] 这事我记住了！'), '行， 这事我记住了！');
  assert.equal(prepareTtsText('[咯咯笑] [飞吻] 谢谢老板[停顿]来啦'), '[giggles] [亲亲] 谢谢老板……来啦');
  assert.throws(() => prepareTtsText('[轻笑] [叹气]'), /不能为空/);

  const raw = '[轻笑] 帮你改好啦！看 [官网](https://tts.licoai.tech) `code` ```js\nconsole.log(1)\n``` <br> C:\\Users\\demo\\a.txt (´▽`) 1 < 2。第二句在这里。';
  const filtered = filterReplyForSpeech(raw, { maxChars: 45 });
  assert.ok(filtered.includes('[轻笑]'));
  assert.ok(filtered.includes('官网'));
  assert.ok(!filtered.includes('console.log'));
  assert.ok(!filtered.includes('https://'));
  assert.ok(!filtered.includes('<br>'));
  assert.ok(!filtered.includes('C:\\Users'));
});

test('auth errors point to registration or renewal without echoing the server body', async () => {
  delete process.env.DAFEIYU_TTS_API_KEY;
  await assert.rejects(new DaFeiYuTtsClient({ fetch: async () => { throw new Error('no request'); } }).listVoices(),
    /DAFEIYU_TTS_API_KEY.*src=plugin&entry=plugin#register/);
  for (const [status, anchor] of [[401, '#register'], [402, '#console'], [403, '#console']]) {
    const client = new DaFeiYuTtsClient({
      apiKey: 'offline-placeholder',
      fetch: async () => new Response('{"referral":{"inviteUrl":"do-not-forward"}}', { status }),
    });
    await assert.rejects(client.listVoices(), err => {
      assert.equal(err.status, status);
      assert.ok(err.message.includes(`src=plugin&entry=plugin${anchor}`), err.message);
      assert.ok(!err.message.includes('do-not-forward'));
      return true;
    });
  }
});

test('DaFeiYuTtsClient supports speak (mp3/speed), asmr, listSongs, requestSong', async () => {
  const wav = fakeWavBuffer();
  const seen = [];
  const fakeFetch = async (url, init = {}) => {
    seen.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/v1/songs')) {
      return { ok: true, status: 200, json: async () => ({ songs: [{ bvid: 'BV11W8n6GEje', title: '雨过后的风景' }] }) };
    }
    if (url.endsWith('/v1/songs/request')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, bvid: 'BV11W8n6GEje', status: 'done' }) };
    }
    if (url.includes('/mix.mp3')) {
      const mp3 = Buffer.from('ID3FAKE_MP3_STREAM');
      return { ok: true, status: 200, arrayBuffer: async () => mp3.buffer.slice(mp3.byteOffset, mp3.byteOffset + mp3.byteLength) };
    }
    if (url.endsWith('/v1/asmr')) {
      return {
        ok: true, status: 200,
        headers: new Headers({ 'x-billed-seconds': '30', 'x-plan-remaining-seconds': '25000' }),
        arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
      };
    }
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'audio/mpeg', 'x-tts-cache': 'MISS' }),
      arrayBuffer: async () => Buffer.from('ID3MP3').buffer,
    };
  };

  const client = new DaFeiYuTtsClient({ apiKey: 'dfy_sk_' + 'a'.repeat(43), fetch: fakeFetch });
  const sp = await client.speak('[轻笑] 测试成功！', { voice: 'claude', format: 'mp3', speed: 1.15, sampleRate: 24000 });
  assert.equal(sp.format, 'mp3');
  assert.equal(seen[0].body.speed, 1.15);
  assert.equal(seen[0].body.sample_rate, 24000);

  const asmrRes = await client.asmr({ triggers: ['舔耳', '吹耳'], voice: 'claude', duration: 30 });
  assert.equal(asmrRes.billedSeconds, '30');
  assert.deepEqual(seen[1].body.triggers, ['舔耳', '吹耳']);

  const songs = await client.listSongs();
  assert.equal(songs.songs.length, 1);

  const sing = await client.requestSong({ query: '雨过后的风景', voice: 'deepseek', poll: true });
  assert.equal(sing.status, 'done');
  assert.ok(sing.bytes > 0);
});

test('SettingsStore persists to disk, masks API key, and resolves per-session voices', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-store-'));
  const cfgPath = path.join(tmpDir, 'settings.json');
  try {
    const s1 = new SettingsStore(cfgPath);
    const key = 'dfy_sk_' + 'x'.repeat(43);
    const pub = s1.update({
      apiKey: key,
      defaultVoice: 'claude',
      autoRead: true,
      bluetoothPreRollMs: 140,
      sessionVoices: { 'sess-cat': { voice: 'gemini', speed: 1.1, autoRead: false } },
    });
    assert.equal(pub.keyConfigured, true);
    assert.equal(pub.keyMasked, maskApiKey(key));
    assert.equal('apiKey' in pub, false);

    // Reload from disk simulating DSH restart
    const s2 = new SettingsStore(cfgPath);
    assert.equal(s2.effectiveApiKey(), key);
    assert.equal(s2.voiceForSession('default').voice, 'claude');
    assert.equal(s2.voiceForSession('default').autoRead, true);
    assert.equal(s2.voiceForSession('sess-cat').voice, 'gemini');
    assert.equal(s2.voiceForSession('sess-cat').autoRead, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OpenAI compat proxy serves /v1/models and /v1/audio/speech', async () => {
  const wav = fakeWavBuffer();
  let captured = null;
  const fakeFetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return {
      ok: true, status: 200,
      headers: new Headers({ 'content-type': 'audio/wav' }),
      arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
    };
  };
  const client = new DaFeiYuTtsClient({ apiKey: 'dfy_sk_' + 'b'.repeat(43), fetch: fakeFetch });
  const { server } = createOpenAiCompatProxy(client, { port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const mr = await fetch(`http://127.0.0.1:${port}/v1/models`);
    assert.equal(mr.status, 200);
    const mjson = await mr.json();
    assert.ok(mjson.data.some((m) => m.id === 'drama-3'));

    const resp = await fetch(`http://127.0.0.1:${port}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', voice: 'shimmer', input: '[轻笑] 晚安呀！', speed: 1.1 }),
    });
    assert.equal(resp.status, 200);
    assert.equal(captured.voice, 'claude');
    assert.equal(captured.speed, 1.1);
    const out = Buffer.from(await resp.arrayBuffer());
    assert.equal(isValidWav(out), true);
  } finally {
    server.close();
  }
});

test('Web UI server serves settings HTML, client overlay JS, config persistence, and proxied speak', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-ui-'));
  const store = new SettingsStore(path.join(tmpDir, 'settings.json'));
  const fakeFetch = async () => ({
    ok: true, status: 200,
    headers: new Headers({ 'content-type': 'audio/mpeg' }),
    arrayBuffer: async () => Buffer.from('ID3UI_TEST').buffer,
  });
  const getClient = () => new DaFeiYuTtsClient({ apiKey: store.effectiveApiKey(), fetch: fakeFetch });
  const { server } = createStandaloneUiServer({ store, getClient, port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const htmlRes = await fetch(`http://127.0.0.1:${port}/dafeiyu-tts/settings`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('大肥鱼云端 TTS'));

    const jsRes = await fetch(`http://127.0.0.1:${port}/dafeiyu-tts/client.js`);
    assert.equal(jsRes.status, 200);
    assert.ok((await jsRes.text()).includes('dafeiyu_tts_audio_cache_v1'));

    const saveRes = await fetch(`http://127.0.0.1:${port}/dafeiyu-tts/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'dfy_sk_' + 'z'.repeat(43), defaultVoice: 'gemini' }),
    });
    const saved = await saveRes.json();
    assert.equal(saved.keyConfigured, true);
    assert.equal(saved.defaultVoice, 'gemini');

    const spRes = await fetch(`http://127.0.0.1:${port}/dafeiyu-tts/api/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[轻笑] 界面试听测试' }),
    });
    assert.equal(spRes.status, 200);
    assert.equal(spRes.headers.get('content-type'), 'audio/mpeg');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DSH plugin apply() registers all 6 tools, speechSynthesis service, web routes, and turn/end hook', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-apply-'));
  try {
    const registeredTools = [];
    const routes = [];
    const events = [];
    const provided = {};
    const ctx = {
      tools: { register: (def) => registeredTools.push(def.name) },
      webServer: { registerRoute: (p, fn) => routes.push({ p, fn }) },
      provide: (k, v) => { provided[k] = v; },
      on: (ev) => events.push(ev),
    };
    apply(ctx, { apiKey: 'dfy_sk_' + 'c'.repeat(43), settingsPath: path.join(tmpDir, 'settings.json') });
    assert.deepEqual(registeredTools, [
      'dafeiyu_tts_speak',
      'dafeiyu_tts_asmr',
      'dafeiyu_tts_song_list',
      'dafeiyu_tts_song_request',
      'dafeiyu_tts_voices',
      'dafeiyu_tts_usage',
    ]);
    assert.ok(provided.dafeiyuTts);
    assert.ok(provided.speechSynthesis);
    assert.equal(routes[0].p, '/dafeiyu-tts');
    assert.deepEqual(events, ['turn/start', 'turn/end']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
