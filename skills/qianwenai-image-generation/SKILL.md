---
name: qianwenai-image-generation
description: "通过 qianwenai 的 Qwen Image 系列文生图、修改原图或制作视频首帧。用户想识别图片内容、做 OCR 时用 qianwenai-vision。"
---

# Qwen Image 生成和编辑

若找不到 `qianwenai`，用 `node` 加本项目 `dist/bin/qianwenai.js` 的绝对路径替换命令名，保留素材所在工作目录。只有用户要求实际生成或编辑时才提交计费请求。用户要的是命令、报价或选型时，只查能力。

## 选输入和尺寸

```sh
qianwenai models capabilities --output image --format json
qianwenai models capabilities qwen-image-3.5 --format json
```

- 文生图和编辑默认使用 `qwen-image-3.5`。文生图直接传提示词。编辑时说明要保留的主体和要变更的细节。3.5 不支持 `negative_prompt`，需要该字段时可显式选择 `--model qwen-image-3.0-pro`。从本地能力表选型号，能力表不核验账户权限。
- 一张参考图用 `--image`，选择本地路径或可访问的 HTTPS 地址。本地素材会离开设备，只上传用户提供或指定的文件。按量 Key 走临时 OSS。Token Plan 用支持直传的型号，查 `token_plan_inline_image`，原图上限 10 MB。不要擅自换 Key、图床或计费方式。
- `--size` 接受 `1K`、`2K` 或带引号的宽高。两个预设均为正方形。按需求设置 `--n`，范围 1–6，多张会增加消耗。给多图指定目录，单张可指定文件，避免覆盖原图。

```sh
qianwenai image generate "蓝调时刻的港口，木帆船停在画面右侧" --size '1536*1024' --out harbor.png --format json
qianwenai image generate "保留建筑结构和构图，将天空换成晚霞" --image ./city.png --size 2K --n 2 --out ./variants/ --format json
```

多参考图编辑用 `--request @edit.json`，在 `input.messages` 的一条用户消息中，按顺序放置各个 `image` 对象和一条 `text` 指令。3.5 最多支持 10 张参考图。使用模型可访问的图片链接，原生 JSON 里的本地路径不会自动上传，已有 `input` 时不再传位置提示词或 `--image`。

3.5 持续编辑时，用 `--image` 传入上一轮的 RGB 图片，追加 `--request '{"parameters":{"consistent_edit":true}}'`。需要透明 PNG 时，在提示词中说明透明区域，使用 `--request '{"parameters":{"force_rgba":true}}'`。两者不能同时开启。

## 验收

生成是同步的，`--no-wait` 仍会等待。检查退出码和 `data.images[]`，核实各 `path` 指向的文件存在且非空，再交付文件和实际数量。不要贴出 Base64 或完整签名链接。若要接着做视频，选用已保存的一张作为 `video generate --first-frame`，仅在用户也要求生成视频时提交第二次任务。鉴权问题排查推理 Key 和模型权限，超时或不确定是否扣费时先核对请求记录。
