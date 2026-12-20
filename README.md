# 大肥鱼 TTS · DeepSeek Harness 中文语音插件

给桌宠、听书应用和机器人合成中文语音，不需要本地模型。包含 DSH 插件、Node.js 客户端、命令行和 [Agent Skill](skills/dafeiyu-tts/SKILL.md)。

[免登录听样音](https://tts.licoai.tech/audio/site_chuckle.mp3) · [配置教程](https://tts.licoai.tech/dsh-voice/?src=github) · [注册与套餐](https://tts.licoai.tech/?src=github#pricing) · [npm](https://www.npmjs.com/package/dsh-dafeiyu-tts) · [OpenAPI](https://tts.licoai.tech/openapi.json)

**代码 MIT 开源，语音服务付费。** 样音为预录，不扣时长。自定义合成会将文本、音色和语音参数发送到云端，使用账号的每周额度；自动朗读默认关闭。只使用本人或获授权的声音。

## 我该用哪一种？

- **已有音色工坊**：不必再装本插件。在同一 DSH 实例启用 `dsh-xiaomi-tts` 与 `dsh-speech-provider-adapter`。从[适配器 0.1.6](https://github.com/ppy-web/dsh-speech-provider-adapter/releases/tag/v0.1.6) 起，选「新增 → 大肥鱼 TTS」，填写本人密钥，验证连接、拉取音色，保存并接管。自动朗读只开一处。
- **已有 OpenAI 兼容客户端**：只配置语音，不修改聊天模型。Base URL 为 `https://tts.licoai.tech/tts-api/v1`，模型 `drama-3-tts`，音色 `deepseek`。如需完整地址，用 `https://tts.licoai.tech/tts-api/v1/audio/speech`。不要重复拼接 `/v1`。
- **需要 AI 帮忙配置**：将下面一句发给助手，无需在聊天中传密钥。

> 请阅读 https://tts.licoai.tech/skill.md ，选择适合我当前客户端的一种接入方式。保留原有配置，默认使用 deepseek。先检查连接，不要向我索取或展示密钥，合成前请先确认。

## 独立插件与 CLI

### 先免费试听

Node.js 18.18+，建议使用当前 LTS。宿主另有 Node 版本要求时以宿主为准。无需密钥即可运行：

```sh
npx dsh-dafeiyu-tts@latest sample --out sample.mp3
npx dsh-dafeiyu-tts@latest doctor
```

`sample` 只下载固定的官方预录，拒绝覆盖已有文件。`doctor` 只查服务状态，不合成。在 Node 项目中用 `npm install dsh-dafeiyu-tts` 安装即可使用下方 SDK 和 CLI。也可通过[国内预构建包](https://tts.licoai.tech/downloads/dsh-dafeiyu-tts-0.2.2.tgz)或 [GitHub Release](https://github.com/CleverWing/dsh-dafeiyu-tts/releases/tag/v0.2.2) 下载。直接使用仓库源码时把 `npx --no-install dsh-dafeiyu-tts` 换成 `node lib/cli.js`。

### 启用 DSH 工具

安装 CLI 不会自动修改 DSH。**桌面端**在应用内「插件管理 → 添加插件」输入 `dsh-dafeiyu-tts`，安装、启用并重载。**Web 端**在对应终端执行：

```sh
dsh plugin --profile web add dsh-dafeiyu-tts@latest
```

桌面端和 Web 配置不一定共用。旧版从 GitHub 安装的用户，请先停用旧副本，避免重复注册；设置文件位置不变。独立插件不接管工坊的供应商注册表。

启用后先检查 `dafeiyu_tts_voices`、`dafeiyu_tts_usage`，确认连接和余额。`dafeiyu_tts_speak` 生成指定文本，`dafeiyu_tts_asmr` 合成双耳音频，`dafeiyu_tts_song_list` 浏览曲库，`dafeiyu_tts_song_request` 点歌。工具是否可见还取决于宿主配置和当前会话授权。

### 配置自己的语音

到[控制台](https://tts.licoai.tech/?src=github&entry=plugin#console)购买或兑换。推荐使用 `DAFEIYU_TTS_API_KEY` 环境变量。也可从本机访问宿主的 `/dafeiyu-tts/settings`，或运行下面的 `ui`。保存到设置页的密钥在本机 `DSH_HOME`（默认 `~/.dsh`）下的 `dafeiyu-tts/settings.json`，请保护好这个文件。不要通过聊天、URL、截图或仓库分享密钥。

```sh
npx --no-install dsh-dafeiyu-tts ui --port 18095
```

在本机打开 `http://127.0.0.1:18095/dafeiyu-tts/settings`。保存后拉取音色，再试一句；终端用 `Ctrl+C` 停止。Web 消息按钮依赖宿主的网页注入能力。合成和下载可复用本地缓存，安静模式暂停自动朗读，`Esc` 停止播放。中断已发出的合成请求不保证退还额度。

以下第一行只校验音色，其余示例需要付费额度，按需单独执行：

```sh
npx --no-install dsh-dafeiyu-tts doctor --verify
npx --no-install dsh-dafeiyu-tts speak "[轻笑] 你好，听见了吗？" --voice deepseek --format mp3 --out hello.mp3
npx --no-install dsh-dafeiyu-tts asmr --triggers brush --voice claude --duration 30 --out asmr.wav
npx --no-install dsh-dafeiyu-tts sing "雨过后的风景" --voice deepseek --out song.mp3
```

## Node.js 与其他客户端

```js
import { DaFeiYuTtsClient } from 'dsh-dafeiyu-tts/client';

const tts = new DaFeiYuTtsClient(); // 从环境读取密钥
const { voices } = await tts.listVoices();
console.log(voices.length);
// 确认需要消耗额度后，再合成一句：
// await tts.speak('你好，听见了吗？', { voice: 'deepseek', format: 'wav', outPath: 'hello.wav' });
```

推荐 ID：`deepseek` 大肥鱼、`claude` 小克、`gemini2` 吉奇猫 2、`gpt2` 龙娘 2。旧版 `gemini` / `gpt` 兼容；个人声音以账户音色目录为准。语气标签要配正文，显示字幕时剥离标签。

- [AstrBot](https://tts.licoai.tech/astrbot-tts/?src=github)：OpenAI TTS(API) 请求 WAV。不要把聊天提供商地址改为 Speech 接口。
- [Readest、Legado 与 SillyTavern](https://tts.licoai.tech/reading-tts/?src=github)：Readest 可通过 `/audio/voices` 发现音色；长文本建议先单并发，或用 `createSpeechJob`、`getSpeechJob`、`downloadSpeechJobAudio`。
- [Coopanion、DSH Go 与 QQ 机器人](https://tts.licoai.tech/ecosystem/?src=github)：先检查客户端是否支持自定义 HTTP 请求。可选本地桥接命令 `dsh-dafeiyu-tts proxy --port 18094` 仅用于可信本机，不对外暴露。
- [OpenAI 兼容接入](https://tts.licoai.tech/openai-tts/?src=github) 与 [原生 API](https://tts.licoai.tech/guide/?src=github)：字段分别是 `input` + `response_format` 和 `text` + `format`。

开发验证：`npm test` 和 `npm run test:pack`。均可离线运行，不需要真实密钥或扣费合成。

## English

DaFeiYu is a hosted Chinese speech service. The DSH plugin, Node client and CLI are open source; custom synthesis sends text to the service and requires a paid key. Try the [prerecorded sample](https://tts.licoai.tech/audio/site_chuckle.mp3) first. For OpenAI-compatible **speech** clients, use `https://tts.licoai.tech/tts-api/v1`, model `drama-3-tts`, voice `deepseek`. See the [agent instructions](https://tts.licoai.tech/skill.md) and [machine-readable contract](https://tts.licoai.tech/openapi.json).
