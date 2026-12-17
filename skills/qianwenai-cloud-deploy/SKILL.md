---
name: qianwenai-cloud-deploy
description: "为阿里云中国站的应用做离线发布预检，使用 ROS、ECS、OSS 规划、部署、更新、验证或清理服务。"
---

# 将应用发布到阿里云

先区分只做方案、新建资源、更新应用和清理资源。未确定云平台时先交付本地检查与方案。以下操作针对阿里云中国站的 Linux ECS，其他平台按用户指定的工具处理。

`qianwenai` 没有部署子命令。`api call` 受平台网关限制，无法据此确认云资源权限，勿用写请求试探。只需核对功能时可看 `qianwenai --help`，找不到命令时可用 `node "/absolute/path/to/repo/dist/bin/qianwenai.js" --help`。实际发布独立使用阿里云 CLI 3.x 和 ossutil 2.x。

## 本地预检与发布方案

1. 确认项目、目标环境和具体版本。对于仓库链接，在独立目录取得指定版本。先检查构建脚本、锁文件和运行要求，在隔离环境构建并测试。静态站只打包发布目录，后端确认启动入口、运行时、端口、健康检查和持久化目录。区分已有数据库与新建 RDS，明确备份、迁移和回滚路径。
2. 把 `SKILL_DIR` 设为本文件所在目录，`PACKAGE` 设为待发布 ZIP 的绝对路径。用 Python 3.9+ 标准库只读检查，无需登录。

```sh
python3 -I -B "$SKILL_DIR/scripts/check_release.py" "$PACKAGE"
```

通过时保存 JSON 中的 `sha256`、`bytes`、`files` 与 `expanded_bytes`。非零退出时修复并重新打包。脚本适用于存储或 Deflate 压缩的 ZIP，限 64 MiB、4096 项、单文件解压后 32 MiB、合计 256 MiB。它检查异常路径、链接、常见凭据文件和部分密钥特征。仍需复核发布清单、嵌套归档和配置，其他格式按项目工具验证。不要上传整个工作区。

3. 交付方案时列出账号与地域、版本摘要、现有和拟新增资源、访问范围、费用及未知项、停机影响、回退条件。仅做预检到此结束，不调用云服务。

## 核对云环境

仅在获准访问目标账号后进行。以下变量均应从可信配置、用户选择或已核实的回执取得。逐条执行，缺值、报错或身份不符时停止相关操作。分别指定 `PROFILE` 和 `OSS_PROFILE`，不假定同名配置对应同一身份。凭据通过本机授权或角色提供，勿索取、打印或保存密钥、签名链接和完整响应。

```sh
aliyun version
aliyun sts GetCallerIdentity --profile "$PROFILE" --region "$REGION"
aliyun ros ListStacks --profile "$PROFILE" --RegionId "$REGION" --StackName.1 "$STACK_NAME"
```

核对账号、角色、地域和准确栈名，禁用通配符。已有栈按部署记录核对唯一的 `STACK_ID`，禁止自动接管或重建。清理时跳到最后一节。上传前确认目标桶归属、地域、权限和版本控制状态。

```sh
ossutil api get-bucket-info --profile "$OSS_PROFILE" --region "$REGION" --bucket "$BUCKET"
ossutil api get-bucket-versioning --profile "$OSS_PROFILE" --region "$REGION" --bucket "$BUCKET"
```

## 新建 ROS 栈

使用项目已审阅的 ROS 模板，`TEMPLATE_URL` 为同地域、私有且内容固定的 `oss://桶名/对象键`。需允许 ROS 读取。缺模板时先根据现有网络、镜像、实例角色及应用生成候选模板供审查。只开放获准的来源和端口。以下示例使用模板默认参数、按量 ECS。若要传值，在估价与创建命令中加入相同的 `--Parameters.1.ParameterKey` 和 `--Parameters.1.ParameterValue`，按序递增，仅传非机密参数。

```sh
aliyun ecs DescribeAvailableResource --profile "$PROFILE" --RegionId "$REGION" --DestinationResource InstanceType --InstanceChargeType PostPaid
aliyun ros ValidateTemplate --profile "$PROFILE" --RegionId "$REGION" --TemplateURL "$TEMPLATE_URL"
aliyun ros GetTemplateEstimateCost --profile "$PROFILE" --RegionId "$REGION" --TemplateURL "$TEMPLATE_URL"
```

核对所选可用区、规格、磁盘和可选 RDS 的库存及配额。按[询价结果](https://help.aliyun.com/zh/ros/developer-reference/api-ros-2019-09-10-gettemplateestimatecost)逐项展示币种、计费周期及金额，单列流量、快照和 OSS 等浮动费用。缺报价的项目保留为未知。确认用户授权涵盖资源、费用及对外暴露范围再创建。为这次请求生成并记录唯一 UUID 作为 `CREATE_TOKEN`。

```sh
aliyun ros CreateStack --profile "$PROFILE" --RegionId "$REGION" --StackName "$STACK_NAME" --TemplateURL "$TEMPLATE_URL" --ClientToken "$CREATE_TOKEN"
```

记录返回的 `StackId`。若[创建请求](https://help.aliyun.com/zh/ros/developer-reference/api-ros-2019-09-10-createstack)超时，先按原名查栈并核对请求，避免重复创建。轮询下列状态直至 `CREATE_COMPLETE` 或到达约定时限。失败或回滚时查资源事件、残留和费用，不自动删除。

## 发布或更新应用

新栈与存量栈都先核对资源，锁定唯一目标 `INSTANCE_ID`。存量栈需处于稳定状态，记录当前服务版本，确认没有并行发布。模板已发布目标版本时直接验收。

```sh
aliyun ros GetStack --profile "$PROFILE" --RegionId "$REGION" --StackId "$STACK_ID" --output cols=StackId,StackName,Status
aliyun ros ListStackResources --profile "$PROFILE" --RegionId "$REGION" --StackId "$STACK_ID"
```

在上传范围、费用和应用切换均获授权后，复核包摘要。使用全新的 `OBJECT_KEY`，例如 `releases/项目名/版本号/摘要.zip`。以下[上传方式](https://help.aliyun.com/zh/oss/developer-reference/put-object)限从未开启版本控制的私有桶。版本控制已开启或暂停时，[禁止覆盖选项会失效](https://help.aliyun.com/zh/oss/developer-reference/putobject)，应改用项目已有的不可变发布流程。发现同名冲突立即停止。

```sh
ossutil api put-object --profile "$OSS_PROFILE" --region "$REGION" --bucket "$BUCKET" --key "$OBJECT_KEY" --body "file://$PACKAGE" --forbid-overwrite true
ossutil api head-object --profile "$OSS_PROFILE" --region "$REGION" --bucket "$BUCKET" --key "$OBJECT_KEY"
```

核对远端字节数。以下适用于已启用云助手的实例。`DEPLOY_COMMAND` 是项目已审阅、无密钥的 Linux 发布命令全文，`RUN_AS` 是有发布权限的低权限用户。命令需用实例角色读取指定对象、比对 SHA-256、解压至全新目录、试运行后原子切换版本，并保留旧版。缺少发布命令时先按这些要求准备并审核，禁止执行包内未知脚本。数据库迁移需单独评估可逆性。每次发布用新的 UUID 作为 `UPDATE_TOKEN`。

```sh
aliyun ecs RunCommand --profile "$PROFILE" --RegionId "$REGION" --InstanceId.1 "$INSTANCE_ID" --Type RunShellScript --Username "$RUN_AS" --ContentEncoding PlainText --CommandContent "$DEPLOY_COMMAND" --ClientToken "$UPDATE_TOKEN"
```

取[云助手](https://help.aliyun.com/zh/ecs/developer-reference/api-ecs-2014-05-26-runcommand)返回的 `InvokeId` 作为 `INVOKE_ID`。限时查询该实例的[执行结果](https://help.aliyun.com/zh/ecs/developer-reference/api-ecs-2014-05-26-describeinvocationresults)，仅在 `InvocationStatus=Success` 且 `ExitCode=0` 后进入验收。结果不明时先查状态，勿盲目重发。

```sh
aliyun ecs DescribeInvocationResults --profile "$PROFILE" --RegionId "$REGION" --InvokeId "$INVOKE_ID" --InstanceId "$INSTANCE_ID" --output cols=InstanceId,InvocationStatus,ExitCode rows='InvocationResults.InvocationResult[]'
```

## 验收与记录

从获准的网络访问已核实归属、不带凭据的 `HEALTH_URL`。核对预期的 2xx 状态、实际运行版本和一条只读业务请求。检查失败时报告影响，按已批准的方案切回旧版并复测。

```sh
curl --silent --show-error --fail --connect-timeout 5 --max-time 15 --output /dev/null --write-out '%{http_code}\n' "$HEALTH_URL"
```

在项目指定的私有发布记录中追加时间、操作、脱敏账号、地域、栈与实例 ID、对象键、摘要、前后版本、请求 ID、验收结果和回滚入口。保留历史，不覆盖已有文件。交付实际可达地址、验证范围、费用估算和未完成项。

## 清理

先用上面的 `GetStack` 和 `ListStackResources` 重新核对目标。列出会删除和保留的资源、共享依赖、RDS 与数据盘备份、仍会产生的费用。明确获得对该栈和数据影响的删除授权后才执行。下例适用于不需额外保留资源的情况，若要保留部分资源，先按[删除接口](https://help.aliyun.com/zh/ros/developer-reference/api-ros-2019-09-10-deletestack)核对逻辑 ID 和保留策略。

```sh
aliyun ros DeleteStack --profile "$PROFILE" --RegionId "$REGION" --StackId "$STACK_ID"
```

跟踪至删除完成并核对剩余资源。查询失败不能证明已删除。单列栈外 OSS 对象、快照与保留资源，按授权逐项处理，禁止清空共享桶。追加清理结果和残余费用。
