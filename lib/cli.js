#!/usr/bin/env node
/**
 * dsh-dafeiyu-tts v0.2.0 CLI：
 * - dsh-dafeiyu-tts speak "[轻笑] 行，我记住了！" --voice deepseek --format mp3 --speed 1.0 --out out.mp3
 * - dsh-dafeiyu-tts asmr --triggers 舔耳,吹耳 --voice claude --duration 30 --out asmr.wav
 * - dsh-dafeiyu-tts songs
 * - dsh-dafeiyu-tts sing "雨过后的风景" --voice deepseek --out song.mp3
 * - dsh-dafeiyu-tts voices
 * - dsh-dafeiyu-tts usage
 * - dsh-dafeiyu-tts ui --port 18095      (启动图形化设置与试听面板)
 * - dsh-dafeiyu-tts proxy --port 18094   (启动本地 OpenAI /v1/models + /v1/audio/speech 兼容桥接)
 */
import { createOpenAiCompatProxy, DaFeiYuTtsClient } from './client.js';
import { SettingsStore } from './settings-store.js';
import { createStandaloneUiServer } from './web-ui.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';

function argVal(flag, fallback = '') {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const store = new SettingsStore();
const getClient = () => new DaFeiYuTtsClient({
  baseUrl: store.get().baseUrl,
  apiKey: store.effectiveApiKey(),
  defaultVoice: argVal('--voice', store.get().defaultVoice || 'deepseek'),
});

if (cmd === 'speak') {
  const text = args[1];
  const format = argVal('--format', 'wav');
  const out = argVal('--out', `dafeiyu.${format === 'mp3' ? 'mp3' : format === 'opus' ? 'ogg' : 'wav'}`);
  const voice = argVal('--voice', store.get().defaultVoice || 'deepseek');
  const speed = Number(argVal('--speed', '1.0'));
  const res = await getClient().speak(text, { voice, format, speed, outPath: out });
  console.log(JSON.stringify({ ok: true, voice: res.voice, format: res.format, savedPath: res.savedPath, bytes: res.audio.length, displayText: res.displayText }));
} else if (cmd === 'asmr') {
  const triggers = argVal('--triggers', 'earlick,blow').split(/[,\s，、]+/).filter(Boolean);
  const voice = argVal('--voice', 'claude');
  const duration = Number(argVal('--duration', '30'));
  const format = argVal('--format', 'wav');
  const out = argVal('--out', `asmr.${format}`);
  const res = await getClient().asmr({ triggers, voice, duration, format, outPath: out });
  console.log(JSON.stringify({ ok: true, voice: res.voice, triggers: res.triggers, duration: res.duration, savedPath: res.savedPath, bytes: res.audio.length }));
} else if (cmd === 'songs') {
  console.log(JSON.stringify(await getClient().listSongs(), null, 2));
} else if (cmd === 'sing') {
  const query = args[1];
  const voice = argVal('--voice', 'deepseek');
  const out = argVal('--out', 'song.mp3');
  const res = await getClient().requestSong({ query, voice, poll: true, outPath: out });
  console.log(JSON.stringify({ ok: true, bvid: res.bvid, voice, savedPath: res.savedPath, bytes: res.bytes }));
} else if (cmd === 'voices') {
  console.log(JSON.stringify(await getClient().listVoices(), null, 2));
} else if (cmd === 'usage') {
  console.log(JSON.stringify(await getClient().getUsage(), null, 2));
} else if (cmd === 'ui') {
  const port = Number(argVal('--port', '18095'));
  const { server, host } = createStandaloneUiServer({ store, getClient, port });
  server.listen(port, host, () => {
    console.log(`[dsh-dafeiyu-tts] Settings & Audition UI running at http://${host}:${port}/dafeiyu-tts/settings`);
  });
} else if (cmd === 'proxy') {
  const port = Number(argVal('--port', '18094'));
  const { server, host } = createOpenAiCompatProxy(getClient(), { port });
  server.listen(port, host, () => {
    console.log(`[dsh-dafeiyu-tts] OpenAI-compatible TTS proxy listening on http://${host}:${port}/v1/audio/speech`);
    console.log(`[dsh-dafeiyu-tts] Models: GET http://${host}:${port}/v1/models (0 local VRAM)`);
  });
} else {
  console.log([
    '大肥鱼云端 TTS CLI v0.2.0（https://tts.licoai.tech/）',
    '用法（环境变量 DAFEIYU_TTS_API_KEY 或通过 ui 面板保存密钥）：',
    '  dsh-dafeiyu-tts speak "[轻笑] 你好呀！" --voice deepseek --format mp3 --out out.mp3',
    '  dsh-dafeiyu-tts asmr --triggers 舔耳,吹耳 --voice claude --duration 30 --out asmr.wav',
    '  dsh-dafeiyu-tts songs',
    '  dsh-dafeiyu-tts sing "雨过后的风景" --voice deepseek --out song.mp3',
    '  dsh-dafeiyu-tts voices | usage',
    '  dsh-dafeiyu-tts ui --port 18095      # 启动图形化设置与试听面板',
    '  dsh-dafeiyu-tts proxy --port 18094   # 本地 OpenAI 兼容桥接',
  ].join('\n'));
}
