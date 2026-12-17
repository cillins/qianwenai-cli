# qianwenai-cli

独立维护的千问 AI 平台命令行客户端。基于 Apache-2.0 授权的 QianWen CLI 1.10.0 源码开发，以[官方 CLI 文档](https://platform.qianwenai.com/docs/api-reference/preparation/cli) 1.13.0 为兼容基线，并参考 npm 1.15.0 补充权益和用量功能。来源和改动见 [NOTICE](./NOTICE)。

## 安装与运行

需要 Node.js 20.19 或更高版本。正式版发布到 npm 后，可使用 `npm install -g qianwenai-cli` 安装。仓库成员也可以从 [GitHub Releases](https://github.com/cillins/qianwenai-cli/releases) 下载指定版本的 `.tgz`，校验后用 `npm install -g ./qianwenai-cli-0.9.0.tgz` 安装，文件名按实际版本替换。

从源码运行时，第一次在项目目录执行以下命令。

```sh
npm ci
npm start -- --help
npm start -- docs search "图像生成" --limit 3 --format json
```

`npm ci` 会自动构建。改动源码后用 `npm run build` 重建，或用 `npm run dev` 监听改动。不带参数执行 `npm start` 进入交互模式，用 Tab 补全，输入 `exit` 退出。

直接运行 `./dist/bin/qianwenai.js` 可以避免 npm 的日志混入标准输出。需要在任意目录使用时，可在项目根目录执行 `npm link`，注册 `qianwenai` 和 `qianwenai-cli` 两个入口。下面的示例使用短命令。原有 `qianwen` 可继续独立使用。

## Agent 技能套件

从 v0.9.0 起，10 个中文技能的源文件统一维护在仓库根目录 [`skills/`](./skills/)。每个技能有独立的 `SKILL.md` 和所需的辅助文件。CLI 和 npm 包直接从这里读取。克隆仓库、构建 CLI 或运行 `skills list` 均不会将技能安装到本地 Agent。

| 内置包 | 成员 | 适用场景 |
| --- | --- | --- |
| `qianwenai-forge-pack` | 7 个 | 选模、文本、视觉、生图、视频、语音合成和鉴权 |
| `qianwenai-pack` | 全部 10 个 | Forge 全部能力，另含用量账单、支付和云部署 |

### 按需安装到其他项目

在仓库内执行 `node dist/bin/qianwenai.js skills list --format json` 即可查看内置技能。只有希望某个 Agent 加载技能时，才需要按以下示例安装。将 `project` 改为目标项目的绝对路径。安装不需要登录、推理密钥或访问技能市场。

```sh
cli="$PWD/dist/bin/qianwenai.js"
project="/absolute/path/to/your-project"
skills_dir="$project/.agents/skills"
mkdir -p "$skills_dir"
node "$cli" skills pack-install qianwenai-pack --dir "$skills_dir" --format json
```

只需部分技能时，改用以下任一条。已在 PATH 中安装 CLI 的用户也可直接用 `qianwenai` 替换 `node "$cli"`。

```sh
node "$cli" skills pack-install qianwenai-forge-pack --dir "$skills_dir" --format json
node "$cli" skills install @qianwenai-cli/qianwenai-video-generation --dir "$skills_dir" --format json
```

安装后在目标项目新开会话。若 Agent 不读取 `.agents/skills/`，将 `--dir` 改为其实际加载目录。跨项目使用时确保 Agent 能找到 CLI。安装命令沿用[千问 SkillsHub 指南](https://www.qianwenai.com/hub/install/skillshub.md)的目录约定，`--dir` 须已存在且可写。内置包和 `@qianwenai-cli/` 名称由本项目在本地解析，单个技能也可使用下表中的短名。原有 `skills search`、`@qianwen-ai/...` 和 `qianwen-forge-pack` 仍访问官方市场。

内置技能版本跟随 CLI。重复安装会跳过相同文件，升级时重新运行原安装命令即可。检测到本地修改、其他来源占用或更高版本时保留原目录。整包按技能逐个安装，遇到部分失败请查看 `overallStatus`、`summary` 和 `items[].error`，处理冲突后可再次执行。

### 技能与示例

| 技能 | 可以这样说 |
| --- | --- |
| [qianwenai-model-selector](./skills/qianwenai-model-selector/SKILL.md) | 比较支持竖屏、首尾帧和 4K 的千问视频模型，先不生成。 |
| [qianwenai-text](./skills/qianwenai-text/SKILL.md) | 用千问把这段会议记录整理成行动清单。 |
| [qianwenai-vision](./skills/qianwenai-vision/SKILL.md) | 用千问把截图里的表格转为 CSV，标出看不清的格子。 |
| [qianwenai-image-generation](./skills/qianwenai-image-generation/SKILL.md) | 用 Qwen Image 保留人物，换成夜景背景。 |
| [qianwenai-video-generation](./skills/qianwenai-video-generation/SKILL.md) | 用 HappyWan 做两个连续分镜，保存第一段尾帧作为下一段首帧。 |
| [qianwenai-audio-tts](./skills/qianwenai-audio-tts/SKILL.md) | 用千问把这段文案合成为旁白。 |
| [qianwenai-ops-auth](./skills/qianwenai-ops-auth/SKILL.md) | 已网页登录，为什么生图仍提示 401？ |
| [qianwenai-usage](./skills/qianwenai-usage/SKILL.md) | 查本月按量用量和费用最高的模型。 |
| [qianwenai-payment](./skills/qianwenai-payment/SKILL.md) | 查可用余额和个人版月价，只询价。 |
| [qianwenai-cloud-deploy](./skills/qianwenai-cloud-deploy/SKILL.md) | 离线检查应用 ZIP，给出阿里云部署方案和回退步骤。 |

安装技能不会发起推理、充值、购买或部署。支付技能把查询、预览和确认下单分开。云部署技能可用 Python 3.9+ 在本地检查应用 ZIP，实际发布需获授权的阿里云账号、`aliyun` CLI 3.x、`ossutil` 2.x 及项目对应的资源编排模板或更新命令。`qianwenai` 本身没有 `deploy` 子命令。

## 查看生图和视频模型能力

从 0.2.0 起，`models capabilities` 可离线查询 CLI 适配的型号和参数，无需登录、密钥或推理调用。列表中的星号表示默认型号。按 ID 查询可区分文生图和编辑预设，查看视频时长、分辨率和限制。JSON 的 `source` 为 `local`，`account_checked` 为 `false`。本地表不反映账号权限或服务端上下架情况。需要在线模型目录和价格时使用 `models list` 和 `models info`。

```sh
qianwenai models capabilities
qianwenai models capabilities --output image
qianwenai models capabilities --output video
qianwenai models capabilities qwen-image-3.0-pro
qianwenai models capabilities --model happywan --format json
```

## 凭证和示例

文档和技能搜索可匿名使用。管理命令使用网页登录，模型推理单独使用 API Key。

```sh
qianwenai docs view /docs/api-reference/preparation/cli
qianwenai skills search image --limit 5
qianwenai auth login
qianwenai auth status --format json
qianwenai models list --input image --output text
qianwenai workspace list
qianwenai usage summary --period month
qianwenai billing overview
qianwenai benefit free-tier
qianwenai subscription tokenplan status
```

在无交互终端中，先运行 `qianwenai auth login --init-only --format json`，按照提示完成浏览器授权，再运行 `qianwenai auth login --complete --timeout 180`。脚本应读取 `auth status` 返回的 `authenticated`。未登录也会正常退出。

推理密钥可在[平台控制台](https://platform.qianwenai.com/home/api-keys)创建。推荐在运行环境设置 `QIANWEN_API_KEY` 或 `DASHSCOPE_API_KEY`。显式 `--api-key` 的优先级最高，但命令行参数可能进入历史记录。以下调用可能消耗额度或产生费用。

```sh
qianwenai chat create "用一句话解释向量检索" --stream
qianwenai chat create --request @request.json --format json
qianwenai image generate "清晨的杭州西湖" --model qwen-image-3.0-pro --size 2K --n 1 --out ./results/
qianwenai image generate "把天空换成晚霞" --image ./photo.png --size 2K --out ./results/
qianwenai video generate "云在山谷里流动" --duration 3 --resolution 480P --no-wait
qianwenai task get TASK_ID --out ./results/
qianwenai video generate "镜头缓慢推进" --model wan3.0-video --first-frame ./photo.png --duration 5 --resolution 720P --out ./results/
qianwenai audio transcribe ./meeting.wav
qianwenai audio speech "欢迎使用千问" --out ./results/
qianwenai model3d generate "一把木椅" --no-wait
qianwenai music generate "轻快的器乐小曲" --out ./results/
```

`--request` 支持 JSON 对象、`@文件` 和 `-`（标准输入）。CLI 不会自动读取 JSON 内的本地素材路径。视频请求会拒绝这些路径，请使用下列显式参数。

### 本地图片与 Token Plan

图片编辑和视觉对话使用 `--image`，视频生成使用 `--first-frame`、`--last-frame` 或 `--ref-image`。CLI 按生效的推理密钥自动选择传输方式。密钥优先级从高到低为 `--api-key`、`QIANWEN_API_KEY`、`DASHSCOPE_API_KEY`、全局配置 `model.api_key`。失败不会自动更换密钥或计费方式。HTTP/HTTPS 图片链接原样传给模型。

- 按量付费密钥（`sk-ws-` 或早期普通 `sk-`）沿用[官方 CLI](https://platform.qianwenai.com/docs/api-reference/preparation/cli) 的临时 OSS 上传流程，再将 `oss://` 地址传给模型。
- Token Plan 密钥（`sk-sp-`）无法申请临时 OSS 上传凭证。下列模型支持本地图片直传。图片在本机编码为 Base64 Data URL，随推理请求发送到所选端点，无需图床。默认使用千问的 `https://token-plan.maas.qianwenaiapi.com`，显式端点配置优先。图片内容会离开本机，请只使用可信端点。

| 命令 | 已适配本地图片的模型 | 单张上限 |
| --- | --- | --- |
| [图片编辑](https://platform.qianwenai.com/docs/api-reference/image-generation/qwen-image-editing) | `qwen-image-3.0-pro`、`qwen-image-2.0-pro`、`qwen-image-2.0` | 原图 10 MB |
| [图生视频](https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation) | `wan3.0-video`、`happywan` | 万相原图 20 MB，[HappyWan](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task) 原图 30 MB |
| [视觉对话](https://platform.qianwenai.com/docs/developer-guides/multimodal/vision) | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`qwen3.7-plus`、`qwen3.6-plus`、`qwen3.6-flash` | 含前缀的编码结果 50 MB |

使用 `qianwenai models capabilities happywan` 等命令查看图片编辑或图生视频的直传格式和上限。JSON 中的 `token_plan_inline_image` 为 `null` 表示 CLI 尚未适配该型号。建议使用 JPEG 或不透明 PNG。CLI 校验文件头和大小，分辨率、透明通道、套餐权限、网关请求体大小等仍由服务端判断。Base64 使传输体积增加约三分之一。如果服务拒绝直传，可改用模型能访问的 HTTPS 图片链接。Token Plan 的本地音视频文件与 3D 输入仍不支持临时上传。

适配清单来自[套餐图像模型](https://platform.qianwenai.com/docs/token-plan/best-practices/image-generation)、[套餐视频模型](https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation)和[视觉对话示例](https://platform.qianwenai.com/docs/token-plan/playbooks/token-plan-playbook-screenshot-to-code)。其中千问图像 2.0 两款和 `qwen3.6-plus` 需要团队版。实际可用范围以当前套餐为准。

### 图片生成与编辑

从 0.6.0 起，`image generate` 仅支持 Qwen Image 系列。文生图和图片编辑默认使用 `qwen-image-3.0-pro`。`--model` 和 `--request` 中的 `model` 都会在上传和推理前校验。旧脚本如指定其他系列，请修改型号或省略型号使用默认值。在线模型目录和历史任务查询不受影响。

| 版本 | 文生图和编辑可用的型号 |
| --- | --- |
| 3.0 | `qwen-image-3.0-pro`、`qwen-image-3.0` |
| 2.1 | `qwen-image-2.1-pro`、`qwen-image-2.1-turbo` |
| 2.0 | `qwen-image-2.0-pro`、`qwen-image-2.0` |

另可显式指定 4 个 2.0 快照版本，分别为 `qwen-image-2.0-pro-2026-06-22`、`qwen-image-2.0-pro-2026-04-22`、`qwen-image-2.0-pro-2026-03-03` 和 `qwen-image-2.0-2026-03-03`。快照不列入默认补全和列表，可按完整 ID 查询能力。

- 传入文字提示生成图片。使用 `--image` 加一张本地图片或 URL 进行编辑。多图编辑使用原生 `--request`，在 `input.messages` 中传可访问的图片 URL。
- `--size` 支持 `1K`、`2K` 或引号包裹的宽高（例如 `'1536*1024'`）。两个预设分别对应 1024 和 2048 像素的正方形。`--n` 支持 1–6 张。
- Qwen Image 同步返回图片。为兼容已有脚本，命令仍接受 `--no-wait`，传入后同样会等待结果。

### 视频生成与参考素材

**从 v0.7.1 起，默认生成音频、不加水印。** 万相 3.0 还默认开启提示词扩写。HappyWan 没有扩写开关。使用这些默认设置时，省略对应的开关即可。

```sh
# 默认使用 HappyWan，生成有声、无水印的视频
qianwenai video generate "山谷里的溪流，远处传来鸟鸣" --out valley.mp4

# 万相 3.0 竖屏视频，沿用默认的音频、水印和提示词扩写设置
qianwenai video generate "海边日落，浪花拍打礁石" --model wan3.0-video \
  --ratio 9:16 --duration 10 --resolution 1080P --out sunset.mp4
```

`video generate` 只接受下表四个模型 ID，包括 `--request` 中的 `model`。使用文档或网页参考时，默认模型切换为 `wan3.0-video`。Prime 版须显式指定。其他型号会在上传前被拒绝。在线模型目录和已有任务查询不受影响。

| 模型 ID | 输出时长 | 分辨率 | 参考图 / 视频 / 音频 | 全部参考素材 |
| --- | --- | --- | --- | --- |
| `happywan` | 2–45 秒 | 480P、720P、1080P | 50 张 / 10 段 / 10 段 | 70 份 |
| `happywan-prime` | 2–45 秒 | 同上，另支持 4K | 50 张 / 10 段 / 10 段 | 70 份 |
| `wan3.0-video` | 2–30 秒 | 480P、720P、1080P | 10 张 / 5 段 / 5 段 | 20 份，含文档或网页 |
| `wan3.0-video-prime` | 2–30 秒 | 480P、720P、1080P | 10 张 / 5 段 / 5 段 | 20 份，含文档或网页 |

#### 选择素材

从 v0.5.0 起，视频首帧参数改为 `--first-frame`。旧脚本请替换 `video generate` 中的 `--image`。原生 JSON 请求继续使用 `input.media` 中的 `first_frame` 和 `last_frame`。

- **首尾帧**用 `--first-frame` 指定首帧、`--last-frame` 指定尾帧，各最多一张。HappyWan 支持单独尾帧。万相 3.0 的尾帧必须配合首帧。首尾帧不能与 `--ref-*` 同用。
- **多素材参考**用 `--ref-image`、`--ref-video`、`--ref-audio`，每个参数可重复。每类素材按传入顺序从 1 编号，提示词可引用“图1”“视频1”“音频1”。音频用于声音参考，这两个系列均无单独的角色音色绑定或口型驱动参数。
- **文档或网页**仅限万相 3.0 系列。`--ref-file` 和 `--ref-link` 二选一，可与参考图片、视频和音频组合。文档支持 DOC/DOCX、XLS/XLSX、PPT/PPTX、PDF、TXT 和 MD。网页须为无需登录的公开 HTTP(S) 地址。此类任务使用万相默认开启的提示词扩写，不能关闭。
- **视频编辑和延长**用 `--mode edit` 或 `--mode extend`，均需提示词与 `--ref-video`。默认使用自适应画幅、自动时长。HappyWan 编辑要求 `ratio=adaptive` 和 `duration=-1`，延长只接收视频素材且画幅必须为自适应。万相 3.0 编辑或延长可同时参考图片和音频。

```sh
# 按首尾帧生成过渡
qianwenai video generate "从清晨渐变到日落" --model wan3.0-video-prime \
  --first-frame start.jpg --last-frame end.jpg --duration 6

# 多素材参考。--ref-audio 提供声音素材，使用本地视频需按量 Key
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

不指定 `--mode` 时普通参考素材按参考生成处理，首尾帧和纯文本使用自动模式。[HappyWan](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task) 接受 `auto`、`reference`、`edit`、`extend`，对应 `parameters.reference_task_type`。单向延长的时长指新增片段，双向延长的时长包含原片。[万相 3.0](https://platform.qianwenai.com/docs/developer-guides/video-generation/wan30-video) 按素材与提示词判断任务。CLI 会在需要时为编辑、延长提示词加上“编辑视频”或“延长视频”，不会发送 HappyWan 的类型字段。万相延长时指定的时长指包含原片的目标长度。

#### 保存尾帧，衔接下一段视频

从 v0.8.0 起，`happywan` 和 `happywan-prime` 支持 `--save-last-frame <路径>`，保存生成视频的最后一帧。它和指定输入图片的 `--last-frame` 可以同时使用。万相 3.0 及其 Prime 版不支持保存尾帧，CLI 会在上传素材前提示。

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

#### 本地文件与校验

按量 Key 自动将本地参考图片、视频、音频和万相文档上传至临时 OSS。Token Plan 支持 `happywan` 直传图片和 MP3/WAV、`wan3.0-video` 直传图片。其他本地素材请使用服务端可访问的 HTTPS 地址。两款 Prime 未列入[套餐视频模型清单](https://platform.qianwenai.com/docs/token-plan/best-practices/video-generation)，建议使用有权限的按量 Key。不会自动改用其他模型、密钥或第三方图床。

- 所有本地素材先检查文件头、大小和输入组合，整批通过后才开始上传。HappyWan 每张图 ≤30 MB、每段 MP4/MOV ≤200 MB。万相每张图 ≤20 MB、每段 MP4/MOV ≤100 MB、每份文档 ≤100 MB。两系列每段 MP3/WAV ≤15 MB。上传单文件仍受服务端临时策略限制。
- 如果本机有支持文件描述符输入的 `ffprobe`，还会检查可读取的本地音视频时长、视频帧率和尺寸等信息。HappyWan 输入音频和视频各自合计 ≤45 秒，万相 3.0 各自合计 ≤15 秒，且输入视频与指定输出时长之和 ≤30 秒。远程素材、未安装探测工具或无法解析的元数据由服务端校验。图片分辨率等仍以服务端结果为准。
- `--request` 提供原生 `input` 时，提示词、素材和任务模式也应写入原生请求，不可同时传位置提示词、素材参数或 `--mode`。CLI 检查模型、素材组合及主要参数，不读取 JSON 里的本地路径。用 `qianwenai models capabilities wan3.0-video-prime --format json` 可离线查看 `reference_limits`、`task_modes` 和 `flags`。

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
- 快捷参数可与 `--request` 中的其他参数共用，如 `--model happywan --ratio 9:16 --request '{"parameters":{"return_last_frame":true}}'`。同一字段重复设置会返回 `PARAM_LAYER_CONFLICT`，例如同时使用 `--no-audio` 和 `parameters.audio`。不要同时传位置提示词和原生 `input`。
- `video generate` 和 `task get` 在 JSON 的 `meta.usage` 中保留服务端用量，兼容旧版 `output.usage`，重名字段优先采用顶层值。文本输出按实际返回值显示输入、输出、总时长及画面信息。平台未返回用量时不会估算。

异步命令使用 `--no-wait` 后，`PENDING` 仅表示任务已提交。用 `task get TASK_ID --out ./results/ --format json` 查看同一任务的 `data.task_status`。成功时默认下载媒体文件到当前目录，指定 `--out` 可更改保存路径。单独传 `--save-last-frame` 时只下载尾帧。任务失败时命令退出码为 1，错误原因在 `data.code` 和 `data.message` 中。排查时优先查询原任务，重新提交生成请求可能再次计费。

[Tripo 3D](https://platform.qianwenai.com/docs/api-reference/3d-generation/create-task) 需要在[模型市场](https://www.qianwenai.com/models)开通对应模型。[Fun-Music](https://platform.qianwenai.com/docs/api-reference/music-generation/fun-music) 需要邀测权限。遇到 `AccessDenied` 时请核对模型权限、业务空间和 API Key 的访问范围。

## 命令导航

| 功能 | 命令组 |
| --- | --- |
| 模型、资料和技能 | `models`、`docs`、`skills` |
| 模型推理 | `chat`、`image`、`video`、`audio`、`model3d`、`music`、`task` |
| 身份和管理 | `auth`、`workspace`、`usage`、`billing`、`subscription`、`benefit` |
| 工单、活动和扩展 | `support`、`yunqi`、`api`、`plugin` |
| 本地工具 | `config`、`doctor`、`completion`、`version`、`update` |

每级命令都可以加 `--help`。通过 `--format json` 获取结构化输出，流式对话按行输出 JSON。`--quiet` 仅保留退出码。默认配置保存在 `~/.qianwenai/`，管理凭证优先写入系统钥匙串的 `qianwenai-cli` 服务，不可用时默认使用加密文件。与官方工具共用 API Key 环境变量，各自保存管理登录态。

按量账单会先收集查询范围内的数据再分页。账单条目很多时，建议用 `--from` 和 `--to` 缩小时间范围。

充值、购买、修改用完即停、工单和活动订阅会改变线上状态。`api call` 只向固定的平台网关发送一次请求，后端决定可访问范围，操作可能写入数据且没有二次确认。网络中断后应先查询执行结果。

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

新增内置命令时，在 `src/commands/` 编写命令，业务逻辑放入 `src/services/`，在 `src/cli.ts` 注册。网络调用共用 `src/api/` 的适配器。补全配置在 `src/repl/` 和 `src/commands/completion.ts`。

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run check:commands
npm run check:smoke
npm run check:skills
npm run check:upstream
npm pack
```

`check:skills` 在隔离目录禁用外网，校验内置技能的单项安装、整包安装、重复执行和冲突保护。`check:commands` 从构建产物读取帮助，离线核对官方基线的 64 个命令、258 项参数和本项目的扩展与改名，视频首帧按 `--first-frame` 检查。`check:smoke` 使用模拟网关验证构建产物的上传、生成、用量和离线查询等流程。单独运行 `npm run check:video` 可验证视频参考输入、模式切换与错误处理。`check:upstream` 在线读取官方文档，输出与 `scripts/cli-coverage.txt` 的语法差异，不执行下载内容。核对语义和测试后再更新清单。

版本号由本项目单独维护。`update` 和 `version --check` 查询 npm 上的 `qianwenai-cli`，不会自动安装。未查到版本时按无可用更新处理。云栖活动、账号权益、套餐及其他线上能力依赖平台开放情况。命令和参数检查无法验证真实账号权限、价格或业务结果。

### 发布维护

推送与版本匹配的 `v*` 标签会触发 GitHub Releases 和 npm 自动发布。手动运行工作流只演练，不发布。首次授权、校验与失败恢复见[发布指南](https://github.com/cillins/qianwenai-cli/blob/main/docs/releasing.md)。
