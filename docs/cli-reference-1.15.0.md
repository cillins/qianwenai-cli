# 千问 CLI 1.15.0 接口巡检

2026-12-30 核对[官方 CLI 参考文档](https://platform.qianwenai.com/docs/api-reference/preparation/cli)、本项目 0.9.0 和原 1.13.0 清单。**新增的 5 条命令和 9 项用量参数本地均已实现。** 迁移脚本时最需要核实的是日志筛选范围、用量统计对象和 JSON 字段。

## 如何读差异

`npm run check:upstream` 比较[官方 Markdown](https://platform.qianwenai.com/docs/api-reference/preparation/cli.md) 与 `scripts/cli-coverage.txt`。每个命令内的长参数去重，同名参数跨命令分别计数。首次运行退出 1，结果如下。没有整条命令章节消失。

| 范围 | 1.13.0 命令 / 参数 | 1.15.0 命令 / 参数 | 变化 |
| --- | ---: | ---: | --- |
| 模型、文档、认证、工作空间 | 10 / 27 | 10 / 27 | 名称一致 |
| 对话、媒体、任务 | 8 / 65 | 8 / 65 | 名称一致，本地媒体差异见下文 |
| 用量 | 5 / 29 | 5 / 34 | 新增 9 项，弃用入口不再列出 4 项 |
| 权益 | 0 / 0 | 5 / 28 | 已实现，本次纳入清单 |
| 账单、订阅 | 13 / 71 | 13 / 71 | 名称一致，席位有旧拼写 |
| 配置、诊断、补全、版本、更新 | 9 / 8 | 9 / 8 | 名称一致 |
| 插件、通用 API、技能市场 | 10 / 19 | 10 / 19 | 名称一致 |
| 云栖活动、工单 | 9 / 39 | 9 / 39 | 名称一致 |
| **合计** | **64 / 258** | **69 / 291** | **59 条命令的参数集合不变，5 条变化，5 条新增** |

69 个章节包含 68 条可用命令和 1 个弃用提示。291 项中，290 项在本地同名，视频首帧有 1 项映射。清单更新后在线检查退出 0。`npm run build` 后运行 `npm run check:commands` 可离线核验真实帮助。两项检查都无法证明时间窗口、默认模型或响应结构一致。

## 上游新增及接入状态

下表列出所有新增的命令和参数。权益命令见 `src/commands/benefit/index.ts`、`src/services/benefit-service.ts`，用量入口见 `src/cli.ts` 和 `src/commands/usage/`。

| 命令 | 新增长参数 | 本地处理 |
| --- | --- | --- |
| `benefit free-tier` | `--model --models --all --status --page --page-size --format` | 按模板汇总，额度数值为十进制字符串，核对单位 |
| `benefit free-tier free-quota-only status` | `--model --all --page --page-size --format` | 读取开关和 `canSwitch` |
| `benefit free-tier free-quota-only set` | `--model --models --all --confirm --format` | 位置参数为 `on` 或 `off`。范围三选一。本地非交互写入即使单模型也要求确认，保留该保护 |
| `benefit agent-infra free-tier` | `--status --page --page-size --all --format` | 使用独立的 Agent 资源范围 |
| `benefit coupon` | `--status --type --page --page-size --all --format` | 默认查有效券，支持券种筛选 |
| `usage summary`、`usage breakdown`、`usage logs` | 各加 `--workspace` | 解析业务空间 ID，指定空间找不到时拒绝查询 |
| `usage payg` | `--workspace --model --page --page-size --sort-field --sort-order` | 可重复传入模型 ID，分页与排序只作用于明细，合计覆盖所有匹配模型 |

## 参数或行为差异与建议

| 优先级 | 影响与证据 | 后续验收建议 |
| --- | --- | --- |
| P1 日志筛选 | [官方日志](https://platform.qianwenai.com/docs/api-reference/preparation/cli#usage-logs)默认回溯 336 小时，每页最多 50 条，请求 ID 与其他筛选取交集。本地从七天前的零点开始，单页最多 100 条，按网关每批 50 条合并。`--request-id` 保留空间，但覆盖日期、模型和状态条件。见 `src/commands/usage/logs.ts`、`tests/commands/usage/logs.test.ts`。 | 先用固定时钟、相冲突的 ID 和筛选条件及 50/51/100 条分页验证两种行为。对依赖旧优先级的脚本提供迁移方案后再改默认值。 |
| P1 日志字段 | `src/services/usage-service.ts` 的 `normalizeUsageLogItem` 输出 `usages[]`，官方示例读取 `usage`。本地首字耗时固定为 `0`，错误码固定为 `null`，缺失状态也可能显示为 0。 | 先核对脱敏网关样本，覆盖真实零值、缺字段、失败仍有用量三种情况。迁移时保留已有键，区分缺失与实测值。 |
| P1 统计对象和历史数据 | [官方汇总](https://platform.qianwenai.com/docs/api-reference/preparation/cli#usage-summary)省略选项时查询默认空间近一周的按量用量，并列个人版 Token Plan 历史及采集状态。本地普通日期查询走账号账单，默认本月。空间模式的 `summary` 返回顶层 `scope/period/total` 和权益快照，缺 `token_plan_usage.rows[]` 及采集状态。`payg` 的 `models/total/totalCount/hasMore` 在顶层，官方放在 `pay_as_you_go` 内。见 `src/services/usage-telemetry.ts`。 | 优先接入可核实的个人历史与采集告警。分别对账号、默认空间、指定空间和部分采集失败做 JSON 契约测试。不能用余额或当前权益倒推历史。 |
| P2 查询时间 | `src/commands/usage/workspace.ts` 按跨度限制 14 天，未限制显式开始日期距今的天数。`--days` 经 `src/utils/date.ts` 从首日本地零点算起，官方按当前时刻回溯。 | 固定在本地中午，分别验证 1 天、14 天、15 天和超过 14 天前的短区间。月度账号查询单独保留。 |
| 已处理 额度入口 | [官方旧入口](https://platform.qianwenai.com/docs/api-reference/preparation/cli#usage-free-tier)只提示迁移，原有的 `--from --to --period --format` 不再列在该节。本地仍支持这 4 项并输出 `free_tier`。 | 帮助、汇总页和用量技能引导至 `benefit free-tier`。去掉日期选项，读取 `items[].quota`。旧参数单独做离线检查。 |
| 已处理 席位与补全 | [席位筛选](https://platform.qianwenai.com/docs/api-reference/preparation/cli#subscription-tokenplan-seats)推荐 `--seat-type`，旧名 `--spec-type` 已弃用。原清单已使用新名。 | 本地保留两种拼写且互斥，错误指出实际输入的选项。补齐席位和空间选项，并按命令区分权益、日志、订单的补全值。 |

## 有意保留的本地扩展

- **媒体**。官方图像默认 `qwen-image-3.0-pro`，本地生成和编辑默认 `qwen-image-3.5`，支持的型号见 `models capabilities`。视频首帧把 `--image` 改为 `--first-frame`，仅限 `video generate`。官方视频默认使用 HappyHorse，本地默认用 HappyWan，文档或链接参考默认用万相 3.0，另有尾帧、多素材和输出选项。官方音乐默认用 Fun-Music，本地默认用 HappyShrimp 2.0，使用原 `--no-stream` 时显式选 `fun-music-v1`。详见 [README](../README.md#视频生成与参考素材) 和 `src/services/` 下的模型能力表。
- **本地命令**。另有 `init`、登录别名、`skills list`、18 条 RAG、12 条记忆、62 条托管智能体命令，以及账单汇总、费用拆分、支付结果和订阅状态查询。它们不进入上游清单。`version` 和 `update` 还显式注册了 `--format`，版本检查跟随本项目的 npm 包。

## 18 项内置中文技能

[官方技能市场](https://platform.qianwenai.com/docs/api-reference/preparation/cli#技能市场)列出搜索、单项安装和整包安装接口，没有与本项目逐项对应的技能目录。官方通过插件提供市场命令。本项目内置市场命令和离线包，显式安装官方插件后由插件接管市场命令。本地按使用场景核对，各行名称省略 `qianwenai-` 前缀。

| 技能 | 核验结果 |
| --- | --- |
| `model-selector`、`docs`、`ops-auth` | 模型目录、文档、设备登录参数可用。认证判断读取 `authenticated`，另有离线能力查询 |
| `text`、`vision`、`audio-tts`、`audio-asr`、`3d-generation` | 对话、视觉输入、语音和 3D 命令参数匹配，默认模型与本次文档一致 |
| `image-generation`、`video-generation`、`music-generation`、`task` | 示例遵循本地媒体默认值、首帧命名及 `--save-last-frame` |
| `usage`、`payment` | 用量技能覆盖 5 条权益命令，已补空间分页、旧入口迁移、日志限制和席位参数。支付技能另有本地原单回查 |
| `rag`、`memory`、`managed-agent`、`cloud-deploy` | 前三项使用本地扩展。云部署使用独立工具与随包检查脚本，无需增加千问部署子命令 |

对照 `README.md`、`skills.md`、`package.json` 的 `files` 和 `src/services/bundled-skills.ts`，18 份技能齐全。静态核对了技能中以 `qianwenai` 开头的 142 条独立示例（续行合并），命令路径和长参数均能匹配本地注册表。`npm run check:skills` 离线验证 15 项与 18 项两个包的安装及冲突保护。本次未使用真实账号查询、推理、修改权益或发起支付。
