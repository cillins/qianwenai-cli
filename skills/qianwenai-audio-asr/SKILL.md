---
name: qianwenai-audio-asr
description: "用千问或 qianwenai 将会议、采访、语音留言等录音转成文字（ASR），支持本地文件和音频链接。已有任务 ID 时查原任务，朗读文稿或配音用语音合成。"
---

# 将录音转成文字

## 触发示例

- “用千问把 meeting.wav 转成中文逐字稿，保留原话。”
- “识别这个音频链接的内容，先给我全文，再单列待办事项。”
- “用 Fun-ASR 提交访谈录音，先把任务 ID 给我，稍后再取结果。”

## 选择输入与转写方式

按用户要求选择一条命令。实际转写使用推理 API Key，会向平台发送录音或链接，可能计费。仅咨询用法时不要提交。按量 Key 处理本地录音时会先上传到临时 OSS。Token Plan 不支持此命令的本地上传，遇到 `LOCAL_UPLOAD_UNSUPPORTED` 可使用用户提供且模型可访问的 HTTPS 链接，勿自行公开录音或切换计费方式。

若 `qianwenai` 不在 PATH，保持工作目录不变，用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径替代。将示例中的文件、`AUDIO_URL` 和 `TASK_ID` 换成实际输入。

```sh
qianwenai audio transcribe ./meeting.wav --language zh --format json
qianwenai audio transcribe "$AUDIO_URL" --format json
qianwenai audio transcribe ./interview.mp3 --model fun-asr --no-wait --format json
```

- 默认模型 `qwen-audio-3.0-asr-flash` 同步返回。Qwen 系列即使加 `--no-wait` 也不会转成异步任务。语言不确定时省略 `--language`，它只提示识别语言。
- Qwen 根据文件名或 URL 后缀推断音频格式，无法识别时按 WAV 处理。若无后缀地址实际返回 MP3，可在地址后加 `--request '{"parameters":{"format":"mp3"}}'`。原生请求已包含 `input` 时省略位置参数。
- 使用账号可用的异步模型（如 `fun-asr`）时，默认等待 300 秒，可用 `--timeout` 调整。使用 `--no-wait` 或等待超时（退出码 8）后，保存 `data.task_id`。已有 ID 时直接执行 `qianwenai task get TASK_ID --format json`，不要重复提交。

## 交付结果

读取 `data.text`。异步任务需先确认 `data.task_status` 为 `SUCCEEDED`。异步预览最多 200 个字符，若 `data.text_truncated` 为真或仅有结果链接，从 `data.transcription_url` 或转写响应的 `data.urls[0]` 取回结果 JSON，读取各声道的 `transcripts[].text`。取不到全文时说明缺失范围，不把预览当作完整记录。

按要求交付文字或将正文另存为 UTF-8 文件，`audio transcribe` 没有 `--out`。摘要和逐字稿分开，时间戳和说话人仅按结果中存在的信息标注。不要公开录音的签名链接。
