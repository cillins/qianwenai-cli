---
name: qianwenai-video-generation
description: "用 qianwenai 和 HappyWan、万相 Wan 3.0（含 Prime）生成、编辑、延长视频，处理首尾帧和多素材参考，保存尾帧衔接分镜。只需查询已有任务或重试下载时优先用 qianwenai-task。"
---

# 生成视频与衔接分镜

若 `qianwenai` 不在 PATH，改用 `node` 加本项目 `dist/bin/qianwenai.js` 的绝对路径，保留当前目录。只在用户要求实际生成时提交，沿用用户指定的模型和计费方式。有任务 ID 时先查询原任务。不要为取回已有文件重新生成。

## 选择模型和输入

```sh
qianwenai models capabilities --output video --format json
qianwenai models capabilities happywan-prime --format json
```

离线查看 `flags`、`reference_limits`、`task_modes` 和 `switch_defaults`。这些信息不能证明当前账号已开通对应模型。

- 默认 `happywan`。同系列 `happywan-prime` 才能选 4K，4K 仅用 MP4，HDR 还需 4K。两款均支持生成 2–45 秒、仅设尾帧、保存输出尾帧。
- `wan3.0-video`、`wan3.0-video-prime` 支持 2–30 秒，尾帧输入必须搭配首帧。文档或网页参考仅适用此系列，省略模型时自动选标准版。两系列均可用 `--duration -1` 让模型决定时长。Prime 需明确选择。
- 省略音频、水印开关，默认有声音、无水印。万相默认扩写提示词，文档或网页参考时不能关闭。HappyWan 无扩写开关。终端格式用 `--format json`，HappyWan 的视频容器用 `--output-format`。
- 输入首帧只用 `--first-frame`，输入尾帧用 `--last-frame`。各一张，不能与 `--ref-*` 同用。另一个参数 `--save-last-frame` 指定生成后的 JPEG 输出路径，可与输入帧或 `--out` 同用。不要与原生 `parameters.return_last_frame` 重复设置。
- 多素材参考可重复用 `--ref-image`、`--ref-video`、`--ref-audio`，按每类的传入顺序从 1 编号。万相 `--ref-file` 和 `--ref-link` 二选一。编辑或延长用 `--mode edit` 或 `--mode extend`，必须提供提示词和参考视频，优先让画幅和时长自适应。

## 按任务选一条命令

```sh
qianwenai video generate "云雾掠过山谷" --ratio 16:9 --out valley.mp4 --format json
qianwenai video generate "从白天过渡到夜晚" --model wan3.0-video --first-frame day.jpg --last-frame night.jpg --out city.mp4 --format json
qianwenai video generate "图1的人物走进图2的庭院，脚步配合音频1的节奏" --ref-image person.png --ref-image yard.jpg --ref-audio beat.wav --out garden.mp4 --format json
qianwenai video generate "移除远处路人，保留镜头运动" --mode edit --ref-video street.mp4 --out edited.mp4 --format json
qianwenai video generate "镜头向后延长，逐渐升高" --mode extend --ref-video street.mp4 --out longer.mp4 --format json
qianwenai video generate "把文档内容做成产品演示" --ref-file brief.pdf --out demo.mp4 --format json
```

本地素材会发送到服务端，使用用户指定的素材和可信端点。按量 Key 由 CLI 先校验再传临时 OSS。Token Plan 的 `happywan` 支持本地图片和 MP3/WAV，`wan3.0-video` 支持本地图片。其他输入需服务端可访问的链接和相应模型权限。不要把本地路径写进 `--request`，不要擅自切到按量 Key。

## 分镜与任务恢复

以下脚本从本地图片开始，使用默认有声、无水印设置。若用户限制只能走 Token Plan，先在本地核实生效的 Key 具有 `sk-sp-` 前缀，不输出值，无法确认时不要提交。CLI 依次选择显式参数、`QIANWEN_API_KEY`、`DASHSCOPE_API_KEY` 和全局配置。

```sh
set -eu
test -s start.jpg
test ! -e scene01.jpg
test ! -e scene01.mp4
test ! -e scene02.mp4
qianwenai video generate "人物走向窗边，脚步声渐近" --model happywan --first-frame start.jpg --out scene01.mp4 --save-last-frame scene01.jpg --format json
test -s scene01.mp4
test -s scene01.jpg
qianwenai video generate "人物推开窗户，风声渐强" --model happywan --first-frame scene01.jpg --out scene02.mp4 --format json
```

等第一段成功且文件可读后再衔接下一段。只传 `--save-last-frame` 会生成视频并只下载尾帧。使用 `--no-wait` 或等待超时（退出码 8）时，记录 `data.task_id`，路径不会持久化。将下面的 TASK_ID 换成原 ID，按需选择下载目标。

```sh
qianwenai task get TASK_ID --out scene01.mp4 --save-last-frame scene01.jpg --format json
qianwenai task get TASK_ID --save-last-frame scene01.jpg --format json
```

`PENDING`、`RUNNING` 仅表示尚未完成，稍后按原 ID 再查。成功时核对 `data.path`、`data.last_frame_path` 和文件大小。链接字段为 `video_url`、`last_frame_url`，避免公开签名参数。失败时查看 `data.code`、`data.message` 或 `error`。原任务没请求尾帧时无法事后补取。下载错误优先重试查询，不重复提交计费任务。
