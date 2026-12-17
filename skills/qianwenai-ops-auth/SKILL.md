---
name: qianwenai-ops-auth
description: "处理 qianwenai 的网页登录、登录状态、退出和推理 API Key 设置，排查千问 AI 平台的 AUTH_REQUIRED、401、权限与端点问题。"
---

# 登录与推理凭证

若 `qianwenai` 不在 PATH 且仓库已构建，保留当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

先确认报错来自哪条命令。管理登录与推理密钥各自独立，可能属于不同账号。文档搜索和离线模型能力查询无需登录。不要因一次报错自动退出、换账号、换密钥或改变计费方式。

## 查管理登录状态

用量、账单、权益、订阅、充值和工作空间等账号操作使用网页登录。

```sh
qianwenai auth status --format json
```

- 即使退出码为 0，`authenticated: false` 也表示未登录或已过期。只查状态时直接报告，不发起授权。
- `authenticated: true` 且 `server_verified: true` 才表示服务端已验证。按需报告脱敏的 `user.aliyunId` 和 `token.expires_at`。
- 仅前者为真时，依据 `warning` 区分网络问题与服务端拒绝。说明身份尚未核实，先排查网络或会话，暂停账号变更和交易。

## 完成网页登录

用户需要登录时，交互终端可执行 `qianwenai auth login`。代理或无交互终端先初始化一次。

```sh
qianwenai auth login --init-only --format json
```

读取标准输出的 `events[]`。遇到 `already_authenticated` 直接复查状态。遇到 `device_code`，将本次返回的 `verification_url` 和有效期 `expires_in`（秒）私下交给用户，由用户在浏览器中核对账号并授权。不要转发给他人、读取待授权文件或重复初始化。

在同一台设备、同一系统用户下接续本次授权，CLI 会自行轮询。

```sh
qianwenai auth login --complete --timeout 180 --format json
qianwenai auth status --format json
```

确认 `events[]` 中的 `success`，再核实登录状态和目标账号。`expired` 后旧链接失效，仍需登录时才重新初始化。`error` 或中断时先查状态，勿循环登录。恢复后可重试原只读查询一次，写操作先核查原结果。

仅在用户明确确认要退出该账号时执行 `qianwenai auth logout --format json`。它会清除本地管理凭证并尝试撤销服务端会话。再次检查 `authenticated`，不要据此宣称推理密钥已失效。

## 设置或排查推理 API Key

对话、图像、视频、音频、音乐、3D 和任务查询使用推理密钥。请用户在[千问 AI 平台密钥管理](https://platform.qianwenai.com/home/api-keys)创建合适的密钥，通过本机密钥管理工具向运行 CLI 的进程注入 `QIANWEN_API_KEY` 或 `DASHSCOPE_API_KEY`。仅保存到项目 `.env` 不会让 CLI 自动加载。

1. 按优先级检查来源是否已设置。依次为显式 `--api-key`、`QIANWEN_API_KEY`、`DASHSCOPE_API_KEY`、全局配置 `model.api_key`。只报告来源和有无。不要索取、回显或记录密钥、令牌、验证码，也不要把真实密钥写进命令行、仓库或聊天。
2. 排查 401 时检查密钥来源和目标端点。环境变量 `QIANWEN_ENDPOINT` 优先于全局 `model.endpoint`。无覆盖时，CLI 将 Token Plan 密钥路由到套餐网关，普通按量密钥走 DashScope。遇到不明端点先停止，避免发送凭证或素材。
3. 遇到 403 或 `AccessDenied` 时核对模型权限、套餐支持范围和密钥所属业务空间。不要仅凭状态码判断欠费。核对本地模型适配可用以下命令。

```sh
qianwenai models capabilities happywan --format json
```

`account_checked: false` 表示没有验证账户权限。只有用户授权实际推理及可能的费用时，才用其选定的模型和密钥验证。已提交的生成任务优先查询原任务，避免重复计费。
