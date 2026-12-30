---
name: qianwenai-usage
description: "用 qianwenai 查千问 AI 平台实际用量、调用日志、账单、未付费用、消费限额、免费额度、优惠券、Token Plan 状态、席位和历史订单，或设置用完即停。查可用余额、充值或新购套餐用 qianwenai-payment。"
---

# 用量、权益与账单

若 `qianwenai` 不在 PATH 且仓库已构建，保留当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

按问题选用下列命令。账号数据使用管理登录，身份不明时用 `qianwenai auth status --format json` 检查 `authenticated` 和 `server_verified`。需要登录时按 `qianwenai-ops-auth` 完成网页授权，不要切换账号或索取推理密钥。

## 用了多少，哪些请求失败

```sh
qianwenai usage summary --period month --format json
qianwenai usage payg --period last-month --format json
qianwenai usage breakdown --model qwen-plus --days 7 --granularity day --format json
qianwenai workspace list --format json
qianwenai usage summary --workspace WORKSPACE_ID --period 24h --format json
qianwenai usage payg --workspace WORKSPACE_ID --period week --model qwen-plus --page 1 --page-size 20 --sort-field callSuccessCount --sort-order desc --format json
qianwenai usage logs --period 24h --status 4xx --status 5xx --page 1 --page-size 50 --format json
```

- **账号用量**按 `period`、`pay_as_you_go.models[]` 和 `pay_as_you_go.total` 汇报按量用量与费用。可选 `--period YYYY-MM` 或成对的 `--from YYYY-MM-DD --to YYYY-MM-DD`。单模型 `breakdown` 用 `rows[]`、`total` 看趋势。汇总中的 `free_tier` 和 `token_plan` 反映当前权益，不能反推历史消耗。
- **工作空间用量**用 `workspace list` 的空间 ID 替换 `WORKSPACE_ID`。汇总和明细最多跨 14 天。指定小时预设、时间戳、分钟或小时粒度，或给 `payg` 加模型、分页、排序参数，都会进入空间统计。省略 `--workspace` 时会查默认空间，勿与 `month` 或 `last-month` 混用。核对 `scope.id` 和 `period`。汇总读 `total.request_count`、`total.usage[]`，趋势读 `rows[].usage[]`。保留指标、数值和单位，勿推算费用。
- **按模型分页**用空间模式的 `payg`。可重复给 `--model`，每页 10、20 或 50 个模型，按 `callCount` 或 `callSuccessCount` 排序。读顶层 `models[]`、`totalCount` 和 `hasMore`。`total` 覆盖全部匹配模型，翻页时不要把它重复累加。
- **逐次调用**用 `logs`，可加 `--workspace`。每段至多 14 天。按 `--request-id` 查询时，本地保留空间筛选，忽略模型、状态和日期参数并使用默认时间窗。需要验证其他条件时，逐项复核返回记录。用 `items[].statusCode`、`durationMs`、`model` 和 `usages[]` 汇报。当前 `firstOutputDurationMs` 固定为 0，`errorCode` 固定为 null，不能据此判断首字延迟或失败原因。

## 账单与消费限制

```sh
qianwenai billing overview --format json
qianwenai billing summary --charge-type payg --format json
qianwenai billing breakdown --period month --group-by model --top 10 --format json
qianwenai billing payg-breakdown --granularity day --page 1 --page-size 20 --format json
qianwenai billing total-due --format json
qianwenai billing limit --format json
```

- 核对月账单时，`overview` 和 `summary` 的 `--from`、`--to` 均为 `YYYY-MM`，包含首尾月份。前者按 `cycles[]` 中的月份、币种拆分按量与订阅费。后者看 `settled` 和 `aftertaxAmount`，未出账与已出账金额为零要分开。
- 查费用排行看 `rows[]` 或按期返回的 `slices[].rows[]`，可改用 `--group-by api-key`。`payg-breakdown` 按 `month` 或 `day` 查 `items[].payableAmount`，日明细可用 `--workspace-id` 或 `--api-key-id` 筛选。只用密钥 ID。数据多时先收窄日期，CLI 会先收集再分页。
- 查未付账单看 `balances[].unpaidAmount` 和币种。查按量消费限制看 `status`、`limitAmount`、`alertThreshold`。`billing limit` 只读。

## 当前权益与用完即停

```sh
qianwenai benefit free-tier --model qwen-plus --format json
qianwenai benefit agent-infra free-tier --format json
qianwenai benefit coupon --status active --format json
qianwenai benefit free-tier free-quota-only status --model qwen-plus --format json
qianwenai benefit free-tier free-quota-only set --help
```

权益查询不加日期。查当前额度用 `benefit free-tier`，旧命令 `usage free-tier` 仅供兼容。要取全部模型额度可用 `--all --format json`，不要同时给 `--model` 或 `--models`。按 `items[]` 中的 `modelCode` 或 `name` 分组，保留 `quota` 的精度和单位。一个分组可含多份额度，判断可用量时核对 `instances[]` 各自的 `status`、`currCapacity` 和有效期。模型有效状态为 `eligible`，Agent 资源为 `active`。分组的 `status` 是用完即停开关。优惠券的 `remainAmount` 和 `endTime` 只反映账户权益，特定订单可用券以预览为准。

修改前先查 `status`、`canSwitch`，确认目标模型和开关方向。关闭后免费额度耗尽可能继续按量扣费。仅在用户明确授权后，将上面的 `status` 子命令换成 `set on` 或 `set off`，保留筛选项并加 `--confirm`。范围三选一，单个用 `--model`，多个用 `--models` 加逗号分隔的 ID，只有明确要求全部时用 `--all`。

读取 `outcome` 和存在时的 `items[].before`、`after`。遇到 `unverified`、失败或中断，只用原范围回查开关，批量指定时逐个查。缺失的模型仍未核实，勿自动重写。

## 订阅、席位与历史订单

```sh
qianwenai subscription status --format json
qianwenai subscription tokenplan status --edition individual --format json
qianwenai subscription tokenplan seats --status active --page 1 --page-size 20 --format json
qianwenai subscription tokenplan addons list --edition team --format json
qianwenai subscription orders --type purchase --page 1 --page-size 20 --format json
```

区分 `individual` 和 `team` 的 `status`、`period`、`autoRenew.enabled`。个人额度按返回的周、月窗口分别报告。筛选团队席位用 `--seat-type` 加 `standard`、`pro` 或 `max`，不要同时给旧参数 `--spec-type`。团队席位看 `items[].assignment` 和 `cycle.surplusValue`，加油包看 `items[].remainingCredits`。关闭自动续费时将 `period.end` 报为到期日，续费状态未知时不要承诺下期重置。历史订单看 `orders[]`，当前订单的支付结果用 `qianwenai-payment` 核实。

## 汇报范围

分别读取标准输出 JSON、标准错误和退出码。注明查询范围、时间、单位与币种，账号、成员、密钥和订单标识脱敏。需要全量时，按返回的 `totalCount`、`pagination` 或席位的 `page` 逐页取全。有未读页、`diagnostics` 报错或结果不完整时说明缺口。空页只表示本页无匹配，未知值不补零。
