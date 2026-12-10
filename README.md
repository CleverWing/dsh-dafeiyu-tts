# `@cleverwing/dsh-dafeiyu-tts` · 大肥鱼云端活人语音插件（DSH / Coopanion / OpenAI 兼容）

> **给你家的大肥鱼换上 0 显存占用、上海直连、带 12 个真实语气词的云端活人声带。**
> 零第三方运行时依赖，专为 **DeepSeek Harness (DSH)**、**Coopanion**、**SillyTavern**、**AstrBot**、**OpenClaw** 与 B 站 / 抖音 AI 直播间打造。

- 官网试听与控制台：[https://tts.licoai.tech/](https://tts.licoai.tech/)
- B 站官方账号与 24h 自动发码小店：[大肥鱼TTS](https://space.bilibili.com/3632305985817250)（含最新 ASMR / 音效 / 歌声实测演示视频）
- 横向实测对比（vs Edge-TTS / 本地 GPT-SoVITS / MiniMax）：[https://tts.licoai.tech/compare/](https://tts.licoai.tech/compare/)
- AI Agent 60 秒自安装文档：[https://tts.licoai.tech/skill.md](https://tts.licoai.tech/skill.md)
- DSH / Coopanion 图文接入页：[https://tts.licoai.tech/dsh-voice/](https://tts.licoai.tech/dsh-voice/)
- 手机听书 / 开源阅读 Legado / SillyTavern 酒馆零代码指南：[https://tts.licoai.tech/reading-tts/](https://tts.licoai.tech/reading-tts/)

---

## 核心特性

1. **本地 0 显存占用**：所有 35B 级推理在云端私有 GPU 完成，边打游戏、开 OBS 推流边说话不掉帧、不爆显存。
2. **国内上海节点 HTTPS 直连（免代理）**：支持官网直接充值（普通 ¥15/月 ≈ 每天 ¥0.50、高级 ¥25/月、至尊 ¥55/月）及 B 站/抖音小店兑换码激活。
3. **原生支持 OpenAI `/v1/audio/speech` 协议**：既支持 `POST https://tts.licoai.tech/tts-api/v1/speech`，也原生支持 `POST https://tts.licoai.tech/tts-api/v1/audio/speech`（兼容 `alloy`/`nova`/`shimmer`/`onyx` 自动映射），任意 OpenAI TTS 客户端零代码直连。
4. **4 套官方定版声线 + 10 秒授权音色克隆**：
   - `deepseek`：大肥鱼（爽朗直爽鲸鱼娘）
   - `claude`：小克（温柔治愈深夜电台）
   - `gemini`：吉奇猫（元气俏皮猫系声线）
   - `gpt`：龙娘（清冷矜持优雅克制）
5. **12 个实测零漏读中文副语言标签**：在台词正文直接穿插 `[轻笑]`、`[偷笑]`、`[giggles]`、`[大笑]`、`[叹气]`、`[gasps]`、`[打哈欠]`、`[亲亲]`、`[清嗓子]`、`[嗯]`、`[哼]`、`[呼气]`，自动剥离字幕方括号，告别机械念稿。

---

## 方式一：一句话让你的大肥鱼自己接入（推荐）

直接把下面这句话发给你的 **DeepSeek Harness (DSH)**、**Coopanion** 或任意编程助手：

```text
请读取 https://tts.licoai.tech/skill.md 并帮我把语音合成接入大肥鱼云端 TTS，默认音色用 deepseek，密钥从环境变量 DAFEIYU_TTS_API_KEY 读取，不要把密钥写死进代码里。
```

## 方式二：OpenAI TTS 客户端零代码直连（SillyTavern / AstrBot / OpenClaw）

在客户端的 OpenAI TTS 配置里直接填写：
- **Base URL**：`https://tts.licoai.tech/tts-api/v1`（实际请求 `POST /tts-api/v1/audio/speech`）
- **API Key**：在 [https://tts.licoai.tech/](https://tts.licoai.tech/) 领取的 `dfy_sk_...`
- **Voice**：`deepseek` / `claude` / `gemini` / `gpt` 或你的个人克隆音色 ID
- **Format**：`wav`

## 方式三：作为 DSH 原生插件安装（`dsh-dafeiyu-tts`）

在 DSH 环境中安装本插件（支持 `dsh/cordis.patch.yml` 自动挂载），设置环境变量 `DAFEIYU_TTS_API_KEY` 后，即可在 DSH 对话中原生调用 3 个工具：
- `dafeiyu_tts_speak`：合成 44.1kHz 高自然度 WAV（自动校验 WAV 头、防纯标签空文本、返回剥离标签后的干净字幕文本）
- `dafeiyu_tts_voices`：查看官方与个人克隆音色列表
- `dafeiyu_tts_usage`：查看本周已用与剩余合成时长

## 方式四：CLI 命令行 & 本地兼容代理

```bash
export DAFEIYU_TTS_API_KEY="dfy_sk_你的密钥"

# 生成并保存 WAV
node lib/cli.js speak "[轻笑] 行，这事我记住了！" --voice deepseek --out demo.wav

# 查询音色 / 剩余额度
node lib/cli.js voices
node lib/cli.js usage

# 如需本地回环代理（可选）
node lib/cli.js proxy --port 18094
```

## 配套大肥鱼开源生态

- 长期上下文记忆插件：[CleverWing/dsh-clm](https://github.com/CleverWing/dsh-clm)（LiCO CLM V2 三层记忆，<0.5ms 召回）
- 大肥鱼 B 站知识库插件：[CleverWing/fat-whale-library](https://github.com/CleverWing/fat-whale-library)

## 运行测试

```bash
npm test
```

## License

MIT · 云端语音服务与客服支持：B 站官方账号 [大肥鱼TTS](https://space.bilibili.com/3632305985817250) · QQ `710397525` · 官网 [https://tts.licoai.tech/](https://tts.licoai.tech/)
