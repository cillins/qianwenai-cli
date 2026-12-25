---
name: qianwenai-task
description: "用 qianwenai 查询已有千问异步推理任务，按任务 ID 取回视频、尾帧、图片、HappyShrimp 音乐、音频、3D 文件或转写结果。适用于等待超时、下载中断或排查原任务失败。新建生成任务交给对应的媒体技能。"
---

# 查询千问异步任务与取回结果

## 触发示例

- “刚才的万相视频等超时了，用返回的任务 ID 接着查，完成后放到 results 目录。”
- “上次生成的 3D 模型没下载全，帮我用原任务 ID 取回文件，别重新生成。”
- “这个 HappyWan 任务已经请求过尾帧，只帮我把最后一帧存成 JPEG。”
- “用刚才的转写任务 ID 看看录音转完没有，告诉我返回的是全文还是预览。”
- “把刚生成的 HappyShrimp 歌曲再下载一份 WAV，用原任务 ID。”

## 用原任务 ID 查询

从用户提供的记录或原命令的 `data.task_id` 取得任务 ID，替换下面的 `TASK_ID`。`meta.request_id` 用于排查请求，不能代替任务 ID。缺少 ID 时向用户索取，避免重新提交计费任务。沿用原推理 API Key 和端点，不输出密钥。若 `qianwenai` 不在 PATH，保持当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

每次 `task get` 只查询一次。HappyShrimp 音乐任务省略 `--out` 时只取链接、歌词等结果，指定 `.wav` 下载 WAV，指定 `.mp3` 或目录下载 MP3。同一首歌无需重新生成，链接有效期 24 小时。其他支持自动下载的媒体任务省略 `--out` 时会写入当前目录，用户明确禁止下载此类任务时先别执行。原生成命令中的保存路径不会保留，按需选一条命令并使用未占用的目标。

```sh
# 下载到指定目录，适用于可能返回多个文件的任务
qianwenai task get TASK_ID --out ./results/ --format json

# 用原任务 ID 下载 HappyShrimp 的 WAV
qianwenai task get TASK_ID --out ./results/song.wav --format json

# 仅下载 HappyWan 尾帧
qianwenai task get TASK_ID --save-last-frame ./results/end.jpg --format json

# 同时保存视频和尾帧
qianwenai task get TASK_ID --out ./results/ --save-last-frame ./results/end.jpg --format json
```

## 判断状态并交付

读取 `data.task_status`。即使退出码为 0，任务也可能仍在排队。

- `PENDING`、`RUNNING` 表示尚未完成。只问当前进度时直接报告。需要等到完成时，间隔查询同一 ID，到达约定时限就返回最新状态和 ID。
- `SUCCEEDED` 时按 `data.type` 检查结果。媒体查看 `data.path`，3D 查看 `data.files[].path`，尾帧查看 `data.last_frame_path`。核实文件非空再交付。转写查看 `data.text`，若预览缺失或 `data.text_truncated` 为真，按需从 `data.transcription_url` 取回完整结果。`--out` 不会自动保存转写全文。
- `FAILED` 时命令退出码为 1，从标准输出读取 `data.code` 和 `data.message`。已取消的任务和服务端明确返回 `UNKNOWN` 的任务也会归入此状态。`TASK_UNKNOWN` 表示任务不存在或已过期，核对 ID 和 Key 后停止轮询。若 CLI 无法识别新状态，保留 ID 并说明进度未明。

命令本身失败时查看标准错误中的 `error.code` 和 `error.hint`。下载中断先核对已有文件，多文件任务重试时用原 ID 和新目录，避免覆盖。只有提交时已请求返回尾帧的 HappyWan 任务才能补下载尾帧。遇到 `LAST_FRAME_UNAVAILABLE` 时不要反复重试。优先交付本地文件，不公开含签名的临时链接。
