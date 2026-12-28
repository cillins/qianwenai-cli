---
name: qianwenai-music-generation
description: "通过千问 qianwenai 和 HappyShrimp 生成配乐、纯音乐或带歌词的歌曲，使用参考音频翻唱、编辑歌曲片段并下载 MP3/WAV，也支持 Fun-Music。仅写歌词、朗读文稿或转写录音时不触发音乐生成。"
---

# 生成、翻唱或编辑音乐

## 触发示例

- “用千问给旅行短片做一段 60 秒的钢琴配乐，不要人声。”
- “把 lyrics.txt 里的词唱成民谣，歌名叫《归途》，给我 WAV。”
- “用 voice.wav 的音色翻唱我写的 demo.mp3，保留伴奏和原词。”
- “用 HappyShrimp 把这首歌第一遍副歌改成轻唱，其他地方保持不变。”

## 选择模型与素材

默认使用 `happyshrimp-2.0`，需要开通模型并配置北京地域的推理 API Key。该模型按首计费，没有免费额度，参考音频会影响单价。生成时会把提示词、歌词和所选音频发给千问。只问用法、写提示词或查已有任务时不提交。只使用有权使用的歌曲、歌词和人声。若已知任务 ID，直接续查。

若 `qianwenai` 不在 PATH，保持当前工作目录，用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径替代。选择一个未被占用的输出文件。按用户意图执行一条生成命令，避免重复计费。

```sh
# 纯音乐在提示词中写明无人声和期望时长，省略歌词
qianwenai music generate "60 秒旅行短片配乐，轻快的钢琴与手鼓，纯音乐无人声，结尾淡出" --out ./travel.mp3 --format json

# 使用完整歌词，固定歌名
qianwenai music generate "木吉他民谣，女声演唱，副歌加入和声" --title "归途" --lyrics @lyrics.txt --out ./home.wav --format json

# 较长任务先取回 ID。音频编号按参数顺序排列
qianwenai music generate "用音频2的音色翻唱音频1，保留旋律、原词和伴奏" --ref-audio ./demo.mp3 --ref-audio ./voice.wav --no-wait --format json

# 片段编辑的位置、目标变化及保留内容写进提示词
qianwenai music generate "把音频1第一遍副歌改成轻唱，其余部分不变" --ref-audio '{"url":"./demo.wav","tags":["完整歌曲"]}' --no-wait --format json
```

- 提示词必填，描述主题、曲风、结构、乐器、唱法及目标时长（10 秒到 10 分钟，时长可能有偏差）。不提供歌词时可自动作词。`--lyrics` 接受文本或 UTF-8 的 `@文件`。保留原词时传入包含重复段落的完整歌词，可用 `[Verse]`、`[Chorus]` 标注。提示词和歌词各最多 5000 字符，歌名最多 50 字符。
- 参考音频最多 3 条，每条为 MP3 或 WAV、320 KB～25 MB、10 秒～10 分钟、16～48 kHz。支持公网 HTTP(S)、完整音频 Data URI 和本地文件。本地文件由 `--ref-audio` 转成 Data URI 随请求发送，无需 OSS。JSON 对象可加最多 3 个标签，每个最多 10 字符。成对的 `start_ms` 和 `end_ms` 仅选择参考范围，编辑位置另写入提示词。
- HappyShrimp 默认关闭片尾语音水印，无需传参。用户要求播报 AI 生成声明时用 `--watermark`，也可用 `--no-watermark` 显式关闭。
- 原生 JSON 可通过 `--request @song.json` 或 `--request -` 传入。若已指定 `parameters.enable_aigc_watermark`，沿用该布尔值，避免再传水印开关。原生 `input.ref_audios[].url` 只接受公网链接或 Data URI。
- 只有明确要求 Fun-Music 时才加 `--model fun-music-v1`。它默认用 SSE，`--no-stream` 切换为整段响应，超时默认 300 秒，不能使用异步任务或 HappyShrimp 快捷参数。纯器乐可用 `--request '{"input":{"prompt":"舒缓的钢琴独奏","is_instrumental":true}}'`。

## 续查与交付

- HappyShrimp 默认等待 900 秒，可用 `--timeout` 调整。Agent 的运行时间较短时优先使用 `--no-wait`，立即记录 `data.task_id`。等待超时（退出码 8）仍有任务 ID。轮询或下载失败时查看 `error.hint`，避免重新提交。
- 使用同一 Key 和原任务 ID 执行 `qianwenai task get TASK_ID --out ./cover.wav --format json`。每次只查一次，仍为 `PENDING` 或 `RUNNING` 时隔几秒再查，到约定时限就报告当前状态和 ID。若为 `FAILED`，报告 `data.code`、`data.message` 并停止。要查询音乐结果而不下载时，省略 `task get` 的 `--out`。
- 生成默认保存 MP3，指定 `--out song.wav` 选择 WAV，也可用 `--audio-format wav --out ./results/`。同一任务同时提供 MP3 和 WAV，链接 24 小时有效，需要另一格式时使用原 ID 下载。生成看 `data.audio.path`，续查看 `data.path`，核实文件非空再交付。按需提供 `data.title`、人声歌曲的 `data.lyrics` 和逐句毫秒时间戳 `data.timed_lyrics`，避免公开临时签名链接。
