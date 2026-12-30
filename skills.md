# 给 Agent 的千问 CLI 初始化指南

用户希望在当前项目使用 `cillins/qianwenai-cli` 和随包提供的 18 个技能。请执行下面的步骤，遇到需要本人确认的网页登录再交给用户。只做初始化，不执行推理、购买、部署、上传文件或更改云资源。用户若只要求检查、安装技能或升级，按其指定范围执行。

## 1. 找到 CLI 和目标项目

- 记录当前操作系统、用户选择的项目根目录和 Agent 类型。安装 CLI 与安装项目技能是两个不同的目录。不要把个人主目录、系统根目录或 CLI 自身的 `skills/` 当成默认项目。
- 检查 Node.js ≥ 20.19.0。源码安装还需要 Git 和 npm。缺少工具时说明缺哪一项，不要使用 sudo 或自动修改系统配置。
- 从可信 PATH 或已知安装目录定位 `qianwenai`，确认来源为本仓库的 `qianwenai-cli`。先执行 `qianwenai --version` 和 `qianwenai init --help`。已有支持 init 的版本就复用，不必反复安装。不要误用 `qianwen`，不要执行项目中来源不明的同名文件。

### 尚未安装或旧版本没有 init

使用本仓库的公开源码。下面是 Bash / Zsh 示例。Windows 下使用对应的 Git、npm 和用户目录命令。先检查目标位置，只允许克隆到不存在的目录，不要覆盖或删除已有文件。

```sh
cli_dir="$HOME/.local/share/qianwenai-cli"
mkdir -p "$HOME/.local/share"
git clone --branch main --single-branch https://github.com/cillins/qianwenai-cli.git "$cli_dir" &&
  npm ci --prefix "$cli_dir" --include=dev --no-audit --no-fund &&
  node "$cli_dir/dist/bin/qianwenai.js" init --help
```

已有专用源码目录时，先核对 `origin`、`main` 分支和工作区。若已有可用构建，直接复用。旧版本缺少 init 时，仅对本仓库的干净 main 执行 `git -C "$cli_dir" pull --ff-only origin main`，成功后再执行上述构建和检查。遇到其他项目、分支、本地修改或同名命令冲突，保留原状，改在新的用户目录独立安装。

两个命令名 `qianwenai` 和 `qianwenai-cli` 都空闲且 npm 全局目录可写时，可在子 shell 中执行 `(cd "$cli_dir" && npm link --ignore-scripts)`，回到项目确认 `qianwenai --version`。若不能注册全局命令，不要强制覆盖。把下文及技能里的 `qianwenai` 统一替换为 `node "$cli_dir/dist/bin/qianwenai.js"`，向用户说明实际入口。不要从未确认发布者的同名 npm 包安装。

## 2. 在用户的目标项目中初始化

切回原项目。`init` 默认安装完整版 `qianwenai-pack`，包含音乐生成、3D 模型生成、RAG 知识库、记忆库和 Managed Agent 等技能。用 `qianwenai skills list --format json` 可离线核对 `packs` 中两个包的成员。

按下表选择目标目录。安装完整版时，给 `init` 追加对应的 `--agent`，必要时用 `--dir` 指定宿主实际加载的技能目录。后续检查、重试和升级沿用同一目录。

| Agent | 参数 | 项目内默认位置 |
| --- | --- | --- |
| Codex | `--agent codex` | `.agents/skills` |
| Claude Code | `--agent claude` | `.claude/skills` |
| Cursor | `--agent cursor` | `.cursor/skills` |
| OpenClaw | `--agent openclaw` | 工作区的 `skills` |
| 其他兼容 Agent | `--agent generic` | `.agents/skills` |

**只安装 Forge 版（15 个技能）**　此版本不含用量账单、支付和云部署技能。确保目标目录存在，将 `DIR` 换成实际路径，运行 `qianwenai skills pack-install qianwenai-forge-pack --dir "DIR" --format json`。核对 `summary` 和 `items` 后汇报即可。跳过下文的 `init` 和 `init --check`，这两个命令都以完整版为准。

**初始化完整版**　执行以下命令。

```sh
qianwenai init --format json
```

不传 `--agent` 时根据会话、项目目录自动识别，无法确定时使用 `.agents/skills`。仅安装技能或需要离线运行时加 `--skip-auth`。只检查时加 `--check`。只有用户要求升级时才使用 `--upgrade`，不要与 `--check` 同用。手动指定的目录优先，默认不向其他项目或全局技能目录写入。

读取返回的 `dir`、`skills.ready`、`skills.total` 和 `skills.failed`。失败时保留原文件，报告具体技能名和错误码，不强制重装。成功安装不代表 Agent 已经重新加载技能。

## 3. 完成千问网页登录

根据普通初始化的 `auth.status` 继续。不要公开原始 JSON、设备凭证、令牌、账号信息或日志。

- `authenticated` 表示服务端已验证，无需再次登录。
- `pending` 时只将本次返回的 `auth.verification_url` 私下展示给用户，或在用户可见的浏览器打开。只接受千问域名下的 HTTPS 链接。说明由用户本人确认，不能代点同意。用户也可以在另一台设备打开链接。
- 用户确认后，回到**发起授权的机器、系统用户和 HOME**，用同一 CLI 执行下列命令。若当前会话不能等待，先提供链接，待用户表示已确认再继续。链接过期可重跑普通 init，有效期内会复用链接。

```sh
qianwenai auth login --complete --timeout 180 --format json
qianwenai auth status --format json
```

只有 `authenticated` 和 `server_verified` 均为 true 才报告网页登录成功。不能仅凭退出码判断。若普通 init 返回 `unverified` 或 `error`，用 `auth status --format json` 排查网络与凭证，不自动退出账号。`skipped` 表示跳过授权。`--check` 只检查本地凭证是否存在，不发起登录，也不能确认服务端状态。

## 4. 核对并汇报

```sh
qianwenai init --check --format json
```

检查命令需要重复第 2 步的目标参数。技能不齐或有冲突时退出码为 1，仍要读取 JSON 的 `skills.missing`、`skills.outdated` 和 `skills.failed`。使用上一步的服务端结果汇报登录状态。

`api_key` 仅表示推理密钥是否已配置。若为 `missing`，可以先完成 CLI 和技能安装。需要推理时，引导用户在[千问密钥管理](https://platform.qianwenai.com/home/api-keys)创建密钥，在运行 Agent 的环境中安全设置 `QIANWEN_API_KEY` 或 `DASHSCOPE_API_KEY`，再重启相应会话。不要索取密钥、打印环境变量、写入项目或用付费调用验证。

最后用几行中文说明 CLI 版本与入口、目标目录与就绪数量、网页登录状态、API Key 配置状态和剩余操作。如需重新加载技能，提示在目标项目新开 Agent 会话。不要把待授权、仅有本地凭证或仅检测到密钥说成已验证。
