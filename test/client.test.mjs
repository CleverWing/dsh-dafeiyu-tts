import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createOpenAiCompatProxy,
  DaFeiYuTtsClient,
  isValidWav,
  prepareTtsText,
  stripSpeechTags,
} from '../lib/client.js';
import { apply } from '../lib/index.js';

function fakeWavBuffer() {
  const buf = Buffer.alloc(64);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(56, 4);
  buf.write('WAVE', 8, 'ascii');
  return buf;
}

test('stripSpeechTags and prepareTtsText normalize aliases and reject bare tags', () => {
  assert.equal(stripSpeechTags('[轻笑] 行，[亲亲] 这事我记住了！'), '行， 这事我记住了！');
  assert.equal(prepareTtsText('[咯咯笑] [飞吻] 谢谢老板[停顿]来啦'), '[giggles] [亲亲] 谢谢老板……来啦');
  assert.throws(() => prepareTtsText('[轻笑] [叹气]'), /不能为空/);
});

test('DaFeiYuTtsClient.speak validates WAV and writes output file', async () => {
  const wav = fakeWavBuffer();
  assert.equal(isValidWav(wav), true);
  assert.equal(isValidWav(Buffer.from('not-wav')), false);

  let seenUrl = '';
  let seenBody = null;
  const fakeFetch = async (url, init) => {
    seenUrl = url;
    seenBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
    };
  };

  const client = new DaFeiYuTtsClient({ apiKey: 'dfy_sk_' + 'a'.repeat(43), fetch: fakeFetch });
  const outPath = path.join(os.tmpdir(), `dfy-test-${Date.now()}.wav`);
  const res = await client.speak('[轻笑] 测试成功！', { voice: 'claude', outPath });
  assert.equal(seenUrl, 'https://tts.licoai.tech/tts-api/v1/speech');
  assert.equal(seenBody.voice, 'claude');
  assert.equal(res.displayText, '测试成功！');
  assert.equal(fs.existsSync(outPath), true);
  fs.unlinkSync(outPath);
});

test('OpenAI /v1/audio/speech compat proxy translates request and returns WAV', async () => {
  const wav = fakeWavBuffer();
  let capturedVoice = '';
  const fakeFetch = async (_url, init) => {
    capturedVoice = JSON.parse(init.body).voice;
    return { ok: true, status: 200, arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) };
  };
  const client = new DaFeiYuTtsClient({ apiKey: 'dfy_sk_' + 'b'.repeat(43), fetch: fakeFetch });
  const { server } = createOpenAiCompatProxy(client, { port: 0 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', voice: 'shimmer', input: '[轻笑] 晚安呀！' }),
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('content-type'), 'audio/wav');
    assert.equal(capturedVoice, 'claude'); // shimmer -> claude
    const out = Buffer.from(await resp.arrayBuffer());
    assert.equal(isValidWav(out), true);
  } finally {
    server.close();
  }
});

test('DSH plugin apply() registers 3 tools cleanly', () => {
  const registered = [];
  const ctx = { tools: { register: (def) => registered.push(def.name) } };
  apply(ctx, { apiKey: 'dfy_sk_' + 'c'.repeat(43) });
  assert.deepEqual(registered, ['dafeiyu_tts_speak', 'dafeiyu_tts_voices', 'dafeiyu_tts_usage']);
});
