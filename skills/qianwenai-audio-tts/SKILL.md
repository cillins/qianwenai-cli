---
name: qianwenai-audio-tts
description: "通过千问或 qianwenai 把文字合成为语音文件，用于 TTS、朗读、旁白、配音和指定音色输出。不用于语音转文字、音乐生成或仅撰写口播稿。"
---

# 将文稿合成为语音

先确定朗读正文、音色要求和保存位置。保留用户指定的原文，避免把制作说明也读出来。合成会发送正文并可能计费，只问用法时给出示例。实际调用、私密文稿外传或额外试音超出用户授权时先询问。

若 `qianwenai` 不在 PATH，保持当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

## 选择一种调用方式

第一行使用默认设置。用户指定模型和音色时，先核实兼容性，将第二行的 `MODEL_ID` 和 `VOICE_ID` 换成实际值。自定义音色模型需要可用的音色 ID。选择未被占用的输出路径。

```sh
qianwenai audio speech "下一站，植物园。请从右侧车门下车。" --out ./output/station --format json
qianwenai audio speech "欢迎收听本期节目。" --model MODEL_ID --voice VOICE_ID --out ./output/intro --format json
```

- `--out` 支持文件或目录。目录以 `/` 结尾，指定无扩展名的文件时由 CLI 补上扩展名。`--format json` 控制终端输出，修改文件后缀不会转换音频编码。
- 原生请求可用 `--request @speech.json` 或从标准输入传 `--request -`。在 JSON 对象的 `input.text` 放正文，按需提供 `input.voice`。提供 `input` 时去掉位置文本，已有音色字段时省略 `--voice`。

## 交付与故障处理

等待命令完成，按 `data.audio.path` 检查文件存在、非空且可播放，交付本地路径。按实际返回报告 `meta.model` 和 `meta.usage`。部分协议没有 `data.audio.url`，避免公开临时签名链接。

非零退出时读标准错误的 `error.code` 和可选的 `error.hint`。`AUTH_REQUIRED` 时只检查推理密钥是否已配置。`INVALID_ARGUMENT` 时核对文本、请求体和模型类型。若提示不支持 `-realtime` 型号，核实可用的非实时型号。下载或写入失败可能已产生合成费用，先检查已有文件与可用下载链接，避免直接重跑。
