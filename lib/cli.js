#!/usr/bin/env node
/**
 * dsh-dafeiyu-tts CLI：
 * - dsh-dafeiyu-tts speak "[轻笑] 行，我记住了！" --voice deepseek --out out.wav
 * - dsh-dafeiyu-tts voices
 * - dsh-dafeiyu-tts usage
 * - dsh-dafeiyu-tts proxy --port 18094   (启动本地 OpenAI /v1/audio/speech 兼容桥接)
 */
import { createOpenAiCompatProxy, DaFeiYuTtsClient } from './client.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'help';

function argVal(flag, fallback = '') {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const client = new DaFeiYuTtsClient({
  defaultVoice: argVal('--voice', 'deepseek'),
});

if (cmd === 'speak') {
  const text = args[1];
  const out = argVal('--out', 'dafeiyu.wav');
  const voice = argVal('--voice', 'deepseek');
  const res = await client.speak(text, { voice, outPath: out });
  console.log(JSON.stringify({ ok: true, voice: res.voice, savedPath: res.savedPath, bytes: res.audio.length, displayText: res.displayText }));
} else if (cmd === 'voices') {
  console.log(JSON.stringify(await client.listVoices(), null, 2));
} else if (cmd === 'usage') {
  console.log(JSON.stringify(await client.getUsage(), null, 2));
} else if (cmd === 'proxy') {
  const port = Number(argVal('--port', '18094'));
  const { server, host } = createOpenAiCompatProxy(client, { port });
  server.listen(port, host, () => {
    console.log(`[dsh-dafeiyu-tts] OpenAI-compatible TTS proxy listening on http://${host}:${port}/v1/audio/speech`);
    console.log(`[dsh-dafeiyu-tts] Upstream: ${client.baseUrl}/v1/speech (0 local VRAM)`);
  });
} else {
  console.log([
    '大肥鱼云端 TTS CLI（https://tts.licoai.tech/）',
    '用法（需先设置环境变量 DAFEIYU_TTS_API_KEY）：',
    '  dsh-dafeiyu-tts speak "[轻笑] 你好呀！" --voice deepseek --out out.wav',
    '  dsh-dafeiyu-tts voices',
    '  dsh-dafeiyu-tts usage',
    '  dsh-dafeiyu-tts proxy --port 18094   # 本地 OpenAI /v1/audio/speech 桥接（适配 SillyTavern/AstrBot/OpenClaw/Coopanion）',
  ].join('\n'));
}
