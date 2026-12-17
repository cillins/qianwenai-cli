---
name: qianwenai-model-selector
description: "用 qianwenai 查询和比较千问模型。适用于选型、查输入输出类型、上下文长度、公开单价、下线时间，以及核对 CLI 支持的生图和视频参数。历史用量与实际账单交给 qianwenai-usage。"
---

# 选择千问模型

先确定输入、目标输出、规模和优先条件。例如，读截图要筛选图片输入和文字输出，编辑截图则要支持图片输入和图片输出。只做选型时无需试跑推理、上传样本或更改套餐。

若 `qianwenai` 不在 PATH，保持当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

## 按问题查询

只查本地生图或视频生成参数时可离线运行。按需将 `video` 换成 `image`。结果中的 `models[].flags` 列出快捷参数，`account_checked: false` 表示尚未核验账号权限和线上可用性。

```sh
qianwenai models capabilities --output video --format json
```

在线目录需要管理登录。按类型用 `list`，已知关键词用 `search`。从返回的 `models[].id` 选取候选，替换 `MODEL_ID` 查询详情。

```sh
qianwenai models list --input image --output text --all --verbose --format json
qianwenai models search "tts" --all --format json
qianwenai models info MODEL_ID --format json
```

`info` 直接返回模型对象。核对 `modality`、`features`、`context` 和 `rate_limits`，留意 `lifecycle.offline_time`。生图和视频生成还要与本地支持的型号取交集。目录可见不保证当前推理密钥可调用。

## 给出建议

- 给出首选型号、满足的条件和一个可能改变选择的限制。若有备选，说明在什么条件下更合适。
- 按量估价先核对 `pricing` 的单位和适用档位。分别计算输入、输出费用，图片按张、视频按对应分辨率和秒数计算时注明假设。`pricing.summary` 的最低价仅供初筛。缺价时标明未知，套餐权益另查。
- 查不到型号时检查拼写和筛选条件。若标准错误中的 `error.code` 为 `AUTH_REQUIRED` 或 `TOKEN_EXPIRED`，用 `qianwenai-ops-auth` 处理管理登录。未查到的数据不要推测，也不要用付费试调代替查询。
