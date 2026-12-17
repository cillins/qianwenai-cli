---
name: qianwenai-3d-generation
description: "用千问平台的 Tripo 模型和 qianwenai 从文字或单张图片生成 3D 模型，设置纹理质量并保存 GLB 与预览图。仅需二维渲染图时用图像生成，已有任务 ID 时用 task get 取回结果。"
---

# 从文字或单张图片生成 3D 模型

适用于需要可下载、可旋转查看的三维资产，或想了解相应命令的请求。若“3D 效果”可能只指一张立体风格的图片，先区分交付物。编辑已有网格、模型格式转换和多视图重建超出这个命令的范围。

## 触发示例

- “用千问生成一把浅橡木扶手椅，保存 GLB 和预览图。”
- “用 Tripo 把这张陶瓷花瓶照片做成 3D 模型，纹理要精细。”
- “给我一条从文字生成 3D 台灯的异步命令，只写命令，别提交。”

## 选择输入并提交

实际生成会向平台发送输入并可能计费。只问用法时给出命令即可。推理需要有模型权限的 API Key，默认模型为 `Tripo/Tripo-P1.0`。若找不到 `qianwenai`，在当前目录用 `node` 加仓库 `dist/bin/qianwenai.js` 的绝对路径替换命令名。

按需求选一条，位置提示词和 `--image` 二选一。纹理质量 `--texture-quality` 可选 `standard` 或 `detailed`。模型和预览可能是多个文件，优先选用未占用、以 `/` 结尾的输出目录。

```sh
qianwenai model3d generate "浅橡木扶手椅，弧形靠背，四条细腿" --out ./chair/ --format json
qianwenai model3d generate --image ./vase.jpg --texture-quality detailed --out ./vase/ --format json
qianwenai model3d generate "黄铜底座的绿色玻璃台灯" --no-wait --format json
```

- `--image` 接受单张本地图片或服务端可访问的 HTTPS 图片链接。本地图片使用按量 Key 上传至临时 OSS。Token Plan 不支持这条命令的本地图片上传，遇到 `LOCAL_UPLOAD_UNSUPPORTED` 时可改用用户提供的可访问链接，仍需核实模型权限。不要擅自切换计费方式或公开图片。
- 使用 `--request @model.json` 提供原生 `input` 时，选择 `input.prompt` 或 `input.image`，省略位置提示词和 `--image`。JSON 内的本地路径不会自动上传。已有 `parameters.texture_quality` 时省略 `--texture-quality`。

## 取回与验收

默认最多等待 900 秒，可用 `--timeout` 指定秒数。使用 `--no-wait` 提交成功（退出码 0）或等待超时（退出码 8）时，记录 `data.task_id`，将下方 `TASK_ID` 替换为原值并重新指定下载目录。

```sh
qianwenai task get TASK_ID --out ./lamp/ --format json
```

- 每次查询只取一次状态。`data.task_status` 为 `PENDING` 或 `RUNNING` 时稍后按原 ID 再查。下载失败优先取回原任务，避免重复提交产生费用。
- `SUCCEEDED` 时检查 `data.files[]`。按 `type` 区分模型 `model` 和可选的预览图 `preview`，逐个核实 `path` 指向的文件存在且非空，交付本地路径。仅有预览图时说明缺少模型。临时链接会过期，避免公开签名参数。
- 生成命令报错时查看标准错误里的 `error.code` 和 `error.message`。用 `task get` 查到 `FAILED` 时查看 `data.code`、`data.message`。遇到 `AccessDenied` 时核对业务空间、密钥权限和 Tripo 模型开通状态。
