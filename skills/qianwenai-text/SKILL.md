---
name: qianwenai-text
description: "用户明确要通过千问、Qwen 或 qianwenai 进行纯文本问答、写作、摘要、翻译、代码生成、多轮对话或获取工具调用建议时使用。普通写作和编程无需触发，读图或视频请用 qianwenai-vision。"
---

# 用千问处理文本

推理会把提示词和上下文发送给模型，可能消耗额度或计费。用户只问用法时给出命令即可。实际调用和私密文本外传限于用户授权范围，范围不清时先询问。不要把密钥放进命令、提示词或回复。

若 `qianwenai` 不在 PATH，保持当前工作目录，改用 `node` 加本仓库 `dist/bin/qianwenai.js` 的绝对路径。

## 构造一次请求

单轮用位置参数说明任务和输出格式。多轮需自行带上必要历史，将按顺序排列的 `messages` 放入 JSON 对象。以下示例按需选一个。

```sh
qianwenai chat create "用两句话向初学者解释哈希表，举一个例子。" --max-tokens 512 --format json
qianwenai chat create --request '{"messages":[{"role":"user","content":"主角名叫小雨。"},{"role":"assistant","content":"记下了。"},{"role":"user","content":"用这个名字写一句开场白。"}]}' --format json
```

- 指定模型用 `--model`，未指定时可沿用 CLI 默认值。`--max-tokens` 接受正整数，`--temperature` 的取值依据模型能力。
- 长文本或私密材料优先通过 `--request -` 从标准输入传 JSON，也可用 `--request @request.json` 读取已准备好的请求。含 `messages` 时省略位置提示词。遇到 `PARAM_LAYER_CONFLICT`，删除快捷参数与请求体中重复的设置。

## 提取结果

- 要取单个 JSON 对象，让脚本捕获标准输出，省略 `--stream` 和请求体中的 `stream`。读取 `data.content`、`data.finish_reason` 及可用的 `meta.usage`。CLI 不会自动执行 `data.tool_calls` 中的工具调用。先验证工具和参数，按用户授权决定是否执行。
- 标准输出是交互终端或显式加 `--stream` 时，JSON 按行输出。依次拼接正文 `delta`，跳过带 `reasoning: true` 的行，读取末行 `meta`。中途失败或结束原因为 `length` 时说明结果不完整。
- 非零退出时检查标准错误的 `error.code` 和 `error.message`。`AUTH_REQUIRED` 时检查运行环境是否已配置推理密钥，如 `QIANWEN_API_KEY` 或 `DASHSCOPE_API_KEY`。超时后说明结果未知，避免自动重发造成重复计费。
