# qianwenai-cli

`qianwenai` 是社区独立维护的千问 AI 平台命令行工具。你可以直接在终端里调用模型，也可以把这些命令用在脚本和 AI Agent 中。

- **对话与语音**　用 Qwen 回答问题、提取截图中的表格，把录音转成文字，或为文案合成旁白。
- **RAG 知识库**　创建文档、表格、图片或音视频知识库，按文件或类目导入，管理切片，检索原文和出处，查看检索流量和索引存储用量。
- **记忆库**　按用户保存和检索跨会话偏好，从指定对话提取事实记忆和用户画像，管理画像模板。
- **托管智能体（Managed Agent）**　管理智能体和沙箱环境，运行会话、审批工具调用、下载产物，查看部署和用量。
- **图片与视频**　用 Qwen Image 3.5 生图或编辑图片，用万相 3.0 或 HappyWan 生成、编辑或延长视频。支持本地素材、首尾帧和多素材参考。
- **音乐**　用 HappyShrimp 2.0 根据描述或歌词创作歌曲，也可以上传参考音频翻唱、编辑指定片段，保存 MP3 或 WAV。
- **3D 模型**　用 Tripo 从文字或单张图片生成 GLB 模型，下载模型和预览图。
- **模型与用量**　离线查看生图和视频模型支持的参数，登录后查询在线模型目录、用量、余额和账单。
- **脚本与 Agent**　用 JSON 读取结果，按任务 ID 取回生成文件。完整版提供 [18 个中文技能](#agent-技能套件)，Forge 版包含其中 **15 个**。所有技能均可单独安装。

[一句话初始化](#一句话初始化) · [安装与运行](#安装与运行) · [授权方式](#授权方式) · [知识库](#知识库管理与检索) · [记忆库](#记忆库与用户画像) · [托管智能体](#managed-agent-托管智能体) · [图片](#图片生成与编辑) · [视频](#视频生成与参考素材) · [音乐](#音乐生成与编辑) · [3D](#3d-模型生成) · [本地素材](#本地素材与-token-plan) · [命令导航](#命令导航) · [常见问题](#常见问题)

## 一句话初始化

在目标项目打开能联网、能运行本地命令的 Agent，把下面这句话发给它。

```text
请阅读 https://raw.githubusercontent.com/cillins/qianwenai-cli/main/skills.md，帮我安装千问 CLI 和配套技能，打开设备授权链接或展示给我，并完成初始化。
```

Agent 会按 [初始化指南](./skills.md) 检查现有 CLI，缺少时从本仓库安装，在当前项目配置 18 个技能。需要登录时，你可以用手机打开链接并确认，Agent 再回到原机器完成验证。**网页登录用于管理账号，调用模型另需 API Key。** 初始化只检查密钥是否已配置，不消耗推理额度。无需把密钥发给 Agent。

已有 CLI 时，可在目标项目根目录直接运行以下命令，按需要选择一条。

```sh
qianwenai init                         # 安装或同步技能，按需显示设备授权链接
qianwenai init --check --format json   # 只读检查本地状态，不联网、不写文件
qianwenai init --skip-auth             # 离线安装，跳过管理登录
qianwenai init --upgrade               # 更新 CLI，再用新版同步技能
```

默认按当前会话和项目目录识别 Agent。可指定 `--agent codex`（`.agents/skills`）、`--agent claude`（`.claude/skills`）、`--agent cursor`（`.cursor/skills`）或 `--agent openclaw`（工作区 `skills`）。无法判断时使用 `generic`（`.agents/skills`）。`--dir <目录>` 优先，缺少的目录会自动创建。检查、重试和升级时沿用相同参数。安装后按需新开 Agent 会话。

<details>
<summary>如何判断初始化结果、完成授权和安全升级</summary>

- **技能**　`skills.ready` 等于 `skills.total` 表示文件就绪。重复运行会跳过相同版本。遇到本地改动、其他来源或更新版本时，保留原文件并列入 `skills.failed`，本次跳过登录。只想装 Forge 版或单项技能，见[按需安装](#按需安装到其他项目)。
- **登录**　普通 `init --format json` 返回 `auth.status`。若为 `pending`，打开 `auth.verification_url` 并确认，在原机器同一用户下执行 `qianwenai auth login --complete --timeout 180 --format json`。用 `qianwenai auth status --format json` 确认 `authenticated` 与 `server_verified` 均为 true。重复初始化会复用有效的待授权链接。
- **检查**　`--check` 发现本地凭证时报告 `unverified`，没有时报告 `login_required`。技能缺失、待更新或冲突时退出码为 1，分别查看 `skills.missing`、`skills.outdated` 和 `skills.failed`。未登录或缺少 Key 本身不会让检查失败。`api_key` 仅返回 `configured` 或 `missing`。
- **升级**　在终端执行 `init --upgrade`。源码安装只对本仓库干净的 `main` 分支快进并执行 `npm ci` 重建。npm 全局安装从本项目 GitHub Releases 获取正式版并核对 SHA-256。其他安装方式先用原包管理器升级，再执行 `init`。升级不能同时使用 `--check`。

</details>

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
| 管理和监控知识库、导入和检索文档 | 具有对应业务空间及操作权限的平台 API Key | `qianwenai rag list` |
| 读写记忆、提取画像和管理模板 | 有记忆库访问权限的平台 API Key | `qianwenai memory list --user-id USER_ID` |
| 管理托管智能体、运行会话和部署 | 北京地域对应业务空间的平台 API Key | `qianwenai agent list` |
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
| [3D 模型](#3d-模型生成) | `qianwenai model3d generate "一把木椅" --no-wait` |
| [音乐](#音乐生成与编辑) | `qianwenai music generate "轻快的钢琴小曲，纯音乐无人声" --out ./results/` |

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

查询本月账号用量可用上面的 `usage summary --period month`。如需按工作空间统计，请用 `workspace list` 返回的 ID 替换 `WORKSPACE_ID`。

```sh
qianwenai usage summary --workspace WORKSPACE_ID --period 24h --format json
qianwenai usage payg --workspace WORKSPACE_ID --days 7 --model qwen-plus --page 1 --page-size 10 --sort-field callCount --sort-order desc --format json
```

工作空间查询最多跨 14 天。核对 `scope.id` 和 `period`，从 `total` 读请求数和用量。`payg` 的 `models[]` 只含当前页，`total` 覆盖所有匹配模型。按模型筛选、分页或排序也会切换到空间统计，省略 `--workspace` 时使用默认空间。账号查询的按量数据在 `pay_as_you_go` 下。

查当前免费额度用 `benefit free-tier`，完整列表加 `--all --format json`。本项目保留旧命令 `usage free-tier` 和 `free_tier` 输出。迁移脚本时请去掉日期参数，改读 `items[].quota`。日志筛选、席位参数和其他差异见[官方 CLI 1.15.0 对照表](./docs/cli-reference-1.15.0.md)。

<details>
<summary>在 SSH、脚本或 Agent 等非交互环境中登录</summary>

1. 在运行 CLI 的机器上执行 `qianwenai auth login --init-only --format json`。
2. 打开返回的 `events[].verification_url` 完成浏览器授权。如果已返回 `already_authenticated`，可直接查询登录状态。
3. 使用原机器上的同一系统用户和主目录，执行 `qianwenai auth login --complete --timeout 180`。
4. 用 `qianwenai auth status --format json` 验证结果。

</details>

## 知识库管理与检索

`rag` 提供 18 个命令，通过 REST API 管理千问业务空间里的知识库、导入文档、[查看和维护切片](#查看和维护切片)、检索原文和[查看监控与存储用量](#查看监控与存储用量)。使用具有相应权限的[平台 API Key](#用-api-key-调用模型)，无需网页登录或配置 MCP。默认网关为 `https://maas.qianwenaiapi.com`。查千问平台公开的开发文档请用 `docs search`。

### 建库和导入文档

已有知识库可直接用 [`rag list`](#查一个知识库) 找到 ID，跳过创建。默认创建标准版文档库，使用 `text-embedding-v4`，切片大小为 600。**知识库从创建到删除按运行时长计费**，向量化、检索和重排等可能另计，详见[计费说明](https://platform.qianwenai.com/docs/agent-infra/rag/settings/billing)。

```sh
# 上传本地文件，建库并等待索引完成
qianwenai rag create --name "售后" --file ./manual.pdf --wait --format json

# 用返回的 index_id 替换 INDEX_ID，只修改指定的设置
qianwenai rag update --index-id INDEX_ID --name "售后手册" --description "退换货与配送" --rerank-min-score 0.25

# 追加两份本地文档，提交后返回 job_id
qianwenai rag doc add --index-id INDEX_ID --file ./faq.md --file ./shipping.txt --format json

# 查看任务进度和库内文档
qianwenai rag doc status --index-id INDEX_ID --job-id JOB_ID --wait --format json
qianwenai rag doc list --index-id INDEX_ID --page 1 --page-size 20 --format json
```

- **选择来源**　[`create`](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/search/create-index-v2) 和 [`doc add`](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/search/submit-job) 每次选择一种范围。指定文件用 `--file` 或 `--file-id`，可重复或混用。导入整个类目用 `--category-id`，可重复，不能与文件参数混用。请先核对类目包含的文件。
- **本地上传**　`--file` 接受本地路径或 `file://` 地址。CLI 先检查整批文件，再逐个上传到千问数据中心的默认类目，注册并等待解析，每份文件最多等 10 分钟。已有数据中心文件可用 `--file-id FILE_ID` 跳过上传。确认资料允许上传后再执行。
- **跟踪导入**　创建和追加默认在提交索引任务后返回 `index_id`、`job_id` 和 `ingestion_status`，并按来源返回 `file_ids` 或 `category_ids`。`doc status` 默认查询当前进度。三个命令均可加 `--wait` 等待索引完成，最多 5 分钟。CLI 会检查各文档的状态，部分失败也会以非零退出码结束。等待超时不会取消云端任务，保留 ID 继续查询，避免重复建库或上传。
- **修改设置**　[`update`](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/kb/update-index) 至少指定名称、描述或重排序最低分数（0–1）中的一项。名称为 1–20 个字母、汉字、数字或 `:_-.` 中的字符。建库时未传描述则沿用名称。

#### 选择知识库类型和场景

`rag create` 可只指定 `--type`，也可只指定 `--scene` 让 CLI 推断类型。两者同时使用时必须匹配。

| `--type` | `--scene` 可选值 | 选择建议 |
| --- | --- | --- |
| `document`（默认） | `basic_document_qa`（默认）、`visual_perception_qa`、`lite_document_qa` | 基础文档问答、富文档视觉理解或极速问答 |
| `table` | `basic_table_qa` | 结构化表格查询 |
| `image` | `image_qa` | 图片问答 |
| `multimedia` | `basic_multimedia_qa` | 音视频搜索 |

- 文档库可用 `--embedding-model` 和 `--chunk-size`（1–6000）修改默认向量模型和切片大小。其他类型不会自动带入文档库的默认值。
- `image_qa` 和 `visual_perception_qa` 必须指定 `--multimodal-embedding-model`。存储类型 `--sink-type` 默认 `DEFAULT`。极速问答只支持 `BUILT_IN`，CLI 会自动选择。

```sh
# 按需选择一个建库示例，分别使用数据中心的文件或整个类目
qianwenai rag create --name "极速问答" --scene lite_document_qa --file-id FILE_ID --wait --format json
qianwenai rag create --name "产品图片" --type image --multimodal-embedding-model qwen3-vl-embedding --category-id CATEGORY_ID --format json
```

#### 为本次导入选择切片方式

`rag doc add` 的切片参数只用于本次导入。可加 `--enable-headers` 提取标题。

| `--chunk-mode` | 切分方式 | 配套参数 |
| --- | --- | --- |
| `h1` 至 `h5` | 按对应层级的标题 | 可选 `--chunk-size`（1–6000，默认 500） |
| `length` | 固定长度 | 必填 `--chunk-size`（1–6000），可选 `--overlap-size`（0–1024） |
| `page` | 按页 | 无需额外参数 |
| `regex` | 按正则表达式 | 必填 `--separator` |

```sh
qianwenai rag doc add --index-id INDEX_ID --file ./faq.md --chunk-mode h2 --chunk-size 1200 --wait
qianwenai rag doc add --index-id INDEX_ID --category-id CATEGORY_ID --chunk-mode length --chunk-size 600 --overlap-size 100 --wait
qianwenai rag doc add --index-id INDEX_ID --file-id FILE_ID --chunk-mode regex --separator '^第[0-9]+章' --enable-headers
```

### 查看和维护切片

先用 `rag doc details` 查看文档的解析状态和切片参数，再用 `rag chunk list` 核对实际切片。省略 `--doc-id` 可查看整个知识库的切片。

```sh
# 文档详情每页默认 10 条，最多 10 条
qianwenai rag doc details --index-id INDEX_ID --page 1 --page-size 10 --format json

# 切片每页默认 20 条，最多 100 条
qianwenai rag chunk list --index-id INDEX_ID --doc-id DOC_ID --page 1 --page-size 20 --format json
```

文档详情的 `rows[].doc_id` 用作 `--doc-id`。切片列表返回顶层 `nodes[]`。修改前从同一条记录的 `metadata` 读取 `_id`（`--chunk-id`）、`doc_id`（`--data-id`）和 `is_displayed_chunk_content`（是否参与检索）。

```sh
# 向文档库的指定文件新增一条切片
qianwenai rag chunk add --index-id INDEX_ID --data-id FILE_ID --title "配送" --content "工作日下单，通常在两个工作日内发货。" --format json

# 修改一条原来不参与检索的切片，保留其检索状态
qianwenai rag chunk update --index-id INDEX_ID --chunk-id CHUNK_ID --data-id FILE_ID --content "工作日下单，通常在三个工作日内发货。" --no-displayed --format json
```

- **新增**　文档库正文为 1–6000 字符，标题可选（1–50 字符），可传入最多 10 个 `--image-url`。[新增切片](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/chunks/add-chunk)不支持音视频库。表格库和图片库仅支持 Excel 连接器，使用 `--request @chunk.json`，例如 `{"dataId":"FILE_ID","field":{"商品名":"耳机","单价":299}}`。`field` 中的键必须对应实际表头，不能再混用 `--content`、`--title` 或 `--image-url`。
- **修改**　[更新切片](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/chunks/update-chunk)时传完整正文（10–6000 字符，且不超过建库时的分段上限）。省略 `--title` 保留原题。`--title ""` 会提交空字符串，实测平台即使返回成功也可能保留原标题。CLI 会提示用 `chunk list` 复核。**必须明确选择 `--displayed` 或 `--no-displayed`**。只改正文时沿用原值，`true` 传前者，`false` 传后者。原值不明时先核实。
- **复查**　写入后用 `rag chunk list` 回读内容和检索状态。若未收到明确的成功回执，先核对现有切片，避免重复写入。

### 删除切片、文档或知识库

用 `rag chunk list` 核对 `nodes[].metadata._id`，用 `rag doc list` 核对 `rows[].doc_id`，用 `rag list` 核对 `rows[].id`。**以下三个操作均不可逆，请只执行符合目标范围的一条。** 缺少 `--yes` 时 CLI 会在本地拒绝执行。

```sh
# 仅删除指定切片，单次最多 10 个不同的 ID
qianwenai rag chunk delete --index-id INDEX_ID --chunk-id CHUNK_1 --chunk-id CHUNK_2 --yes

# 仅从指定知识库移除这份文档及关联切片
qianwenai rag doc delete --index-id INDEX_ID --doc-id DOC_ID --yes

# 删除整个知识库及库内全部文档、切片和索引
qianwenai rag delete --index-id INDEX_ID --yes
```

#### 删除后的注意事项

- **文档列表可能短暂滞后。** 本次联调中，`rag doc delete` 的 `deleted` 已包含目标 ID，紧接着执行 `rag doc list` 仍能看到该文档，约 1 秒后复查才消失。实际同步时间可能不同。
- **只重试查询，避免重复删除。** 如果 `deleted` 未列出目标 ID，或列表仍有旧记录，稍等片刻再用 `rag doc list --index-id INDEX_ID --format json` 按 `rows[].doc_id` 复查。确认文档已移除前，记得检查所有分页。
- 上述命令不会主动删除数据中心源文件或关联服务。平台自动创建的服务在删库后可能仍然存在。需要清理时，先核对服务的绑定关系。

### 查一个知识库

先用 `rag list` 找到目标库，把 `INDEX_ID` 换成返回的知识库 ID。检索前请确认该库已有解析完成的文档。

**隐藏切片**　平台检索接口可能返回标记为隐藏的切片。`retrieve` 和 `search` 会过滤 `metadata.is_displayed_chunk_content` 明确为 `false` 的片段，再执行本地重排或截取。服务端返回的总数保持原值。管理命令 `chunk list` 仍展示隐藏切片。隐藏不能替代访问权限控制。

```sh
qianwenai rag list
qianwenai rag list --index-name "售后" --page 1 --page-size 10 --format json
qianwenai rag retrieve --index-id INDEX_ID --query "退款申请期限"
qianwenai rag retrieve --index-id INDEX_ID --query "退款申请期限" --no-rerank --format json
qianwenai rag retrieve --index-id INDEX_ID --query "退款申请期限" --dense-top-k 20 --sparse-top-k 20 --rerank-model qwen3-rerank-hybrid --format json
```

`rag list` 通过[知识库列表接口](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/kb/list-indices)分页查询，默认从第 1 页开始，每页 10 条，最多 100 条。`--index-name` 匹配名称中包含的文本。JSON 中的 `rows[]` 包含知识库的 `id` 和 `name`。

`rag retrieve` 返回 `nodes[]`，保留原文和来源。默认开启重排序，也可显式传 `--rerank`。

- **默认检索**　CLI 先调用[单库检索接口](https://platform.qianwenai.com/docs/agent-infra/rag/integration/channels#rest-api)获取候选片段（`top_k=100`）。有命中时，再将查询和候选原文提交给 [`qwen3-rerank` 重排序接口](https://platform.qianwenai.com/docs/api-reference/rerank/dashscope-rerank)。`score` 是重排后的分数，`retrieval_score` 保留检索原分，`rerank` 记录排序模型和平台返回的请求 ID、用量。
- **关闭重排**　`--no-rerank` 只请求检索，保留平台返回的顺序和分数，不能与 `--rerank-model` 同用。
- **混合重排和分路召回**　选择 `--rerank-model qwen3-rerank-hybrid`，或将 `--dense-top-k`（语义）、`--sparse-top-k`（关键词）任一项从默认 100 调低时，CLI 采用[阿里云官方知识库技能](https://www.qianwenai.com/hub/skills/alibabacloud-bailian-rag-knowledgebase)使用的[百炼 REST 接口](https://github.com/aliyun/alibabacloud-aiops-skills/blob/master/skills/aiml/sfm/alibabacloud-bailian-rag-knowledgebase/scripts/retrieve.py)。请求直接发往 `https://dashscope.aliyuncs.com`，沿用同一 API Key，服务端在一次请求内按指定参数检索和排序。两路各接受 1–100。需确保该 Key 能在百炼访问对应知识库和模型。失败时 CLI 不会切换模型或网关重试。

### 跨库检索

先用 `rag service list` 查找已发布的[知识检索服务](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/knowledge/search)，核对 `rows[].pipeline_list` 中的关联库。把 `rows[].agent_id` 填到 `--agent-id`，`rag search` 会沿用该服务的检索范围和排序策略。列表查询支持 `--page` 和 `--page-size`。

```sh
qianwenai rag service list --format json
qianwenai rag search --agent-id SEARCH_ID --query "退货运费由谁承担" --format json
qianwenai rag search --agent-id SEARCH_ID --query "退货运费由谁承担" --limit 5 --format json
```

`rag search` 默认输出过滤隐藏切片后的全部片段。可用 `--limit N` 按服务端排序只取前 N 条，N 必须是正整数。这个限制只在 CLI 本地生效，不改变服务的召回数量或排序策略。JSON 中的 `data.total` 保留服务端原值，实际输出条数以 `data.nodes` 的长度为准。

JSON 中的 `data.nodes[]` 包含原文 `text`、分数 `score` 和来源信息 `metadata`。Agent 可以据此比较不同渠道的退货条款，回答时标注对应的文档名和页码。检索完成后，CLI 直接返回结果，不再调用模型生成回答。

### 查看监控与存储用量

先用 `rag list` 找到知识库 ID。`rag monitor` 一次返回检索统计和当前索引存储用量。只关心剩余空间时用 `rag storage`。两个命令都只读，调用同一个[知识库监控接口](https://platform.qianwenai.com/docs/api-reference/agent-infra/rag/kb/get-monitor)，无需连续执行。

```sh
# 最近 24 小时的请求总数、峰值 QPS、活跃秒平均 QPS，以及当前存储用量
qianwenai rag monitor --index-id INDEX_ID

# 最近 7 天的分时明细，含各时间段内成功、限流和失败的请求数
qianwenai rag monitor --index-id INDEX_ID --period 7d --details --format json

# 按北京时间查询指定日期，包含首尾两天
qianwenai rag monitor --index-id INDEX_ID --from 2026-06-01 --to 2026-06-07

# 仅查看当前索引的已用空间、容量上限、剩余空间（GB）和使用率
qianwenai rag storage --index-id INDEX_ID --format json
```

- **时间范围**　`--period` 接受正整数加 `h` 或 `d`，默认 `24h`。也可以同时指定 `--from` 和 `--to`，支持日期、RFC 3339 时间和秒级 Unix 时间戳。两种方式互斥，最长 30 天，结束日期为今天时只统计到当前时刻。
- **检索统计**　`qps.total_requests` 是请求总数，`peak_qps` 是峰值，`avg_qps_of_active_seconds` 只对有请求的秒取平均值。加 `--details` 时，JSON 的 `windows[]` 保留平台返回的各时间段明细。
- **存储用量**　`storage` 下的 `used_gb`、`limit_gb`、`remaining_gb` 和 `usage_percent` 描述当前索引，查询历史检索流量时也一样。平台未提供的指标以 `null` 表示，真实的零值保留为 `0`。

## 记忆库与用户画像

`memory` 的 12 个命令通过[千问记忆库 REST API](https://platform.qianwenai.com/docs/api-reference/agent-infra/memory/overview)读写跨会话记忆。账号自带默认库。使用[平台 API Key](#用-api-key-调用模型)，将 `USER_ID` 换成业务系统中稳定、能区分用户的 ID（最多 64 个字符）。不同用户应使用不同 ID。

**首次使用**　即使 `memory list` 和画像模板管理可用，写入和搜索仍可能返回 `403 ServiceNotOpened`。此时请到[千问记忆库控制台](https://platform.qianwenai.com/agent-infra/memory/list)确认该账号的服务开通状态。

CLI 只提交命令中指定的内容，不会自动上传聊天记录。Agent 拿到记忆后自行判断是否适用于当前问题。写入、检索和存储可能产生费用，详见[计费说明](https://platform.qianwenai.com/docs/agent-infra/memory/reference/billing)。

### 保存、查找和更正事实

```sh
# 直接保存一条已经确认的偏好
qianwenai memory add --user-id USER_ID --content "周报先列风险，再列进展" --format json

# 下次会话按语义检索，或分页核对全部记忆
qianwenai memory search --user-id USER_ID --query "周报怎么写？" --limit 5 --min-score 0.3 --format json
qianwenai memory list --user-id USER_ID --page 1 --page-size 20 --format json

# 用 memory_nodes[].memory_node_id 更正指定记忆
qianwenai memory update --user-id USER_ID --node-id NODE_ID --content "周报先列结论，再列风险" --format json
```

- **写入时间**　导入历史资料时给 `add` 加 `--timestamp 1767225600` 指定原始消息的 Unix 时间戳，单位为秒。同步和异步写入都支持，省略时使用服务端当前时间。传入多条消息时，时间戳适用于整次提交。
- **写入结果**　`add` 返回的 `memory_nodes[].event` 可能是 `ADD`、`UPDATE` 或 `DELETE`。核对实际变更，避免重复提交。
- **搜索参数**　`--query` 仍只需一段文本，CLI 将它放进 `messages` 数组。`--limit` 设置服务端最多返回的条数（1–100）。`--min-score` 设置最低相似度（0–1）。[Pro 在服务端过滤，Lite 忽略该参数](https://help.aliyun.com/zh/model-studio/memory/search-memory)，因此 Lite 由 CLI 对返回的候选按分数过滤，结果可能少于 `--limit`。
- **搜索策略**　用 `--rewrite` 或 `--no-rewrite` 控制查询改写。默认使用 Pro，启用重排。`--plan Lite` 关闭重排。要单独用 `--rerank` 或 `--no-rerank` 时省略 `--plan`。

### 按库、规则和记忆类型检索

`add`、`list`、`search` 和 `profile get` 都支持 `--library-id`。写入自定义库后，查询时使用相同的库和用户 ID。[列表](https://help.aliyun.com/zh/model-studio/memory/list-memory)可以指定一个 `--project-id`（记忆规则 ID），[搜索](https://help.aliyun.com/zh/model-studio/memory/search-memory)可以重复传入多个规则 ID。创建库和配置规则请使用[千问控制台](https://platform.qianwenai.com/docs/agent-infra/memory/guide/create-memory)。

```sh
# 在指定库中分页查看某条规则的记忆
qianwenai memory list --user-id USER_ID --library-id LIBRARY_ID --project-id RULE_ID --page 1

# 同时检索两条规则下的事实和技能
qianwenai memory search --user-id USER_ID --library-id LIBRARY_ID \
  --project-id FACT_RULE_ID --project-id SKILL_RULE_ID \
  --memory-type observation --memory-type skill --query "如何整理周报？" --format json

# 利用前一轮问题理解“它”指什么，只检索，不写入
printf '%s' '[{"role":"user","content":"我要写周报"},{"role":"assistant","content":"要查格式吗？"},{"role":"user","content":"它通常分几部分？"}]' | \
  qianwenai memory search --user-id USER_ID --messages - --format json
```

- `--memory-type` 省略时默认搜索事实记忆（`observation`）。传 `skill` 只查技能记忆，重复传两种类型可同时检索。
- `--query` 和 `--messages` 二选一。`--messages` 接受内联 JSON、`@文件路径` 或 `-` 读取标准输入。进入 CLI 交互模式后请使用前两种方式。
- 按对话顺序传入 `user` 和 `assistant` 消息，正文可以是文本或由 `text`、`image_url` 组成的内容数组。搜索只发送消息角色、正文和图片地址，忽略导出记录中的调试字段和图片请求头。只有支持多模态的规则会解析图片。

### 从对话异步提取记忆

```sh
# 仅传入获准保存的消息，保留返回的 event_id
printf '%s' '[{"role":"user","content":"周报请控制在三条以内"}]' | \
  qianwenai memory add --user-id USER_ID --messages - --async --format json

# 查询原任务，等待本次提取完成
qianwenai memory event --event-id EVENT_ID --wait --format json
```

- `--content`（最多 512 个字符）和 `--messages`（1–50 条）二选一。消息数组、`--metadata` 对象和下文的 `--attributes` 数组都接受内联 JSON、`@文件路径` 或 `-` 读取标准输入。每次仅一个参数可读标准输入。
- 同步消息支持 `user` 和 `assistant` 文本。[异步写入](https://platform.qianwenai.com/docs/api-reference/agent-infra/memory/fragments/add-memory-async)还支持多模态内容和带 `tool_call_id` 的工具回复，传消息时可重复指定 `--project-id`。向技能记忆规则直接写入内容时，用 `--async --content`，同时提供 `--skill-name`、`--skill-description` 和可重复的 `--skill-tag`。
- `add --async --wait` 可直接等待，最长 5 分钟。一次写入可能产生多项任务，`PENDING` 和 `RUNNING` 均表示尚未完成。请核对 `events[].status` 和 `events[].result`。等待超时或出现 `FAILED`、`UNRECORDED` 时命令以非零状态退出。用原事件 ID 执行 `memory event` 可查看每项状态，避免重复写入。

### 管理画像模板和查询画像

```sh
qianwenai memory schema create --name "周报偏好" --attributes '[{"name":"篇幅","description":"用户希望周报包含几条要点"}]' --plan Lite --format json
qianwenai memory schema list --format json
qianwenai memory schema get --schema-id SCHEMA_ID --format json
qianwenai memory schema update --schema-id SCHEMA_ID --description "记录周报篇幅偏好"

# 将创建时返回的 profile_schema_id 用于提取和读取
qianwenai memory add --user-id USER_ID --schema-id SCHEMA_ID --messages '[{"role":"user","content":"周报最多三条要点"}]' --async --wait --format json
qianwenai memory profile get --user-id USER_ID --schema-id SCHEMA_ID --detail --format json
```

只有写入时指定 `--schema-id` 才会提取画像，可能需要[等待几秒](https://platform.qianwenai.com/docs/api-reference/agent-infra/memory/profiles/get-user-profile)才能查到。`schema update` 可修改名称、描述和后续写入的策略版本。

`profile get` 默认读取 `profile.attributes[].value`。加 `--detail` 后可逐项查看 `value_items[]` 中的 `item_id`、`value` 和 `status`。暂无属性值时，文本输出显示 `—`，JSON 保留原始响应。

### 删除记忆或画像模板

**以下操作独立且不可逆。** 先用 `memory list` 或 `memory schema get` 核对目标，确认后按需执行一条。`memory delete` 只按节点 ID 删除。[删除画像模板](https://platform.qianwenai.com/docs/api-reference/agent-infra/memory/profiles/delete-schema)会同时清除所有用户在该模板下已提取的画像。

```sh
qianwenai memory delete --node-id NODE_ID --yes
qianwenai memory schema delete --schema-id SCHEMA_ID --yes
```

## Managed Agent 托管智能体

`qianwenai agent` 直接调用[千问 Managed Agents REST API](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/introduction)。使用北京地域的平台 API Key，业务空间由 Key 决定。无需网页登录或另接 MCP。先用 `agent list` 和 `agent env list` 核对可用资源。创建会话、执行任务或触发部署可能产生[运行时、模型和工具费用](https://platform.qianwenai.com/docs/agent-infra/managed-agents/pricing/billing)。

### 用已有 Agent 执行一次任务

逐步执行，使用上一步返回的真实 ID。列表读取 `data[]`，需要下一页时把 `next_page` 原样传给同一命令的 `--page`。支持分页的命令用 `--limit` 指定每页 1–100 条。

```sh
qianwenai agent list --format json
qianwenai agent env list --format json

# 可加 --version 2 锁定版本，默认使用创建会话时的最新版本
qianwenai agent session create --agent-id AGENT_ID --env-id ENV_ID --format json

# 用创建结果中的 id 发送一次任务。返回的是提交回执
qianwenai agent session send --session-id SESSION_ID --message "列出当前工作目录里的文件" --format json

# 实时订阅。每行一个 JSON 事件，会话空闲或终止时结束
qianwenai agent session stream --session-id SESSION_ID --delta message --format json

# 如果任务已经结束或订阅中断，通过历史事件取回结果
qianwenai agent session get --session-id SESSION_ID --format json
qianwenai agent session events --session-id SESSION_ID --order desc --limit 20 --format json
```

### 选择会话输出

`session events` 和 `session stream` 默认只显示助手回复、事件中的产物、错误和需要处理的请求（如工具审批）。普通对话用 `--format text` 直接读正文。需要完整文件清单时，另用 `agent file list --session-id SESSION_ID`。

| 参数 | 额外显示的内容 |
| --- | --- |
| `--usage` | 本轮结束事件里的 `turn_usage`，包括输入、输出、缓存 Token 和运行时长 |
| `--verbose` | 模型请求、工具名称、执行状态等摘要，省略完整工具返回值和技能正文 |
| `--raw` | 保留原始 JSON 事件结构和分页元数据，沿用敏感字段脱敏。可能包含大量工具输出，仅在排查时使用 |

```sh
qianwenai agent session events --session-id SESSION_ID --usage
qianwenai agent session stream --session-id SESSION_ID --verbose --usage
qianwenai agent session events --session-id SESSION_ID --raw
```

- 三个参数只改变本地输出。`--usage` 和 `--verbose` 可以组合，`--raw` 优先。依赖旧版完整事件的脚本请加 `--raw`。
- `events --format json` 读取 `data[]`。`--limit` 和 `--type` 在服务端先过滤，精简后的空页仍可能有 `next_page`。当前页或实时流未收到本轮用量时，`--usage` 不补零。查询整个会话的累计用量用 `agent usage summary --session-id SESSION_ID`。
- `stream --delta message` 实时输出文字片段，完整消息中已输出的前缀会去重。`--raw` 保留增量和完整消息，调用方需自行去重。

### 恢复、审批与结束会话

- **恢复与审批**　实时流可能错过订阅前的消息。断线时先看状态和历史，避免重复提交。仅当当前会话为 `idle` 且 `stop_reason.type=requires_action` 时才处理审批。`terminated` 可能保留旧的停止原因，请忽略。按 `pending_batch_id` 与 `pending_call_ids` 核对 `--type tool_approval_request` 事件，取得用户决定后再用 `session send --body @events.json` 回填。同一批审批独立提交。详见[事件格式和审批示例](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/session/send-event)。
- **中断与结束**　用 `session send --session-id SESSION_ID --interrupt` 中断当前轮。任务结束后按需用 `session archive --session-id SESSION_ID --yes` 终止会话并保留历史。删除会话会清除历史及挂载副本。生成的可下载产物可能继续保留。清理测试数据时，先记录产物 ID，删除会话后再用 `agent file list` 复查，按授权单独删除残留产物。

### 新建与更新配置

```sh
qianwenai agent create --name report-review --model qwen3.8-max --system "按原文复核报告" --format json
qianwenai agent env create --name reports --format json
qianwenai agent versions --agent-id AGENT_ID --format json
qianwenai agent get --agent-id AGENT_ID --version 1 --format json
```

复杂配置可用 `--body` 传 REST 请求体，接受内联 JSON 对象、`@文件路径` 或管道 `-`。交互模式请用内联或文件。与简写参数混用时，同一字段只提供一次。工具、云端技能、多智能体编排及沙箱依赖等嵌套项按[定义 Agent](https://platform.qianwenai.com/docs/agent-infra/managed-agents/build-agent/define-agent)填写。敏感工具应明确设置审批策略。以下示例只为主智能体开启读取工具，并要求每次审批。

```sh
qianwenai agent create --name report-reader --model qwen3.8-max --body - --format json <<'JSON'
{
  "tools": [{
    "type": "builtin_toolkit",
    "default_config": {"enabled": false, "permission_policy": {"type": "always_ask"}},
    "configs": [{"name": "read", "enabled": true}]
  }]
}
JSON
```

**更新 Agent 会全量替换配置。** 先读取最新版本，保留需要沿用的可写字段，去掉 ID、时间等只读字段，确认差异后执行 `qianwenai agent update --agent-id AGENT_ID --version CURRENT_VERSION --body @definition.json --yes`。文件中至少包含 `name` 和 `model.id`，省略的配置会被清空。遇到 409 重新核对版本，不自动重试。[Agent 归档](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/agent/archive)后不再用于新会话，已有会话不受影响。平台没有提供永久删除 Agent 的接口。

### 从本地上传文件并取回产物

```sh
qianwenai agent file upload --file ./report.txt --format json
qianwenai agent file get --file-id FILE_ID --format json

# 等 status 为 available 后再挂载，挂载成功后将返回的实际路径提供给 Agent
qianwenai agent session resource create --session-id SESSION_ID --file-id FILE_ID --mount-path /uploads/report.txt --format json
qianwenai agent session resource list --session-id SESSION_ID --format json

# 执行任务后检查 downloadable，仅下载允许取回的文件
qianwenai agent file list --session-id SESSION_ID --format json
qianwenai agent file download --file-id ARTIFACT_ID --output ./results/report.md --format json
```

[普通上传](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/file/upload)的原文件默认在业务空间内共享，挂载后才会生成仅当前会话可见的新副本。上传前请确认共享范围，单文件上限为 50 MB。`checking` 时查询原文件 ID，无需重新上传。[文件下载](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/file/download)要求 `downloadable=true`，直传文件和沙箱副本通常不可下载。下载使用新路径，不覆盖已有文件。卸载挂载项使用 `--resource-id`，删除原文件使用 `--file-id`。

### 部署、凭据与用量

```sh
# 不传 schedule 时只创建手动部署
qianwenai agent deployment create --name review --agent-id AGENT_ID --env-id ENV_ID --message "生成复核清单" --format json

# 每次执行 run 都会触发一次任务
qianwenai agent deployment run --deployment-id DEPLOYMENT_ID --yes --format json
qianwenai agent deployment get-run --run-id RUN_ID --format json

# 单个会话查累计用量，按工作空间或 Agent 查趋势时指定带时区的秒级时间
qianwenai agent usage summary --session-id SESSION_ID --format json
qianwenai agent usage trend --agent-id AGENT_ID --from 2026-12-01T00:00:00+08:00 --to 2026-12-02T00:00:00+08:00 --granularity hour --format json
```

- **定时执行**　创建或修改部署时，`--body '{"schedule":{"type":"cron","expression":"0 9 * * 1-5","timezone":"Asia/Shanghai"}}' --yes` 设置工作日上午 9 点执行。注意重复计费。运行记录显示 `succeeded` 后，用返回的 `session_id` 查询会话结果。部署只支持归档，归档后 `status` 仍可能显示 `active`，以 `archived_at` 为准。趋势分页传 `data.next_page_token` 给 `--page`。
- **凭据与操作确认**　`agent credential create` 和 `update` 的凭据正文只接受 `--body @文件` 或 `--body -`。删除、归档、触发部署等操作需显式 `--yes`。
- **云端技能**　`agent skill` 管理云端 ZIP 及版本，使用 `file upload` 返回的文件 ID 创建或上传新版本。[技能 ZIP](https://platform.qianwenai.com/docs/agent-infra/managed-agents/build-agent/skills) 上限为 10 MB，根目录需包含 `SKILL.md`。文件 `available` 后，技能仍需单独审核。遇到 `11300023` 时，用 `agent skill versions --skill-id SKILL_ID` 查看版本，等当前版本结束 `checking` 再上传。`upload-version` 可能返回包含 `latest_version` 的技能对象，按 `versions` 列表中的 `version` 和 `status` 确认新版本。只有 `active` 版本可挂载。`agent skill download` 通过临时 OSS 地址保存 ZIP。`qianwenai skills` 管理的是本地 Agent 技能包。

### 命令索引

以下 62 条命令对应[公开 API](https://platform.qianwenai.com/docs/api-reference/agent-infra/managed-agents/introduction)，均支持 `--help`。复杂字段支持 `--body`，响应中的凭据、环境变量和请求头等敏感字段会脱敏。实际模型、权限和资源状态以业务空间为准。

| 命令前缀 | 操作 |
| --- | --- |
| `agent` | `list`、`get`、`create`、`update`、`versions`、`archive` |
| `agent env`、`agent vault`、`agent credential` | 各有 `list`、`get`、`create`、`update`、`archive`、`delete` |
| `agent session` | `list`、`get`、`create`、`update`、`archive`、`delete`、`send`、`events`、`stream` |
| `agent session resource` | `list`、`get`、`create`、`delete` |
| `agent file` | `list`、`get`、`upload`、`download`、`delete` |
| `agent skill` | `list`、`get`、`create`、`delete`、`upload-version`、`versions`、`get-version`、`download` |
| `agent deployment` | `list`、`get`、`create`、`update`、`pause`、`unpause`、`archive`、`run`、`runs`、`get-run` |
| `agent usage` | `summary`、`trend` |

## 查看生图和视频模型能力

`models capabilities` 读取本地适配表，显示型号、参数和限制。星号标记默认型号。JSON 中的 `source` 为 `local`，`account_checked` 为 `false`。它不会检查账号权限或模型是否在线。查看在线目录和价格请登录后使用 `models list`、`models search` 和 `models info`。

```sh
qianwenai models capabilities
qianwenai models capabilities --output image
qianwenai models capabilities --output video
qianwenai models capabilities qwen-image-3.5
qianwenai models capabilities --model happywan --format json
```

## 图片生成与编辑

`image generate` 文生图和图片编辑默认使用 [`qwen-image-3.5`](https://platform.qianwenai.com/docs/api-reference/image-generation/qwen-text-to-image)。如果脚本依赖原默认模型或使用反向提示词 `negative_prompt`，请显式指定 `--model qwen-image-3.0-pro`。CLI 在上传前校验 `--model` 和 `--request` 里的 `model`，仅支持下列 Qwen Image 型号。

```sh
# 文生图，保存到 results 目录
qianwenai image generate "清晨的杭州西湖" --size 2K --n 1 --out ./results/

# 修改一张本地图片，也可传入模型能访问的图片 URL
qianwenai image generate "把天空换成晚霞" --image ./photo.jpg --size 2K --out ./results/

# 3.5 持续编辑，传入上一轮的 RGB 图片
qianwenai image generate "只把标题改为蓝色" --image ./poster.png --request '{"parameters":{"consistent_edit":true}}' --out revised.png

# 3.5 输出透明 PNG，在提示词中说明哪些区域透明
qianwenai image generate "一枚珐琅胸针，背景透明" --request '{"parameters":{"force_rgba":true}}' --out badge.png
```

| 版本 | 文生图和编辑可用的型号 |
| --- | --- |
| 3.5 | `qwen-image-3.5`（默认） |
| 3.0 | `qwen-image-3.0-pro`、`qwen-image-3.0` |
| 2.1 | `qwen-image-2.1-pro`、`qwen-image-2.1-turbo` |
| 2.0 | `qwen-image-2.0-pro`、`qwen-image-2.0` |

另可显式指定 4 个 2.0 快照版本，分别为 `qwen-image-2.0-pro-2026-06-22`、`qwen-image-2.0-pro-2026-04-22`、`qwen-image-2.0-pro-2026-03-03` 和 `qwen-image-2.0-2026-03-03`。快照不列入默认补全和列表，可按完整 ID 查询能力。

- **输入**　`--image` 接受一张图片。多图编辑用 `--request`，在 `input.messages` 的一条 `user` 消息中按顺序放置图片 URL 和编辑指令。3.5 最多接受 10 张参考图。
- **持续编辑与透明背景**　3.5 的 `consistent_edit` 和 `force_rgba` 不能同时开启。CLI 透传 `--request` 中的原生参数，由服务端校验。
- **尺寸与张数**　`--size 1K` 和 `--size 2K` 对应边长 1024 和 2048 像素的正方形。自定义尺寸如 `--size '1536*1024'`，总像素须在 512² 至 2048² 之间。3.5、3.0 和 2.1 系列的宽高比须在 1:8 至 8:1 之间。`--n` 可选 1–6 张。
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
| [图片编辑](https://platform.qianwenai.com/docs/developer-guides/image-generation/image-editing) | `qwen-image-3.5`、`qwen-image-3.0-pro`、`qwen-image-2.0-pro`、`qwen-image-2.0` | 原图 10 MB |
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
- `task get` 每次只查一次。查看 `data.task_status`，若仍在排队或运行，稍后再次查询。视频任务成功后默认下载到当前目录，可用 `--out` 改位置。只传 `--save-last-frame` 时仅下载尾帧。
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

## 音乐生成与编辑

`qianwenai music generate` 默认使用 [HappyShrimp 2.0](https://platform.qianwenai.com/docs/developer-guides/speech/happyshrimp-guide)（`happyshrimp-2.0`）。请开通模型并使用北京地域的 API Key。该模型[按生成首数计费](https://platform.qianwenai.com/docs/api-reference/music-generation/happyshrimp/create-task)，没有免费额度，使用参考音频会影响单价。以下生成命令各提交一首，请按需选用。

```sh
# 描述主题、曲风和人声，模型自动作词。纯音乐在提示词中写明无人声
qianwenai music generate "写一首关于海边小镇的民谣，轻柔女声，木吉他伴奏" --out town.mp3
qianwenai music generate "约 60 秒旅行配乐，钢琴和弦乐，纯音乐无人声" --out travel.wav

# 用 UTF-8 文件中的歌词演唱，默认不加片尾语音水印
qianwenai music generate "民谣，副歌加入和声" --lyrics @lyrics.txt --title "归途" --out home.wav

# 按 --ref-audio 的顺序引用音频，先取得任务 ID
qianwenai music generate "用音频2的音色翻唱音频1，保留原有旋律和伴奏" \
  --ref-audio song.mp3 --ref-audio voice.wav --no-wait --format json

# 编辑原曲时，在提示词里指明修改位置。start_ms 和 end_ms 限定的是参考素材范围
qianwenai music generate "把音频1第一遍副歌的吉他换成钢琴，其余保持不变" \
  --ref-audio '{"url":"./demo.wav","tags":["歌曲小样"],"start_ms":0,"end_ms":30000}' --out edit.mp3
```

- 提示词必填，最多 5000 字符，时长写在提示词中（10 秒到 10 分钟，实际时长可能有偏差）。`--title` 最多 50 字符。`--lyrics` 可直接传文本或 `@文件`，最多 5000 字符，可用 `[Verse]`、`[Chorus]` 分段。要保留原词，请传入含重复段落的完整歌词。
- `--ref-audio` 可重复 1～3 次，支持本地 MP3/WAV、公网 HTTP(S) 链接、完整的音频 Data URI 或上述 JSON 对象。本地音频会转成 Base64 Data URI 随请求发送，无需另传 OSS。每条音频须为 320 KB～25 MB、10 秒～10 分钟、16～48 kHz。时长、采样率及远端文件内容由服务端校验。请使用有权使用的素材。
- 每条参考可加最多 3 个 `tags`，每个最多 10 字符。`start_ms` 和 `end_ms` 成对使用，单位为整数毫秒。原生请求可用 `--request @song.json`、`--request -` 或内联 JSON，`input.ref_audios[].url` 限公网链接或 Data URI。本地路径通过 `--ref-audio` 传入。同一字段不能同时使用快捷参数和原生字段。
- **HappyShrimp 默认关闭片尾语音水印**。CLI 会发送 `parameters.enable_aigc_watermark: false`。加 `--watermark` 可在结尾播报“当前内容由 AI 生成”，`--no-watermark` 可显式关闭。若 `--request` 已指定该字段，CLI 保留其布尔值，此时不要再传水印开关。
- 下载格式默认 MP3，`--out song.wav` 自动选 WAV。保存到目录时可用 `--audio-format wav --out ./results/`。文件扩展名和格式需一致。

### 查询音乐任务与下载

默认等待最多 900 秒，成功后将所选音频保存到 `--out`，省略路径时写入当前目录，文件名含任务 ID。HappyShrimp 不覆盖已有文件。`--no-wait` 仅提交，等待超时（退出码 8）也会返回 `data.task_id`。请使用同一个 Key 和任务 ID 续查，避免重复生成。

```sh
# 每次查询一次。省略 --out 时只返回音乐任务状态、结果链接和元数据
qianwenai task get TASK_ID --format json
qianwenai task get TASK_ID --out cover.wav
```

[任务成功后](https://platform.qianwenai.com/docs/api-reference/music-generation/happyshrimp/query-result)，MP3（`data.audio_url`）和 WAV（`data.raw_audio_url`）是同一首歌的两种格式，链接有效期 24 小时。JSON 还会保留 `data.title`、人声歌曲的 `data.lyrics` 和逐句毫秒时间戳 `data.timed_lyrics`，以及平台返回的 `meta.usage`。生成命令的保存位置见 `data.audio.path`，用 `task get --out` 下载时见 `data.path`。

旧脚本若使用 Fun-Music 的 SSE、`--no-stream` 或 `input.is_instrumental`，请显式指定 `--model fun-music-v1`。该模型默认流式接收，超时默认 300 秒，不支持异步续查。

```sh
qianwenai music generate --model fun-music-v1 --request '{"input":{"prompt":"钢琴独奏","is_instrumental":true}}' --out piano.mp3
```

## 3D 模型生成

`model3d generate` 默认使用 `Tripo/Tripo-P1.0`。文字描述和 `--image` 二选一。图片可用模型能访问的 HTTPS 链接，上传本地图片需要按量 Key。请先确认模型权限，以下两个生成示例各提交一次任务，可能产生费用。

```sh
# 用文字生成模型，等待完成后下载到目录
qianwenai model3d generate "一把浅橡木扶手椅" --out ./chair/ --format json

# 用单张图片生成精细纹理的模型，先取回任务 ID
qianwenai model3d generate --image ./vase.jpg --texture-quality detailed --no-wait --format json

# 把 TASK_ID 换成上一步的 data.task_id，查询并下载结果
qianwenai task get TASK_ID --out ./vase/ --format json
```

任务仍在运行时，用同一个 ID 再查，避免重复提交。成功后查看 `data.files[]` 中的 `type` 和 `path`，`model` 对应 GLB 模型，`preview` 对应可选的预览图。

## Agent 技能套件

18 个中文技能统一维护在仓库根目录 [`skills/`](./skills/)。每个技能都有独立的 `SKILL.md`。CLI 和 npm 包直接从这里读取。克隆仓库、构建 CLI 或运行 `skills list` 均不会将技能安装到本地 Agent。

| 内置包 | 成员 | 适用场景 |
| --- | --- | --- |
| `qianwenai-forge-pack` | 15 个 | 选模、文本、视觉、生图、视频、语音合成与转写、音乐、3D、任务查询、文档检索、知识库、记忆库、托管智能体和鉴权 |
| `qianwenai-pack` | 全部 18 个 | Forge 全部能力，另含用量账单、支付和云部署 |

### 设计原则

**CLI 提供数据和执行能力，Skill 指导工具使用，Agent 负责推理和决策。**

- **CLI** 执行明确的操作，返回可复用的结果、来源和错误信息，供不同 Agent 和脚本使用。
- **Skill** 说明何时选择哪条命令、需要哪些参数，以及如何解读和核对结果。
- **Agent** 结合用户目标和上下文选择工具、判断证据是否充分、决定下一步并组织回答。

例如，用户询问退款申请期限时，Agent 按 `qianwenai-rag` 的指引定位知识库、检索条款，再根据命中的原文作答并注明出处。这样可以避免重复推理和额外的生成费用。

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

向加载了技能的 Agent 描述需求即可。点击技能名可查看完整说明和 CLI 命令。前 15 个技能包含在两个包中，最后 3 个仅在完整版中提供。

| 技能 | 用途 | 触发示例 |
| --- | --- | --- |
| [qianwenai-model-selector](./skills/qianwenai-model-selector/SKILL.md) | 比较模型能力、参数和价格 | 哪些千问视频模型支持竖屏、首尾帧和 4K？先不生成。 |
| [qianwenai-text](./skills/qianwenai-text/SKILL.md) | 文本问答、写作、摘要和翻译 | 用千问把这段会议记录整理成行动清单。 |
| [qianwenai-vision](./skills/qianwenai-vision/SKILL.md) | 识别图片文字、表格和视频画面 | 用千问把截图里的表格转为 CSV，标出看不清的格子。 |
| [qianwenai-image-generation](./skills/qianwenai-image-generation/SKILL.md) | Qwen Image 生图与编辑 | 用 Qwen Image 保留人物，换成夜景背景。 |
| [qianwenai-video-generation](./skills/qianwenai-video-generation/SKILL.md) | 生成、编辑、延长视频和衔接分镜 | 用 HappyWan 生成两个分镜，把第一段尾帧用作下一段首帧。 |
| [qianwenai-audio-tts](./skills/qianwenai-audio-tts/SKILL.md) | 把文字合成为语音 | 用千问把这段文案合成为旁白。 |
| [qianwenai-audio-asr](./skills/qianwenai-audio-asr/SKILL.md) | 将录音文件或音频链接转成文字 | 用千问把 `meeting.wav` 转成中文逐字稿，保留原话。 |
| [qianwenai-music-generation](./skills/qianwenai-music-generation/SKILL.md) | 用 HappyShrimp 生成配乐、演唱歌词、翻唱或编辑歌曲，也支持 Fun-Music | 让 HappyShrimp 按 lyrics.txt 演唱这首民谣，保存为 WAV。 |
| [qianwenai-3d-generation](./skills/qianwenai-3d-generation/SKILL.md) | 从文字或单张图片生成 3D 模型 | 用 Tripo 把这张花瓶照片做成 3D 模型，纹理要精细。 |
| [qianwenai-task](./skills/qianwenai-task/SKILL.md) | 按已有任务 ID 查进度、取回文件或转写结果 | 刚才的视频等超时了，用原任务 ID 下载到 `results/`，不要重新生成。 |
| [qianwenai-docs](./skills/qianwenai-docs/SKILL.md) | 检索平台文档，核对 API 字段和用法 | 查千问文档中 HappyWan 返回尾帧的参数和结果字段，附原文链接。 |
| [qianwenai-rag](./skills/qianwenai-rag/SKILL.md) | 管理知识库、文档与切片，跟踪导入，检索原文，查看监控和存储用量 | 查售后库最近 7 天的峰值 QPS，看看索引还剩多少空间。 |
| [qianwenai-memory](./skills/qianwenai-memory/SKILL.md) | 按用户和记忆库读写事实与技能记忆、跟踪异步提取、查询画像明细和管理模板 | 在千问记忆库中查找 u_42 对周报格式的偏好。 |
| [qianwenai-managed-agent](./skills/qianwenai-managed-agent/SKILL.md) | 管理千问托管智能体和环境、下发任务、取回产物、追踪部署和用量 | 查昨天报表部署的运行结果，下载可用产物。 |
| [qianwenai-ops-auth](./skills/qianwenai-ops-auth/SKILL.md) | 登录、配置密钥和排查权限 | 已网页登录，为什么生图仍提示 401？ |
| [qianwenai-usage](./skills/qianwenai-usage/SKILL.md) | 查询用量、账单、额度和订阅 | 查本月按量用量和费用最高的模型。 |
| [qianwenai-payment](./skills/qianwenai-payment/SKILL.md) | 查询余额、充值或购买套餐 | 查可用余额和个人版月价，只询价。 |
| [qianwenai-cloud-deploy](./skills/qianwenai-cloud-deploy/SKILL.md) | 检查发布包，规划和执行阿里云部署 | 离线检查应用 ZIP，给出阿里云部署方案和回退步骤。 |

安装技能不会发起推理、充值、购买或部署。支付技能把查询、预览和确认下单分开。云部署技能可用 Python 3.9+ 在本地检查应用 ZIP，实际发布需获授权的阿里云账号、`aliyun` CLI 3.x、`ossutil` 2.x 及项目对应的资源编排模板或更新命令。`qianwenai` 本身没有 `deploy` 子命令。

## 命令导航

| 功能 | 命令组 |
| --- | --- |
| 模型、知识库、记忆库、托管智能体、资料和技能 | `models`、`rag`、`memory`、`agent`、`docs`、`skills` |
| 模型推理 | `chat`、`image`、`video`、`audio`、`model3d`、`music`、`task` |
| 身份和管理 | `auth`、`workspace`、`usage`、`billing`、`subscription`、`benefit` |
| 工单、活动和扩展 | `support`、`yunqi`、`api`、`plugin` |
| 本地工具 | `init`、`config`、`doctor`、`completion`、`version`、`update` |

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
| 能看到模型，但调用提示 `AccessDenied` | 核对业务空间、套餐、模型开通状态和 Key 权限。[Tripo 3D](https://platform.qianwenai.com/docs/api-reference/3d-generation/create-task)、[HappyShrimp](https://platform.qianwenai.com/docs/developer-guides/speech/happyshrimp-guide) 和 [Fun-Music](https://platform.qianwenai.com/docs/api-reference/music-generation/fun-music) 还可能需要单独开通。 |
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

改动源码后用 `npm run build` 重建，或用 `npm run dev` 监听改动。新增能力时，先按[设计原则](#设计原则)区分工具操作和 Agent 决策。如果已有命令能提供所需数据，优先在 Skill 中说明用法。新增内置命令时，在 `src/commands/` 编写命令，业务逻辑放入 `src/services/`，在 `src/cli.ts` 注册。网络调用共用 `src/api/` 的适配器。补全配置在 `src/repl/` 和 `src/commands/completion.ts`。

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

`check:skills` 在隔离目录禁用外网，核对 npm 元数据、README 技能链接和初始化指南，并验证项目初始化、只读检查、内置技能的单项安装、整包安装、重复执行和冲突保护。`check:commands` 从构建产物读取帮助，离线核对官方 1.15.0 的 69 个命令章节（含 1 个弃用提示）、291 项参数及本项目的扩展与兼容参数。视频首帧按 `--first-frame` 检查。`check:smoke` 使用模拟网关验证构建产物的知识库和文档管理、检索监控与存储用量、服务发现、检索与重排、记忆读写和画像查询、托管会话与事件订阅、上传、生成、用量和离线查询等流程。单独运行 `npm run check:video` 可验证视频参考输入、模式切换与错误处理。`check:upstream` 在线读取官方文档，输出与 `scripts/cli-coverage.txt` 的语法差异，不执行下载内容。核对语义和测试后再更新清单。

版本号由本项目单独维护。`update` 和 `version --check` 查询 npm 上的 `qianwenai-cli`，不会自动安装。未查到版本时按无可用更新处理。云栖活动、账号权益、套餐及其他线上能力依赖平台开放情况。命令和参数检查无法验证真实账号权限、价格或业务结果。

### 发布维护

推送与版本匹配的 `v*` 标签会触发 GitHub Releases 和 npm 自动发布。手动运行工作流只演练，不发布。首次授权、校验与失败恢复见[发布指南](https://github.com/cillins/qianwenai-cli/blob/main/docs/releasing.md)。

## 许可与来源

项目采用 [Apache-2.0](./LICENSE) 许可。基于 [QianWen CLI 1.10.0 源码](https://github.com/MaaSOpenSourcePlatform/qianwen-cli/tree/054b874c985021ab4424dcf2d7e01c28aa99ad23)开发，以[官方 CLI 文档](https://platform.qianwenai.com/docs/api-reference/preparation/cli) 1.15.0 为命令和参数名称的检查基线。默认值、筛选行为和 JSON 字段见[对照表](./docs/cli-reference-1.15.0.md)。上游版本和本项目版本独立，来源与改动见 [NOTICE](./NOTICE)。
