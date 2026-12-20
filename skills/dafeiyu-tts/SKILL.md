---
name: dafeiyu-tts
description: Helps configure 大肥鱼 TTS (DaFeiYu) for Chinese text-to-speech in DeepSeek Harness (DSH), 音色工坊, AstrBot, Readest and OpenAI-compatible audio clients. Use for setup, voice selection, a first utterance, long-form reading, ASMR or song requests on this service.
license: MIT
compatibility: Public samples need HTTPS only. Custom speech requires a paid account and a user-provided API key.
metadata:
  homepage: https://tts.licoai.tech/
---

# 大肥鱼 TTS · 中文语音接入

先问清用户用哪款客户端，已有配置就沿用。**试听预录样音免费；生成自己的文字用付费套餐，正文会发往云端。**
只想听效果时，给出[免登录样音](https://tts.licoai.tech/audio/site_chuckle.mp3)或[对比试听](https://tts.licoai.tech/?src=skill&entry=agent#expression)，不用安装任何东西。

## 选择一条最短路径

1. **DSH 音色工坊**：同一宿主内启用音色工坊 `dsh-xiaomi-tts` 和供应商适配器 `dsh-speech-provider-adapter`。适配器从 0.1.6 起，点「新增 → 大肥鱼 TTS」，填入密钥 → 测试连接并拉取音色 → 保存与接管。不要再装第二套自动朗读。旧版才用下方手填参数。[步骤与版本要求](https://tts.licoai.tech/dsh-voice/?src=skill#workshop)
2. **已有 OpenAI 兼容客户端**：只需配置 Speech，保留原聊天模型、记忆和人设。Base URL `https://tts.licoai.tech/tts-api/v1`，模型 `drama-3-tts`，音色 `deepseek`。只接受完整地址时用 `https://tts.licoai.tech/tts-api/v1/audio/speech`。不要重复拼接 `/v1`。
3. **需要 DSH 工具、Node 或命令行**：[独立插件](https://tts.licoai.tech/dsh-voice/?src=skill#plugin) 的 npm 包名是 `dsh-dafeiyu-tts`。仅在用户同意后安装。桌面端在应用内「添加插件」输入包名；Web 端用 `dsh plugin --profile web add dsh-dafeiyu-tts@latest`。两端不一定共用配置。已有插件时，先调用 `dafeiyu_tts_voices` 无合成测试，再按需要用 `dafeiyu_tts_speak`。Node 项目用 `npm install dsh-dafeiyu-tts`；独立 SDK 根地址是 `https://tts.licoai.tech/tts-api`，自行追加版本。
4. **开发接口**：[OpenAPI JSON](https://tts.licoai.tech/openapi.json) · [Python / PowerShell](https://tts.licoai.tech/guide/?src=skill) · [OpenAI 兼容请求](https://tts.licoai.tech/openai-tts/?src=skill)。

## 验证，再发声

- 未配置时，让用户自己到[注册页](https://tts.licoai.tech/?src=skill&entry=agent#register)或[控制台](https://tts.licoai.tech/?src=skill&entry=agent#console)购买或兑换。兑换码不是 API Key。普通、高级、至尊均有效 30 天，每 7 天分别有 7、14、30 小时额度。[当前价格和说明](https://tts.licoai.tech/?src=skill#pricing)
- 在用户自己的客户端密钥框或环境变量 `DAFEIYU_TTS_API_KEY` 配置。不要在聊天、命令行参数、URL、日志或 Git 里放实际密钥。仅向以上官网 HTTPS API 发送鉴权请求。不要代用户购买、发布邀请或上传录音。
- `GET https://tts.licoai.tech/tts-api/health` 是公开检查，不代表用户已开通。配置后，带 `Authorization: Bearer ${DAFEIYU_TTS_API_KEY}` 请求 `GET /tts-api/v1/audio/voices` 或 `/tts-api/v1/voices`，核对返回 `voices[].id`；模型目录为 `GET /tts-api/v1/models`。不需要发送合成文本。
- 用户明确要合成时，用一句非敏感正文试音，检查响应状态、音频类型和能否播放。未实际试听不得声称播放成功。失败先看下面的错误表，勿循环发起付费合成。

OpenAI 兼容：`POST /tts-api/v1/audio/speech`。发送 UTF-8 JSON，接收二进制音频：

```json
{"model":"drama-3-tts","voice":"deepseek","input":"[轻笑] 好啦，能听见我吗？","response_format":"wav","stream":false}
```

原生语音：`POST /tts-api/v1/speech`，字段为 `text`、`voice`、`format`。下列示例使用 Python 3 标准库，仅在确认要消耗额度时执行：

```python
import http.client, json, os
from pathlib import Path

def speak(text, voice="deepseek", filename="first-voice.wav"):
    body = json.dumps({"text": text, "voice": voice, "format": "wav"}, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["DAFEIYU_TTS_API_KEY"]}
    conn = http.client.HTTPSConnection("tts.licoai.tech", timeout=90)
    try:
        conn.request("POST", "/tts-api/v1/speech", body, headers)
        res = conn.getresponse()
        if res.status != 200:
            raise RuntimeError(f"TTS HTTP {res.status}")
        data = res.read()
    finally:
        conn.close()
    if len(data) <= 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("Expected WAV audio")
    with Path(filename).open("xb") as out:
        out.write(data)
    return filename
```

## 客户端差异

- [AstrBot](https://tts.licoai.tech/astrbot-tts/?src=skill)：选 `openai_tts_api`，`api_base` 用含 `/v1` 的地址，音色字段 `openai-tts-voice`。这个适配器请求 WAV，不要求改为 MP3。
- [Readest / Legado / SillyTavern](https://tts.licoai.tech/reading-tts/?src=skill)：Readest 可拉取 `/audio/voices`，也可手填 `deepseek,claude,gemini2,gpt2`。客户端允许时优先 MP3；长文本先单并发，按句分段，不静默换音色。
- [Coopanion、DSH Go 和其他机器人](https://tts.licoai.tech/ecosystem/?src=skill)：只在客户端提供自定义端点时配置。不要假设任意版本的应用都可以添加第三方语音。

## 音色、格式与长文本

- 四套推荐音色：`deepseek` 大肥鱼、`claude` 小克、`gemini2` 吉奇猫 2、`gpt2` 龙娘 2。`gemini` / `gpt` 为一代兼容 ID，已有绑定不强制更换。个人音色使用账户返回的 ID；仅限本人或已授权录音，5–30 秒，建议 10–20 秒。
- 语气标签写在正文中，例如 `[轻笑] 晚上好。`。可用 `[轻笑]`、`[偷笑]`、`[giggles]`、`[大笑]`、`[叹气]`、`[gasps]`、`[呼气]`、`[打哈欠]`、`[亲亲]`、`[清嗓子]`、`[嗯]`、`[哼]`。不单发标签，不用标签模拟掌声，停顿用「……」。字幕和聊天显示时去掉语气标签。
- 语音支持 `wav`、`mp3`、`pcm`、`opus`、`ogg`、`aac`；`speed` 0.5–2.0；语音采样率 `sample_rate` 16000 / 24000 / 44100。兼容接口的 `pcm` 默认 24 kHz、单声道、有符号 16 位小端，无 WAV 文件头。普通语音请求整个 JSON 最大 32,000 字节。
- 长文或多角色：`POST /tts-api/v1/speech/jobs`，示例 `{"segments":[{"voice":"claude","text":"雨停了。"},{"voice":"deepseek","text":"出去走走？"}],"gap_ms":200,"format":"mp3"}`。也可传 `text` + `voice`。上限 10,000 字、120 段且 JSON 不超过 65,000 字节；凭返回的 `jobId` 查询 `GET /tts-api/v1/speech/jobs/{jobId}`，完成后再取 `GET /tts-api/v1/speech/jobs/{jobId}/audio`。

## 按需使用的其他能力

- `GET /tts-api/v1/usage`：查询周用量。只展示需要的用量信息，勿转发个人邀请信息。推荐先确认可用额度；TTS、ASMR 和翻唱共用时长。
- `POST /tts-api/v1/asmr`：例如 `{"voice":"claude","triggers":["brush"],"duration":30,"ear":"sweep","format":"wav"}`，15–300 秒。`POST /tts-api/v1/voice-design` 用 `description` 和可选 `sampleText` 创建试听，消耗套餐时长。
- `GET /tts-api/v1/songs` 浏览曲库；`GET /tts-api/v1/songs/search?q=歌名&limit=8` 搜索。用户确认后再用 `POST /tts-api/v1/songs/request`，传 `query` 或 `bvid` 和 `voice`，按歌曲时长计入额度。
- 用原音色查询 `GET /tts-api/v1/songs/{bvid}?voice={voice}`。`status=done` 才下载 `GET /tts-api/v1/songs/{bvid}/mix.mp3?voice={voice}`。轮询间隔 3–5 秒、最多 4 分钟，报错或取消即停止。超时保留任务 ID，不要重复下单。
- 其他独立插件工具：`dafeiyu_tts_asmr`、`dafeiyu_tts_song_list`、`dafeiyu_tts_song_request`、`dafeiyu_tts_usage`。

## 错误排查

`400` 检查正文和参数；`401` 检查密钥；`402` 检查用量或歌曲解锁状态；`403` 查套餐是否到期或停用；`404` 核对 Base URL、音色或曲目；`409` 等任务完成；`429` 降低并发并遵循 Retry-After；`503` 稍后重试只读检查。网络中断时先确认任务状态，不能保证重复 POST 不再计费。
