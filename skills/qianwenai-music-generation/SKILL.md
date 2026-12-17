---
name: qianwenai-music-generation
description: "通过千问、qianwenai 或 Fun-Music 生成背景音乐、纯器乐或带歌词的歌曲，保存音频文件。仅写歌词、朗读文稿或转写录音时不触发音乐生成。"
---

# 生成音乐并保存音频

## 触发示例

- “用千问做一段旅行短片配乐，轻快的木吉他和手鼓，保存到 travel.mp3。”
- “用 Fun-Music 做安静的钢琴纯音乐，不要人声。”
- “用我给的歌词生成一首民谣，保留主歌和副歌的顺序。”

## 选择一种生成方式

从用户要求中提取用途、风格、节奏、乐器和人声偏好。保留指定歌词，区分曲风描述与需要演唱的内容。生成需要推理 API Key，会发送提示词和所用歌词，可能计费。只问参数或索要提示词时不提交。

若 `qianwenai` 不在 PATH，保持当前工作目录，用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径替代。先选好未被占用的保存路径。下面分别是自由描述、纯器乐和按歌词生成的示例，按需执行一条。

```sh
qianwenai music generate "旅行短片配乐，轻快的木吉他与手鼓，结尾逐渐淡出" --out ./travel.mp3 --format json
qianwenai music generate --request '{"input":{"prompt":"舒缓的钢琴独奏，低音轻柔","is_instrumental":true}}' --out ./piano.mp3 --format json
qianwenai music generate --request @song.json --out ./song.mp3 --format json
```

默认模型为 `fun-music-v1`。第三条命令读取以下结构的 `song.json`。把示例内容换成用户的描述和歌词。也可用 `--request -` 从标准输入读取 JSON。提供 `input` 后省略位置提示词。纯器乐使用 `input.is_instrumental`，无需提供歌词。

```json
{
  "input": {
    "prompt": "温暖的木吉他民谣，副歌加入和声",
    "lyrics": "[verse]晚风吹过小站台\n[chorus]灯火沿着河岸开",
    "is_instrumental": false
  }
}
```

## 接收与核验

- 默认通过 SSE 接收音频，等待 CLI 完成保存。可用 `--no-stream` 改用一次性响应。两者都不支持 `--no-wait` 或 `task get`。请求超时参数 `--timeout` 单位为秒，默认 300，与成曲时长无关。
- `--out` 可指定文件或以 `/` 结尾的目录。省略时写入当前目录。按 `data.audio.path` 检查文件存在、非空且可播放，返回实际路径。仅收到音频分块时仍可合成文件，此时可能没有 `data.audio.url`。
- `AccessDenied` 时检查模型开通状态和 Key 权限。网络中断或写入失败时先核对已有文件和可用结果链接，避免重复生成和重复计费。只在用户希望重试时调整 `--timeout` 或改用非流式请求。
