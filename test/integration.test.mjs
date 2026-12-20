import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, DaFeiYuTtsClient, downloadSample, finalizeWav, prepareTtsText } from '../lib/index.js';

function temp(t) {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'dafeiyu-integration-'));
  t.after(() => fs.rmSync(p, { recursive: true, force: true }));
  return p;
}

test('pasting the public Base URL or full endpoint does not double /v1 or lose the prefix', async () => {
  for (const suffix of ['', '/', '/v1/', '/v1/audio/speech', '/v1/voices']) {
    const client = new DaFeiYuTtsClient({
      baseUrl: `https://test.invalid/custom/tts-api${suffix}`,
      apiKey: 'offline-placeholder',
      fetch: async url => {
        assert.equal(url, 'https://test.invalid/custom/tts-api/v1/voices');
        return Response.json({ voices: [] });
      },
    });
    await client.listVoices();
  }
  assert.throws(() => new DaFeiYuTtsClient({ baseUrl: 'https://test.invalid/?query=unsupported' }), /查询参数/);
  assert.throws(() => prepareTtsText('[applause]'), /正文/);
});

test('WAV file output finalizes placeholder lengths even with a padded metadata chunk', () => {
  const wav = Buffer.alloc(76);
  wav.write('RIFF'); wav.writeUInt32LE(0xffffffff, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.write('LIST', 36); wav.writeUInt32LE(3, 40); wav.write('abc', 44);
  wav.write('data', 48); wav.writeUInt32LE(0xffffffff, 52); wav.fill(17, 56);
  const out = finalizeWav(wav);
  assert.equal(out.readUInt32LE(4), 68);
  assert.equal(out.readUInt32LE(52), 20);
  assert.equal(out.toString('ascii', 44, 47), 'abc');
  assert.deepEqual(out.subarray(56), Buffer.alloc(20, 17));
});

test('keyless sample never sends auth, rejects HTML and refuses to overwrite files', async t => {
  const out = path.join(temp(t), 'demo.mp3');
  const request = async (url, init) => {
    assert.equal(url, 'https://tts.licoai.tech/audio/site_chuckle.mp3');
    assert.equal(init.headers, undefined);
    return new Response('ID3demo', { headers: { 'Content-Type': 'audio/mpeg' } });
  };
  await assert.rejects(downloadSample(out, async () => new Response('<html>')), /样音/);
  assert.equal(fs.existsSync(out), false);
  assert.equal((await downloadSample(out, request)).kind, 'prerecorded');
  await assert.rejects(downloadSample(out, request), { code: 'EEXIST' });
});

test('DSH registers managed prefix, UI script and JSON-safe tools without replacing workshop', async t => {
  const dir = temp(t);
  const events = {}, tools = {}, workshop = {}, routes = [];
  let dispose;
  const ctx = {
    webServer: { register(route) { routes.push(route); return () => routes.pop(); } },
    tools: { register(def) {
      assert.equal(def.output.schema.type, 'object');
      assert.equal(typeof def.output.render, 'function');
      tools[def.name] = def;
    } },
    speechSynthesis: workshop,
    effect(mount) { dispose = mount(); },
    on(name, cb) { events[name] = cb; },
  };
  let calls = 0;
  const service = apply(ctx, {
    outputDir: dir, settingsPath: path.join(dir, 'settings.json'), apiKey: 'offline-placeholder',
    fetch: async url => {
      calls++;
      if (url.endsWith('/usage')) return Response.json({plan:{remaining_s:30}, referral:{inviteUrl:'do-not-forward'}});
      if (url.endsWith('/songs/request')) return Response.json({ bvid: 'BVexample', status: 'done' });
      return new Response('ID3demo', { headers: { 'Content-Type': 'audio/mpeg' } });
    },
  });
  assert.equal(service.version, '0.2.3');
  assert.equal(ctx.speechSynthesis, workshop);
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, '/dafeiyu-tts');
  const table = [];
  events['webserver/index-inject'](table);
  assert.equal(table[0].src, '/dafeiyu-tts/client.js');
  const usage = tools.dafeiyu_tts_usage;
  const data = await usage.execute({});
  assert.deepEqual(data, {plan:{remaining_s:30}});
  assert.deepEqual(usage.output.render({}, data), [{type:'text',text:JSON.stringify(data)}]);
  const song = await tools.dafeiyu_tts_song_request.execute({query:'demo'});
  assert.equal(song.bytes, 7);
  assert.equal('audio' in song, false);
  assert.deepEqual(JSON.parse(JSON.stringify(song)),song);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(usage.execute({}, {signal:ctrl.signal}), { name:'AbortError' });
  assert.equal(calls, 3);
  dispose();
  assert.equal(routes.length, 0);
  assert.throws(() => apply({tools:{register(){throw new Error('contract mismatch');}}}, {
    settingsPath:path.join(dir, 'unused'),
  }), /contract mismatch/);
});

test('automatic playback deduplicates turn IDs per session and never blocks explicit replay', async t => {
  const dir = temp(t), events = {};
  let calls = 0;
  const service = apply({on(name,cb){events[name]=cb;}}, {
    outputDir: dir, settingsPath: path.join(dir, 'settings.json'),
    fetch: async () => {
      calls++;
      return new Response('ID3demo', {headers:{'Content-Type':'audio/mpeg'}});
    },
  });
  service.store.update({apiKey:'offline-placeholder',autoRead:true});
  for (const sessionId of ['one','one','two']) {
    await events['turn/end']({turnId:'same',sessionId,text:'重复测试。'});
  }
  assert.equal(calls, 2);
  await service.speak('重复测试。',{outPath:false});
  assert.equal(calls, 3);
});
