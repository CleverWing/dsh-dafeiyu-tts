# `@cleverwing/dsh-dafeiyu-tts` v0.2.0 · 大肥鱼云端音频平台双端插件（DSH 0.2/0.3 / Coopanion / 音色工坊 / OpenAI 兼容）

> **给你家的大肥鱼换上 0 显存占用、上海直连、带 12 个真实语气词、真双耳 ASMR 与 Seed-VC 点歌翻唱的云端全能声带。**
> 零第三方运行时依赖，拯救 **8GB 显存 / AMD 显卡 / Mac / 轻薄本**，免下载 7GB 本地模型。

- 官网试听（含随机台词 + 标签插入在线试音台）与控制台：[https://tts.licoai.tech/](https://tts.licoai.tech/)
- B 站官方账号与 24h 自动发码小店：[大肥鱼TTS](https://space.bilibili.com/3632305985817250)
- AI Agent 60 秒自安装文档：[https://tts.licoai.tech/skill.md](https://tts.licoai.tech/skill.md)
- 主流生态直连教程（音色工坊 / Coopanion / QQ Bot）：[https://tts.licoai.tech/dsh-voice/](https://tts.licoai.tech/dsh-voice/)

---

## v0.2.0 重磅升级特性

1. **完整 6 个原生 DSH Agent 工具（与 `skill.md` 100% 同步）**：
   - `dafeiyu_tts_speak`：20 套内置声线 + 10 秒免费克隆，支持 `mp3` / `opus` / `wav` / `pcm`、`sample_rate`（16k/24k/44.1k）与 `speed`（0.5–2.0）
   - `dafeiyu_tts_asmr`：44.1kHz 真双耳立体声 AI 娘 ASMR（舔耳/口腔音/采耳/扫麦/史莱姆/吹耳，15–300 秒）
   - `dafeiyu_tts_song_list`：免费浏览云端 Seed-VC 翻唱曲库
   - `dafeiyu_tts_song_request`：按歌名或 BV 号点歌学唱（失败自动全额退还时长）
   - `dafeiyu_tts_voices`：列出全部 20 套内置声线与个人克隆声线
   - `dafeiyu_tts_usage`：查看本周已用与剩余合成时长
2. **DSH 双端 Web UI 设置面板 & 浏览器朗读层（`/dafeiyu-tts/settings` + `/dafeiyu-tts/client.js`）**：
   - 宿主安全保存密钥至 `~/.dsh/dafeiyu-tts/settings.json`（重启 DSH 绝不丢失，前端永不暴露明文 Key）
   - 每条 AI 回复旁自动挂载 **▶ 朗读 / ⏹ 停止 / ⬇ 下载音频** 按钮
   - **IndexedDB 本地缓存**：重复收听同一条回复 0 二次计费
   - **即时打断（`Esc` 或切句立即 Abort）** + **蓝牙耳机 120ms 防吞字静音缓冲** + **播完释放 AudioContext 不阻止系统睡眠**
   - **自动朗读 + 安静模式 + 智能跳过代码块/表格/URL/文件路径/颜文字 + 按会话/角色卡绑定音色**
3. **注册标准 `speechSynthesis` 宿主服务 & 兼容 DSH `0.2.x` 与 `0.3.0-rc.1`**，可无缝对接 `dsh-pet`、`dsh-qqbot`、`dsh-novel`。

---

## 快速安装与使用

### 1. 作为 DSH 插件安装
```bash
dsh plugin --profile web add github:CleverWing/dsh-dafeiyu-tts
```
安装后访问 `/dafeiyu-tts/settings` 或运行 `dsh-dafeiyu-tts ui` 在图形面板填入 `dfy_sk_...` 密钥并保存即可生效。

### 2. 直连音色工坊 / Coopanion / QQ Bot / SillyTavern / Legado
- **Base URL**：`https://tts.licoai.tech/tts-api/v1`（已原生支持 `GET /v1/models`、`GET /v1/voices`、`POST /v1/audio/speech`）
- **API Key**：`dfy_sk_...`
- **Model**：`drama-3`（或 `tts-1`）
- **Voice**：`deepseek` / `claude` / `gemini` / `gpt` / `fish-ad-xuejie` / `qwen-sichuan-female-zh` 等 20 套内置声线或个人克隆 ID
- **Format**：推荐 `mp3`（省 10 倍流量，兼容 QQ 语音条与手机端）或 `wav` / `opus`

### 3. CLI 命令行
```bash
export DAFEIYU_TTS_API_KEY="dfy_sk_你的密钥"

node lib/cli.js speak "[轻笑] 行，这事我记住了！" --voice deepseek --format mp3 --out demo.mp3
node lib/cli.js asmr --triggers 舔耳,吹耳 --voice claude --duration 30 --out asmr.wav
node lib/cli.js sing "雨过后的风景" --voice deepseek --out song.mp3
node lib/cli.js ui --port 18095      # 启动图形化设置与试听面板
node lib/cli.js proxy --port 18094   # 启动本地 OpenAI 兼容桥接
```

MIT · 官网 [https://tts.licoai.tech/](https://tts.licoai.tech/) · B 站官方 [大肥鱼TTS](https://space.bilibili.com/3632305985817250) · QQ `710397525`
