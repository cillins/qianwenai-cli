# qianwenai-cli

`qianwenai` 是千问 AI 平台的命令行工具。你可以直接在终端里调用模型，也可以把这些命令用在脚本和 AI Agent 中。

- **对话与语音**　用 Qwen 回答问题、提取截图中的表格，把录音转成文字，或为文案合成旁白。
- **图片与视频**　用 Qwen Image 生图或编辑图片，用万相 3.0 或 HappyWan 生成、编辑或延长视频。支持本地素材、首尾帧和多素材参考。
- **模型与用量**　离线查看生图和视频模型支持的参数，登录后查询在线模型目录、用量、余额和账单。
- **脚本与 Agent**　用 JSON 读取结果，按任务 ID 取回生成文件。完整版提供 [15 个中文技能](#agent-技能套件)，Forge 版包含其中 **12 个**。所有技能均可单独安装。

[安装与运行](#安装与运行) · [授权方式](#授权方式) · [图片](#图片生成与编辑) · [视频](#视频生成与参考素材) · [本地素材](#本地素材与-token-plan) · [命令导航](#命令导航) · [常见问题](#常见问题)

## 安装与运行

需要 Git、Node.js **20.19.0 或更高版本** 和 npm。首次发布前，请从公开仓库安装。以下示例使用 Bash 或 Zsh。

```sh
git clone https://github.com/cillins/qianwenai-cli.git
cd qianwenai-cli
npm ci
node dist/bin/qianwenai.js --version
node dist/bin/qianwenai.js models capabilities --output video --format text
```

`npm ci` 会安装依赖并构建 CLI。最后两条命令在本地运行，无需登录或 API Key，也不会发起推理。看到版本号和 `happywan`、`happywan-prime`、`wan3.0-video`、`wan3.0-video-prime` 四个型号，说明构建成功。

要在任意目录使用下文的短命令，先在仓库根目录注册并验证命令入口。

```sh
npm link
qianwenai --help
```

`qianwenai` 和 `qianwenai-cli` 指向同一个入口，可以和官方的 `qianwen` 共存。不想注册全局命令时，在仓库根目录把示例开头的 `qianwenai` 换成 `node dist/bin/qianwenai.js`。也可用 `npm start -- --help` 查看帮助。

直接运行 `qianwenai` 或在仓库根目录运行 `npm start` 进入命令交互模式。按 Tab 补全，输入 `help video generate` 查看用法，输入 `exit` 退出。

<details>
<summary>更新源码、解除链接及安装已发布的版本</summary>

- **源码更新**　在未修改的 `main` 分支执行 `git pull --ff-only`，再执行 `npm ci` 重建。通过 `npm link` 注册的命令会使用新构建。
- **解除链接**　执行 `npm unlink -g qianwenai-cli`。这不会删除克隆的仓库。
- **发布后安装**　正式版发布到 npm 后可执行 `npm install -g qianwenai-cli`。也可以在 [GitHub Releases](https://github.com/cillins/qianwenai-cli/releases) 下载同一版本的 `.tgz` 和 `SHA256SUMS`，核对安装包的 SHA-256 后执行 `npm install -g ./qianwenai-cli-0.9.0.tgz`，文件名按实际版本替换。

</details>

## 授权方式

| 想做什么 | 需要什么 | 示例 |
| --- | --- | --- |
| 查看 CLI 支持的图像、视频参数和内置技能 | 离线可用 | `qianwenai models capabilities happywan`、`qianwenai skills list` |
| 搜索官方文档和技能市场 | 联网，可匿名 | `qianwenai docs search "图像生成" --limit 3`、`qianwenai skills search image --limit 5` |
| 对话、生成媒体、查询推理任务 | 推理 API Key | `qianwenai chat create "你好"`、`qianwenai task get TASK_ID` |
| 查看在线模型目录、工作空间、用量和账单 | 千问平台网页登录 | `qianwenai models list`、`qianwenai usage summary --period month` |

### 用 API Key 调用模型

在[千问平台密钥管理](https://platform.qianwenai.com/home/api-keys)创建密钥。已有 `DASHSCOPE_API_KEY` 的终端可直接使用。如果还没有配置，在 Bash 或 Zsh 里执行下面这行，按提示粘贴密钥并回车。输入不回显，变量只对本次终端会话及其子进程生效。

```sh
printf 'QIANWEN_API_KEY: '; read -rs QIANWEN_API_KEY && export QIANWEN_API_KEY; printf '\n'
```

CLI 按 `--api-key` → `QIANWEN_API_KEY` → `DASHSCOPE_API_KEY` → 全局配置 `model.api_key` 的顺序取值，不会自动加载项目的 `.env`。直接把密钥写在命令行可能留下历史记录。使用完可执行 `unset QIANWEN_API_KEY`。

**以下推理示例会向平台发送内容，可能消耗额度或产生费用。请按需单条运行。**

```sh
qianwenai chat create "用一句话解释向量检索" --stream
```

| 任务 | 示例 |
| --- | --- |
| 读图 | `qianwenai chat create "提取图中的表格" --model qwen3.8-max --image ./table.jpg` |
| [生图](#图片生成与编辑) | `qianwenai image generate "清晨的西湖" --out ./results/` |
| [视频](#视频生成与参考素材) | `qianwenai video generate "云在山谷里流动" --duration 3 --resolution 480P --out valley.mp4` |
| 语音识别 | `qianwenai audio transcribe ./meeting.wav` |
| 语音合成 | `qianwenai audio speech "欢迎使用千问" --out ./results/` |
| 3D 模型 | `qianwenai model3d generate "一把木椅" --no-wait` |
| 音乐 | `qianwenai music generate "轻快的器乐小曲" --out ./results/` |

`chat create` 是单轮对话。需要传完整消息列表时，可用 `qianwenai chat create --request @request.json --format json`。`--request` 支持 JSON 对象、`@文件` 和 `-`（标准输入）。CLI 不会自动读取 JSON 中的本地素材路径，视频请求会拒绝这些路径。请使用对应的[本地素材参数](#本地素材与-token-plan)。

### 登录后查询用量与账单

查询账单或在线模型目录时，先在交互式终端发起登录，按提示在浏览器中授权。

```sh
qianwenai auth login
qianwenai auth status --format json
```

`auth status` 只检查管理登录态，不能验证推理 API Key。未登录时也会正常退出。脚本应读取 `authenticated`，需要确认服务端已验证时再检查 `server_verified`。退出登录用 `qianwenai auth logout`。

```sh
qianwenai models list --input image --output text
qianwenai workspace list
qianwenai usage summary --period month
qianwenai billing overview
qianwenai billing balance summary
qianwenai benefit free-tier
qianwenai subscription tokenplan status
```

<details>
<summary>在 SSH、脚本或 Agent 等非交互环境中登录</summary>

1. 在运行 CLI 的机器上执行 `qianwenai auth login --init-only --format json`。
2. 打开返回的 `events[].verification_url` 完成浏览器授权。如果已返回 `already_authenticated`，可直接查询登录状态。
3. 使用原机器上的同一系统用户和主目录，执行 `qianwenai auth login --complete --timeout 180`。
4. 用 `qianwenai auth status --format json` 验证结果。

</details>

## 查看生图和视频模型能力

`models capabilities` 读取本地适配表，显示型号、参数和限制。星号标记默认型号。JSON 中的 `source` 为 `local`，`account_checked` 为 `false`。它不会检查账号权限或模型是否在线。查看在线目录和价格请登录后使用 `models list`、`models search` 和 `models info`。

```sh
qianwenai models capabilities
qianwenai models capabilities --output image
qianwenai models capabilities --output video
qianwenai models capabilities qwen-image-3.0-pro
qianwenai models capabilities --model happywan --format json
```

## 图片生成与编辑

`image generate` 支持 Qwen Image 系列。文生图和图片编辑默认使用 `qwen-image-3.0-pro`。CLI 在上传前校验 `--model` 和 `--request` 里的 `model`，其他系列不能用于此命令。

```sh
# 文生图，保存到 results 目录
qianwenai image generate "清晨的杭州西湖" --size 2K --n 1 --out ./results/

# 修改一张本地图片，也可传入模型能访问的图片 URL
qianwenai image generate "把天空换成晚霞" --image ./photo.jpg --size 2K --out ./results/
```

| 版本 | 文生图和编辑可用的型号 |
| --- | --- |
| 3.0 | `qwen-image-3.0-pro`、`qwen-image-3.0` |
| 2.1 | `qwen-image-2.1-pro`、`qwen-image-2.1-turbo` |
| 2.0 | `qwen-image-2.0-pro`、`qwen-image-2.0` |

另可显式指定 4 个 2.0 快照版本，分别为 `qwen-image-2.0-pro-2026-06-22`、`qwen-image-2.0-pro-2026-04-22`、`qwen-image-2.0-pro-2026-03-03` 和 `qwen-image-2.0-2026-03-03`。快照不列入默认补全和列表，可按完整 ID 查询能力。

- **输入**　`--image` 接受一张图片。多图编辑用 `--request`，在 `input.messages` 中提供可访问的图片 URL。
- **尺寸与张数**　`--size 1K` 和 `--size 2K` 对应边长 1024 和 2048 像素的正方形。自定义尺寸如 `--size '1536*1024'`，总像素须在 512² 至 2048² 之间。3.0 和 2.1 系列的宽高比须在 1:8 至 8:1 之间。`--n` 可选 1–6 张。
- **结果**　默认下载到当前目录。`--out` 可指定保存位置。需要 Base64 时改用 `--response-format b64 --format json`，读取 `data.images[].b64`。Qwen Image 同步返回结果，即使传入 `--no-wait` 也会等待。

## 本地素材与 Token Plan

图片编辑和视觉对话用 `--image`，视频生成用 `--first-frame`、`--last-frame` 或 `--ref-image`。CLI 按生效的 API Key 选择传输方式。可公开访问的 HTTP(S) 图片链接会原样传给模型。

- **按量付费**（`sk-ws-` 或普通 `sk-`）　CLI 先将本地文件上传到临时 OSS，再把 `oss://` 地址传给模型。
- **Token Plan**（`sk-sp-`）　不走临时 OSS。对下表支持的图片，CLI 将文件编码为 Base64 Data URL，随推理请求发送。默认端点为 `https://token-plan.maas.qianwenaiapi.com`，设置 `QIANWEN_ENDPOINT` 会覆盖默认地址。
- **其他本地素材**　Token Plan 还支持 `happywan` 通过 `--ref-audio` 直传 MP3/WAV。视频文件、文档、3D 输入和两款 Prime 的本地素材不支持这种直传。若对应参数接受 URL，可改用模型能访问的 HTTPS 链接。

两种方式都会将素材发送到远端。请确认素材可以分享，并只使用可信端点。失败时 CLI 不会自动更换密钥、计费方式或图床。

### Token Plan 本地图片支持范围

| 命令 | 已适配本地图片的模型 | 单张上限 |
| --- | --- | --- |
| [图片编辑](https://platform.qianwenai.com/docs/api-reference/image-generation/qwen-image-editing) | `qwen-image-3.0-pro`、`qwen-image-2.0-pro`、`qwen-image-2.0` | 原图 10 MB |
| [图生视频](https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation) | `wan3.0-video`、`happywan` | 万相原图 20 MB，[HappyWan](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task) 原图 30 MB |
| [视觉对话](https://platform.qianwenai.com/docs/developer-guides/multimodal/vision) | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`qwen3.7-plus`、`qwen3.6-plus`、`qwen3.6-flash` | 含前缀的编码结果 50 MB |

用 `qianwenai models capabilities happywan` 查看图片格式和上限。`token_plan_inline_image` 为 `null` 表示 CLI 未适配该型号的图片直传。Base64 编码会让体积增加约三分之一，网关还可能限制整个请求的大小。

建议使用 JPEG 或无透明通道的 PNG。万相 3.0 及其 Prime 版会在上传前拒绝带透明通道的本地 PNG。图片分辨率等限制仍由服务端判断。

套餐权限可能随账号和版本变化。可参考平台的[套餐图像模型](https://platform.qianwenai.com/docs/token-plan/best-practices/image-generation)、[套餐视频模型](https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation)和[视觉对话示例](https://platform.qianwenai.com/docs/token-plan/playbooks/token-plan-playbook-screenshot-to-code)。

## 视频生成与参考素材

**默认使用 HappyWan，生成音频、不加水印。** 万相 3.0 还默认开启提示词扩写，HappyWan 没有扩写开关。CLI 只在显式设置时发送这些开关。

```sh
# 默认使用 HappyWan，生成有声、无水印的视频
qianwenai video generate "山谷里的溪流，远处传来鸟鸣" --out valley.mp4

# 万相 3.0 竖屏视频，沿用默认的音频、水印和提示词扩写设置
qianwenai video generate "海边日落，浪花拍打礁石" --model wan3.0-video \
  --ratio 9:16 --duration 10 --resolution 1080P --out sunset.mp4
```

`video generate` 只接受下表四个型号。使用文档或网页参考时，默认切换为 `wan3.0-video`。Prime 版须显式指定。`--model` 优先于原生请求中的 `model`，CLI 会在上传前校验最终生效的型号。此限制不影响在线模型目录和已有任务查询。

| 模型 ID | 输出时长 | 分辨率 | 参考图 / 视频 / 音频 | 全部参考素材 |
| --- | --- | --- | --- | --- |
| `happywan` | 2–45 秒 | 480P、720P、1080P | 50 张 / 10 段 / 10 段 | 70 份 |
| `happywan-prime` | 2–45 秒 | 同上，另支持 4K | 50 张 / 10 段 / 10 段 | 70 份 |
| `wan3.0-video` | 2–30 秒 | 480P、720P、1080P | 10 张 / 5 段 / 5 段 | 20 份，含文档或网页 |
| `wan3.0-video-prime` | 2–30 秒 | 480P、720P、1080P | 10 张 / 5 段 / 5 段 | 20 份，含文档或网页 |

### 异步任务与下载

`video generate` 默认等待最多 900 秒，可用 `--timeout` 指定秒数。成功时返回临时视频链接，**只有指定 `--out` 才会把视频存到本地**。如果希望先拿到任务 ID，可按下面两步操作。

```sh
# 1. 提交一次，从 JSON 结果中取出 data.task_id
qianwenai video generate "云在山谷里流动" --duration 3 --resolution 480P --no-wait --format json

# 2. 把 TASK_ID 替换为上一步的实际值，稍后查询并取回文件
qianwenai task get TASK_ID --out ./results/ --format json
```

- `--no-wait` 提交成功时退出码为 0。等待超时则为 8。两种情况都可以用原任务 ID 继续查询，重复提交可能再次计费。
- `task get` 每次只查一次。查看 `data.task_status`，若仍在排队或运行，稍后再次查询。成功后默认下载到当前目录，可用 `--out` 改位置。只传 `--save-last-frame` 时仅下载尾帧。
- 任务状态为 `FAILED` 时退出码为 1，原因见 `data.code` 和 `data.message`。

### 选择素材

视频首帧用 `--first-frame`，旧脚本请替换 `video generate` 的 `--image`。原生 JSON 继续使用 `input.media` 中的 `first_frame` 和 `last_frame`。

| 想实现的效果 | 参数 | 组合规则 |
| --- | --- | --- |
| 从指定画面开始或结束 | `--first-frame`、`--last-frame` | 首尾各一张，不能与 `--ref-*` 同用。只有 HappyWan 可以单独指定尾帧。 |
| 参考人物、场景、运镜或声音 | `--ref-image`、`--ref-video`、`--ref-audio` | 同类可重复，按传入顺序从 1 编号。提示词可引用“图1”“视频1”“音频1”。 |
| 根据文档或网页生成 | `--ref-file` 或 `--ref-link` | 仅限万相 3.0，二选一，可搭配图片、视频和音频。不可编辑、延长或关闭提示词扩写。 |
| 修改或延长已有视频 | `--mode edit` 或 `--mode extend` | 需提示词与 `--ref-video`。HappyWan 延长只接收视频素材，万相可同时参考图片和音频。 |

文档支持 DOC/DOCX、XLS/XLSX、PPT/PPTX、PDF、TXT 和 MD。网页须为无需登录的公开 HTTP(S) 地址。`--ref-audio` 提供声音参考，两个系列均无单独的角色音色绑定或口型驱动参数。

```sh
# 用本地照片作为首帧
qianwenai video generate "镜头缓慢推进" --model wan3.0-video \
  --first-frame photo.jpg --duration 5 --resolution 720P --out shot.mp4

# 按首尾帧生成过渡
qianwenai video generate "从清晨渐变到日落" --model wan3.0-video-prime \
  --first-frame start.jpg --last-frame end.jpg --duration 6

# 多素材参考。--ref-audio 提供声音素材，本地视频文件需按量 Key
qianwenai video generate "图1的人物走进图2的房间，参考视频1的运镜和音频1的节奏" \
  --ref-image actor.jpg --ref-image room.jpg \
  --ref-video camera.mp4 --ref-audio music.wav --resolution 720P --no-wait

# 编辑、延长
qianwenai video generate "去掉背景中的路人" --model happywan-prime \
  --mode edit --ref-video source.mp4 --out edited.mp4
qianwenai video generate "向后延长，镜头缓慢升高" --model wan3.0-video \
  --mode extend --ref-video source.mp4

# 文档参考默认使用 wan3.0-video，省略扩写开关即可
qianwenai video generate "用三组镜头介绍产品" --ref-file brief.pdf --ref-image product.jpg
```

不指定 `--mode` 时，普通参考素材按参考生成处理，首尾帧和纯文本使用自动模式。编辑和延长默认使用自适应画幅、自动时长。

- [HappyWan](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task) 接受 `auto`、`reference`、`edit`、`extend`，对应 `parameters.reference_task_type`。编辑或延长要求 `--ratio adaptive`，编辑时长只能用 `--duration -1`。单向延长的时长指新增片段，双向延长的时长包含原片。
- [万相 3.0](https://platform.qianwenai.com/docs/developer-guides/video-generation/wan30-video) 按素材与提示词判断任务。CLI 会按需在提示词里补充“编辑视频”或“延长视频”。延长时指定的时长指包含原片的目标长度。

### 保存尾帧，衔接下一段视频

`happywan` 和 `happywan-prime` 支持 `--save-last-frame <路径>`，保存生成视频的最后一帧。它和指定输入图片的 `--last-frame` 可以同时使用。万相 3.0 及其 Prime 版不支持保存尾帧，CLI 会在上传素材前提示。

```sh
# 同时保存第一段视频和它的尾帧
qianwenai video generate "人物走向窗边" --out scene01.mp4 --save-last-frame scene01.jpg

# 用第一段的尾帧作为第二段的首帧
qianwenai video generate "人物推开窗户，镜头移向远山" --first-frame scene01.jpg --out scene02.mp4
```

只想下载尾帧时，省略 `--out` 即可。视频仍会生成并返回链接。尾帧是 JPEG 图片，支持 `.jpg`、`.jpeg`，无扩展名时自动补 `.jpg`。指定已有目录或以 `/` 结尾的路径时，文件名为 `last-frame.jpg`。

```sh
# 异步提交时先请求尾帧，记下返回的 task_id
qianwenai video generate "列车驶入车站" --model happywan-prime --save-last-frame train.jpg --no-wait

# 完成后将 TASK_ID 替换为上一步的 task_id。加上 --out train.mp4 可同时保存视频
qianwenai task get TASK_ID --save-last-frame train.jpg
```

使用 `--no-wait` 或等待超时后，CLI 不保留本地路径。查询时需再指定保存路径。提交时若未请求尾帧，`task get` 无法补生成。已请求但下载失败时，可用原任务 ID 重试下载，无需重新生成。

`--save-last-frame` 会发送 `parameters.return_last_frame: true`，本地路径不会发给服务端。省略该选项时默认不请求尾帧。若只需链接，可使用 `--request '{"parameters":{"return_last_frame":true}}'`，请勿同时传 `--save-last-frame`。在 `--format json` 下，[HappyWan 返回的尾帧链接](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/query-result) 和本地路径分别为 `data.last_frame_url`、`data.last_frame_path`。视频仍使用 `data.video_url`、`data.path`，文件保存成功才会有对应的路径。

### 本地文件与校验

[本地素材与 Token Plan](#本地素材与-token-plan) 说明了哪些输入可以直接传文件。两款 Prime 使用本地素材时，请使用有权限的按量 Key。

CLI 先检查本地素材的文件头、大小和输入组合，整批通过后才开始上传。以下限制也适用于 Prime 版。单文件上传还受服务端临时策略限制。

| 输入限制 | HappyWan | 万相 3.0 |
| --- | --- | --- |
| 每张图片 | 30 MB | 20 MB |
| 每段 MP4 / MOV | 200 MB | 100 MB |
| 每段 MP3 / WAV | 15 MB | 15 MB |
| 每份文档 | 不支持 | 100 MB |
| 单段音频或视频时长 | 2–45 秒 | 1–15 秒 |
| 音频、视频各自的总时长 | 各 ≤45 秒 | 各 ≤15 秒，输入视频总时长与指定输出时长之和 ≤30 秒 |
| 平均视频帧率 | 24–60 fps | ≥16 fps |

如果本机有支持文件描述符输入的 `ffprobe`，CLI 还会检查能读取的音视频时长、帧率和尺寸。视频每边须在 240–4096 像素之间，长短边之比不超过 8:1。远程素材和无法在本地探测的元数据由服务端校验。

用 `--request` 提供原生 `input` 时，不可同时传位置提示词、素材参数或 `--mode`。HappyWan 可用 `parameters.reference_task_type` 指定模式。万相请在提示词中写明编辑或延长，不能传该字段。用 `qianwenai models capabilities wan3.0-video-prime --format json` 可离线查看 `reference_limits`、`task_modes` 和 `flags`。

### 视频输出参数

只需指定想要更改的设置。省略开关时，CLI 不会在请求中自动写入 `audio`、`watermark` 或 `prompt_extend`，文档和网页参考也遵循这一规则。显式设置的开关或原生 JSON 字段会按指定值发送。开关后无需附加 `true` 或 `false`。

运行 `qianwenai models capabilities --output video --format json`，查看各模型的 `switch_defaults`。下表的系列限制同样适用于 Prime 版。

| 参数 | 适用模型 | 用法和限制 |
| --- | --- | --- |
| `--ratio` | 全部 | `adaptive`、`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`。HappyWan 编辑或延长只允许 `adaptive`。 |
| `--audio` / `--no-audio` | 全部 | 默认生成音频。输入参考音频仍用 `--ref-audio`。 |
| `--watermark` / `--no-watermark` | 全部 | 默认不加水印。 |
| `--prompt-extend` / `--no-prompt-extend` | 万相 3.0 | 默认开启提示词扩写。使用 `--ref-file` 或 `--ref-link` 时不能关闭。 |
| `--dynamic-range` | HappyWan | 支持 `sdr`。仅 `happywan-prime` 搭配 `--resolution 4K` 时可选 `hdr`。 |
| `--output-format` | HappyWan | 支持 `mp4`、`mov`。4K 仅支持 `mp4`。终端显示格式另用 `--format`。 |
| `--save-last-frame <路径>` | HappyWan | 下载生成视频的 JPEG 尾帧，可与 `--out` 同用。[查看连续分镜示例](#保存尾帧衔接下一段视频)。 |

`happywan-prime` 在 4K 且未提供首尾帧时还支持 `--ratio UHD` 和 `--ratio DCI`。详见 [HappyWan 接口](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task) 和 [万相 3.0 接口](https://platform.qianwenai.com/docs/api-reference/video-generation/wan30-video/create-task)。

```sh
# 改用原始提示词并添加水印，音频仍按默认设置生成
qianwenai video generate "海边日落，浪花拍打礁石" --model wan3.0-video \
  --ratio 9:16 --no-prompt-extend --watermark --out sunset-preview.mp4

# 4K HDR 输出
qianwenai video generate "极光照亮雪山" --model happywan-prime \
  --resolution 4K --ratio 16:9 --dynamic-range hdr --output-format mp4 --out aurora.mp4

# 静音 MOV 视频，终端以 JSON 输出结果
qianwenai video generate "镜头掠过湖面" \
  --no-audio --output-format mov --out lake.mov --format json
```

- 视频的 `--duration` 单位为秒，`--resolution` 支持的档位取决于模型。四款模型均可用 `--duration -1` 由模型决定时长。只有 `happywan-prime` 支持 `--resolution 4K`。
- 快捷参数可与 `--request` 中的其他参数共用，如 `--model happywan --ratio 9:16 --request '{"parameters":{"return_last_frame":true}}'`。快捷参数与原生 `parameters` 重复设置同一输出字段会返回 `PARAM_LAYER_CONFLICT`，例如同时使用 `--no-audio` 和 `parameters.audio`。不要同时传位置提示词和原生 `input`。
- `video generate` 和 `task get` 在 JSON 的 `meta.usage` 中保留服务端用量，兼容旧版 `output.usage`，重名字段优先采用顶层值。文本输出按实际返回值显示输入、输出、总时长及画面信息。平台未返回用量时不会估算。

## Agent 技能套件

15 个中文技能统一维护在仓库根目录 [`skills/`](./skills/)。每个技能都有独立的 `SKILL.md`。CLI 和 npm 包直接从这里读取。克隆仓库、构建 CLI 或运行 `skills list` 均不会将技能安装到本地 Agent。

| 内置包 | 成员 | 适用场景 |
| --- | --- | --- |
| `qianwenai-forge-pack` | 12 个 | 选模、文本、视觉、生图、视频、语音合成与转写、音乐、3D、任务查询、文档检索和鉴权 |
| `qianwenai-pack` | 全部 15 个 | Forge 全部能力，另含用量账单、支付和云部署 |

### 按需安装到其他项目

用 `qianwenai skills list --format json` 查看内置技能。要让 Agent 加载技能，请将下面的 `project` 替换为目标项目的绝对路径。安装内置技能无需登录、API Key 或访问技能市场。

```sh
project="/absolute/path/to/your-project"
skills_dir="$project/.agents/skills"
mkdir -p "$skills_dir"
qianwenai skills pack-install qianwenai-pack --dir "$skills_dir" --format json
```

如果只需要 Forge 包或单个技能，保留上面的目录设置，改用以下任一条安装命令。单独安装时可将示例中的技能名替换为下表任意一项。

```sh
qianwenai skills pack-install qianwenai-forge-pack --dir "$skills_dir" --format json
qianwenai skills install @qianwenai-cli/qianwenai-video-generation --dir "$skills_dir" --format json
```

安装后在目标项目新开会话。若 Agent 不读取 `.agents/skills/`，将 `--dir` 改为其实际加载目录。跨项目使用时确保 Agent 能找到 CLI。安装命令沿用[千问 SkillsHub 指南](https://www.qianwenai.com/hub/install/skillshub.md)的目录约定，`--dir` 须已存在且可写。内置包和 `@qianwenai-cli/` 名称由本项目在本地解析，单个技能也可使用下表中的短名。原有 `skills search`、`@qianwen-ai/...` 和 `qianwen-forge-pack` 仍访问官方市场。

内置技能版本跟随 CLI。重复安装会跳过相同文件，升级时重新运行原安装命令即可。检测到本地修改、其他来源占用或更高版本时保留原目录。整包按技能逐个安装，遇到部分失败请查看 `overallStatus`、`summary` 和 `items[].error`，处理冲突后可再次执行。

### 技能与示例

向加载了技能的 Agent 描述需求即可。点击技能名可查看完整说明和 CLI 命令。前 12 个技能包含在两个包中，最后 3 个仅在完整版中提供。

| 技能 | 用途 | 触发示例 |
| --- | --- | --- |
| [qianwenai-model-selector](./skills/qianwenai-model-selector/SKILL.md) | 比较模型能力、参数和价格 | 哪些千问视频模型支持竖屏、首尾帧和 4K？先不生成。 |
| [qianwenai-text](./skills/qianwenai-text/SKILL.md) | 文本问答、写作、摘要和翻译 | 用千问把这段会议记录整理成行动清单。 |
| [qianwenai-vision](./skills/qianwenai-vision/SKILL.md) | 识别图片文字、表格和视频画面 | 用千问把截图里的表格转为 CSV，标出看不清的格子。 |
| [qianwenai-image-generation](./skills/qianwenai-image-generation/SKILL.md) | Qwen Image 生图与编辑 | 用 Qwen Image 保留人物，换成夜景背景。 |
| [qianwenai-video-generation](./skills/qianwenai-video-generation/SKILL.md) | 生成、编辑、延长视频和衔接分镜 | 用 HappyWan 生成两个分镜，把第一段尾帧用作下一段首帧。 |
| [qianwenai-audio-tts](./skills/qianwenai-audio-tts/SKILL.md) | 把文字合成为语音 | 用千问把这段文案合成为旁白。 |
| [qianwenai-audio-asr](./skills/qianwenai-audio-asr/SKILL.md) | 将录音文件或音频链接转成文字 | 用千问把 `meeting.wav` 转成中文逐字稿，保留原话。 |
| [qianwenai-music-generation](./skills/qianwenai-music-generation/SKILL.md) | 用 Fun-Music 生成配乐、纯器乐或歌曲 | 用 Fun-Music 给旅行短片做一段木吉他配乐，不要人声。 |
| [qianwenai-3d-generation](./skills/qianwenai-3d-generation/SKILL.md) | 从文字或单张图片生成 3D 模型 | 用 Tripo 把这张花瓶照片做成 3D 模型，纹理要精细。 |
| [qianwenai-task](./skills/qianwenai-task/SKILL.md) | 按已有任务 ID 查进度、取回文件或转写结果 | 刚才的视频等超时了，用原任务 ID 下载到 `results/`，不要重新生成。 |
| [qianwenai-docs](./skills/qianwenai-docs/SKILL.md) | 检索平台文档，核对 API 字段和用法 | 查千问文档中 HappyWan 返回尾帧的参数和结果字段，附原文链接。 |
| [qianwenai-ops-auth](./skills/qianwenai-ops-auth/SKILL.md) | 登录、配置密钥和排查权限 | 已网页登录，为什么生图仍提示 401？ |
| [qianwenai-usage](./skills/qianwenai-usage/SKILL.md) | 查询用量、账单、额度和订阅 | 查本月按量用量和费用最高的模型。 |
| [qianwenai-payment](./skills/qianwenai-payment/SKILL.md) | 查询余额、充值或购买套餐 | 查可用余额和个人版月价，只询价。 |
| [qianwenai-cloud-deploy](./skills/qianwenai-cloud-deploy/SKILL.md) | 检查发布包，规划和执行阿里云部署 | 离线检查应用 ZIP，给出阿里云部署方案和回退步骤。 |

安装技能不会发起推理、充值、购买或部署。支付技能把查询、预览和确认下单分开。云部署技能可用 Python 3.9+ 在本地检查应用 ZIP，实际发布需获授权的阿里云账号、`aliyun` CLI 3.x、`ossutil` 2.x 及项目对应的资源编排模板或更新命令。`qianwenai` 本身没有 `deploy` 子命令。

## 命令导航

| 功能 | 命令组 |
| --- | --- |
| 模型、资料和技能 | `models`、`docs`、`skills` |
| 模型推理 | `chat`、`image`、`video`、`audio`、`model3d`、`music`、`task` |
| 身份和管理 | `auth`、`workspace`、`usage`、`billing`、`subscription`、`benefit` |
| 工单、活动和扩展 | `support`、`yunqi`、`api`、`plugin` |
| 本地工具 | `config`、`doctor`、`completion`、`version`、`update` |

每级命令都可加 `--help`，例如 `qianwenai video generate --help`。默认配置目录为 `~/.qianwenai/`。管理凭证优先写入系统钥匙串的 `qianwenai-cli` 服务，不可用时默认使用加密文件。与官方工具共用 API Key 环境变量，各自保存管理登录态。

### 脚本和输出

- 默认在交互终端显示表格，重定向或使用管道时输出 JSON。脚本可显式指定 `--format json`。用 `qianwenai config set output.format json` 设置默认值，`qianwenai config unset output.format` 恢复自动选择。
- 交互终端的 `chat create` 默认流式响应。`--stream --format json` 逐行输出 JSON。需要单个 JSON 对象时，省略 `--stream` 并将标准输出重定向到文件。
- `--quiet` 抑制输出，适合只检查退出码的场景。需要判断登录态或异步任务状态时，请读取对应的 JSON 字段。

按量账单会先收集查询范围内的数据再分页。账单条目很多时，建议用 `--from` 和 `--to` 缩小时间范围。

充值、购买、修改用完即停、工单和活动订阅会改变线上状态。`api call` 只向固定的平台网关发送一次请求，后端决定可访问范围，操作可能写入数据且没有二次确认。网络中断后应先查询执行结果。

## 常见问题

| 现象 | 如何处理 |
| --- | --- |
| `qianwenai: command not found` | 在仓库根目录用 `node dist/bin/qianwenai.js --version` 检查构建。能显示版本时执行 `npm link`，并确认 npm 的全局命令目录在 `PATH` 中。 |
| 已登录，推理仍提示 `AUTH_REQUIRED` 或 401 | 网页登录只用于管理命令。检查当前进程是否有推理 Key，尤其注意优先级更高的 `QIANWEN_API_KEY` 和自定义端点。 |
| 能看到模型，但调用提示 `AccessDenied` | 核对业务空间、套餐、模型开通状态和 Key 权限。[Tripo 3D](https://platform.qianwenai.com/docs/api-reference/3d-generation/create-task) 和 [Fun-Music](https://platform.qianwenai.com/docs/api-reference/music-generation/fun-music) 还可能需要单独开通。 |
| `LOCAL_UPLOAD_UNSUPPORTED` | 对照[本地素材支持范围](#本地素材与-token-plan)检查模型、密钥和文件类型。如果模型支持 URL，可改用它能访问的 HTTPS 链接。 |
| 视频等待超时或没找到文件 | 用原任务 ID [查询并下载](#异步任务与下载)，无需重新生成。 |

需要进一步排查时可运行 `qianwenai doctor`。向 [GitHub Issues](https://github.com/cillins/qianwenai-cli/issues) 反馈时，请附 CLI 和 Node.js 版本、操作系统、脱敏命令与错误码。不要粘贴密钥、登录凭证、账单或带签名的临时链接。

## 扩展与维护

在新目录试写一个本地插件。

```sh
qianwenai plugin init ./hello-demo
qianwenai plugin validate ./hello-demo
qianwenai plugin install ./hello-demo
qianwenai hello-demo hello Alice --format json
qianwenai plugin uninstall hello-demo
```

只安装可信插件。插件和 CLI 在同一进程运行，能够访问凭证。修改本地源码后需重新安装。npm 插件仅支持官方命名空间。默认技能命令随客户端内置，可离线查看帮助，不单独列入已安装插件。显式安装官方 SkillsHub 插件后由它接管，卸载后恢复内置命令。

改动源码后用 `npm run build` 重建，或用 `npm run dev` 监听改动。新增内置命令时，在 `src/commands/` 编写命令，业务逻辑放入 `src/services/`，在 `src/cli.ts` 注册。网络调用共用 `src/api/` 的适配器。补全配置在 `src/repl/` 和 `src/commands/completion.ts`。

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run check:commands
npm run check:smoke
npm run check:skills

# 可选，联网核对上游文档
npm run check:upstream

# 构建本地 npm 安装包
npm pack
```

`check:skills` 在隔离目录禁用外网，校验内置技能的单项安装、整包安装、重复执行和冲突保护。`check:commands` 从构建产物读取帮助，离线核对官方基线的 64 个命令、258 项参数和本项目的扩展与改名，视频首帧按 `--first-frame` 检查。`check:smoke` 使用模拟网关验证构建产物的上传、生成、用量和离线查询等流程。单独运行 `npm run check:video` 可验证视频参考输入、模式切换与错误处理。`check:upstream` 在线读取官方文档，输出与 `scripts/cli-coverage.txt` 的语法差异，不执行下载内容。核对语义和测试后再更新清单。

版本号由本项目单独维护。`update` 和 `version --check` 查询 npm 上的 `qianwenai-cli`，不会自动安装。未查到版本时按无可用更新处理。云栖活动、账号权益、套餐及其他线上能力依赖平台开放情况。命令和参数检查无法验证真实账号权限、价格或业务结果。

### 发布维护

推送与版本匹配的 `v*` 标签会触发 GitHub Releases 和 npm 自动发布。手动运行工作流只演练，不发布。首次授权、校验与失败恢复见[发布指南](https://github.com/cillins/qianwenai-cli/blob/main/docs/releasing.md)。

## 许可与来源

项目采用 [Apache-2.0](./LICENSE) 许可。基于 [QianWen CLI 1.10.0 源码](https://github.com/MaaSOpenSourcePlatform/qianwen-cli/tree/054b874c985021ab4424dcf2d7e01c28aa99ad23)开发，以[官方 CLI 文档](https://platform.qianwenai.com/docs/api-reference/preparation/cli) 1.13.0 为兼容基线，参考 `@qianwenai/qianwen-cli` 1.15.0 补充权益和用量功能。上游版本和本项目版本独立，来源与改动见 [NOTICE](./NOTICE)。
