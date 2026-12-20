#!/usr/bin/env node
/**
 * dsh-dafeiyu-tts CLI：
 * - dsh-dafeiyu-tts speak "[轻笑] 行，我记住了！" --voice deepseek --format mp3 --speed 1.0 --out out.mp3
 * - dsh-dafeiyu-tts asmr --triggers 舔耳,吹耳 --voice claude --duration 30 --out asmr.wav
 * - dsh-dafeiyu-tts songs
 * - dsh-dafeiyu-tts sing "雨过后的风景" --voice deepseek --out song.mp3
 * - dsh-dafeiyu-tts voices
 * - dsh-dafeiyu-tts usage
 * - dsh-dafeiyu-tts ui --port 18095      (启动图形化设置与试听面板)
 * - dsh-dafeiyu-tts proxy --port 18094   (启动本地 OpenAI /v1/models + /v1/audio/speech 兼容桥接)
 */
import { createRequire } from 'node:module';
import { createOpenAiCompatProxy, DaFeiYuTtsClient, downloadSample } from './client.js';
import { SettingsStore } from './settings-store.js';
import { createStandaloneUiServer } from './web-ui.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const pkg = createRequire(import.meta.url)('../package.json');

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

if (cmd === 'doctor') {
  const client = getClient();
  const health = await client.health();
  const check = { version: pkg.version, serviceReady: health.ok === true, keyConfigured: !!store.effectiveApiKey() };
  if (check.serviceReady && args.includes('--verify')) {
    const data = await client.listVoices();
    if (!Array.isArray(data.voices)) throw new Error('未返回音色列表，请核对地址');
    check.availableVoices = data.voices.length;
    check.selectedVoiceAvailable = data.voices.some(v => (v.id || v) === client.defaultVoice);
  }
  console.log(JSON.stringify(check));
  if (!check.serviceReady || check.selectedVoiceAvailable === false) process.exitCode = 1;
} else if (cmd === 'sample') {
  console.log(JSON.stringify(await downloadSample(argVal('--out', 'dafeiyu-sample.mp3'))));
} else if (cmd === 'speak') {
  const text = args[1];
  const format = argVal('--format', 'wav');
  const out = argVal('--out', `dafeiyu.${format === 'opus' ? 'ogg' : format}`);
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
  const { plan, today, limits } = await getClient().getUsage();
  console.log(JSON.stringify({ plan, today, limits }, null, 2));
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
    `大肥鱼云端 TTS CLI v${pkg.version}（https://tts.licoai.tech/?src=plugin）`,
    '  dsh-dafeiyu-tts sample --out sample.mp3   # 预录样音，无需密钥，不覆盖文件',
    '  dsh-dafeiyu-tts doctor                    # 检查服务；另加 --verify 验证可用音色，不合成',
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
