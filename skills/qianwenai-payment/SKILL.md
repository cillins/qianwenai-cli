---
name: qianwenai-payment
description: "用 qianwenai 查询千问 AI 平台可用余额、充值记录和支付结果，办理支付宝充值，查看 Token Plan 报价或新购个人版、团队版。账单、剩余额度和已有订阅状态用 qianwenai-usage。"
---

# 余额、充值与 Token Plan 新购

若 `qianwenai` 不在 PATH 且仓库已构建，保留当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

逐项处理用户明确要求的操作。询价、查余额、查订单或报告已付款时只查询。余额低、额度耗尽、403 都不能单独证明欠费。新购流程不用于续费、升级、退款或向其他商户付款。

## 核对身份和交易范围

```sh
qianwenai auth status --format json
```

公开套餐目录可匿名查。涉及账号时核对 `authenticated`、`server_verified` 均为真且 `user.aliyunId` 与目标一致。需登录时使用 `qianwenai-ops-auth` 的网页授权流程。身份不明时停止交易，不自动换账号。

每次创建订单前，提醒用户核对 AI 整理的交易信息，展示脱敏账号、操作、金额、币种、支付方式及下文对应的选项。明确询问是否按此方案执行一次。用户确认后立即复查账号，条件变化则原确认失效。一次确认只允许一次提交，即使零元订单也要确认。不要把 CLI 的 `--confirm` 当作用户授权。

## 查余额或充值

```sh
qianwenai billing balance summary --format json
qianwenai billing balance recharge-history --range 7d --page 1 --page-size 10 --format json
qianwenai billing balance recharge --help
qianwenai billing balance recharge result --help
```

余额读取 `availableAmount` 和 `currency`。充值记录按上海时区查询，`--range` 可选 `1d`、`3d`、`7d`、`30d`，按 `totalCount` 翻页查看 `records[]`。记录不含充值订单号，不能用相同金额认定某单已到账。

- 只需打开充值页时，征得用户同意后执行 `qianwenai billing balance recharge --format json`。按 `opened` 报告浏览器是否打开，必要时提供返回的 `rechargeUrl`。
- 指定金额时，先确认用户给出了唯一、精确的人民币正数，最多两位小数，不猜测或四舍五入。说明会创建一笔支付宝充值订单。获得上述确认后，仅执行一次 `qianwenai billing balance recharge --channel alipay --amount <金额> --format json`。这条命令直接创建订单，没有预览步骤。
- 核对 `type=recharge`、`channel=alipay`、`amount`、`currency=CNY`、`rechargeOrderId` 和 `status=pending`，再按下文交付支付链接。
- 查原单用 `qianwenai billing balance recharge result --recharge-order-id <原充值订单号> --format json`。核对返回的 `rechargeOrderId`。仅 `status=DONE` 表示已到账，`FUND_FAILED` 和 `CANCEL` 分别表示扣款失败和订单取消。处理中、超时、中断或未知状态都按尚未确认到账处理。

## 给 Token Plan 报价

只问个人版月价时，查公开目录即可。若还问余额，另查已验证账户的余额，两项可以独立完成。

```sh
qianwenai subscription tokenplan list --edition individual --billing-cycle monthly --format json
```

区别原价 `listPrice` 和促销价 `promoPrice`，`sections[].rows[].price` 对应活动价。只问目录价格时不进入购买流程。需要查可用模型时加 `--include-models`。

只有需要核实个人优惠、抵扣和应付金额时才选择对应的预览命令，先核对登录身份。

```sh
qianwenai subscription tokenplan purchase token_plan_individual_standard --billing-cycle monthly --channel alipay --no-auto-renew --no-coupon --balance-deduction 0 --preview --format json
qianwenai subscription tokenplan purchase token_plan_team --standard-seat-count 2 --billing-cycle yearly --channel alipay --no-auto-renew --no-coupon --balance-deduction 0 --preview --format json
```

1. 从 `sections[].rows[]` 取 `type`、单价和可购状态，注意 `completeness` 与各版的 `diagnostics`。目录价仅供参考，未登录不能核实个人购买资格。个人版可选月、季、年，团队版仅月、年。团队按 `--standard-seat-count`、`--pro-seat-count`、`--max-seat-count` 指定各档人数，共 1–150 席。
2. 只预览用户要看的方案。示例不续费、不用券、不抵余额。需要比较优惠时从预览的 `availableCoupons[]` 选取 ID，用 `--coupon` 替换 `--no-coupon`。按用户选择设置余额抵扣和 `--auto-renew` 或 `--no-auto-renew`。任何选项改变都要重新 `--preview`。
3. 检查 `eligibility`、`deductionValid`、`fundingPlan`。逐项说明版本、周期、席位、自动续费、`selectedCoupon` 对应的优惠、订单金额 `orderAmount`、余额抵扣 `fundingPlan.cashDeduction` 和支付宝应付 `fundingPlan.externalPayable`。使用十进制金额，核对两部分之和与订单金额相符。报价请求到此结束。

## 新购及原单核查

说明提交会创建订单并发起支付，余额可能直接扣除，自动续费可能产生后续费用。仅在用户明确确认完整方案且复查通过后，保留最终预览中的所有选项，用 `--confirm --preview-amount <orderAmount>` 替换 `--preview`。金额取该次预览的订单金额，不能填支付宝应付金额。必须显式传入券选择和 `--balance-deduction`，无抵扣填 `0`。

分别检查退出码、标准输出 JSON 和标准错误。即使退出码为 8，也可能已经有订单。看 `stage`、`status`、`paymentOrderId`、`paymentAttempted` 和 `settlementDrifted`。结算变化或状态不明时停止支付，先核对原单。

```sh
qianwenai subscription tokenplan payment-result --help
qianwenai subscription orders --type purchase --page 1 --page-size 20 --format json
qianwenai subscription tokenplan status --format json
```

用 `qianwenai subscription tokenplan payment-result <paymentOrderId> --format json` 查询原支付单，勿用子订单号代替。核对 `orderId` 后，`succeeded` 表示付款成功，`failed` 或 `cancelled` 分别表示失败或取消，`pending`、`timed_out`、`unknown` 均未确认成功。另查订阅中对应版本的 `status`、`period` 和 `autoRenew.enabled`，核实生效情况。团队订阅可见也不能证明每个席位都已分配。

## 交付链接和处理异常

仅当本次订单信息相符且确需用户付款时，私下提供创建响应中 CLI 校验过的原始 `paymentUrl`，由用户本人核对并完成支付宝操作。不要拼接、替换或转发链接，不索取密码、验证码、令牌或密钥。不要把支付链接、完整订单号或原始响应写入文件、日志或长期记忆。

遇到超时、断网、中断、响应缺失或用户看不到链接时，不自动重试创建或支付。先查同账号原单。缺少可信订单号时用历史记录辅助核查，仍无法确认就说明不确定性并提醒用户避免重复付款。重新下单须另获明确确认。
