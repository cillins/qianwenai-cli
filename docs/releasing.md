# 发布 qianwenai-cli

发布后，任何人都可以从 [GitHub Releases](https://github.com/cillins/qianwenai-cli/releases) 下载安装包、技能包和校验和。npm 包 `qianwenai-cli` 也按公开包发布。

[发布工作流](../.github/workflows/release.yml)只对 `cillins/qianwenai-cli` 的版本标签执行发布。推送 `main` 不发版。手动运行只做检查和 npm 预演。发布前请检查 CLI、技能、README、许可证、NOTICE 和包元数据，并确认日志中没有凭证或个人信息。

## 先演练

演练不需要 npm 凭据。有仓库写入权限的维护者可以[手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)。打开 [Release CLI](https://github.com/cillins/qianwenai-cli/actions/workflows/release.yml)，点击 **Run workflow**，分支选 `main`。

演练时确认 `check` 成功，`github` 和 `npm` 均跳过。登录 GitHub，在本次运行的 **Artifacts** 下[下载演练产物](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)。`release-assets` 保留 14 天。解压到空目录，确认只有以下四个文件，`<version>` 取自该提交的 `package.json`。

- `qianwenai-cli-<version>.tgz`
- `qianwenai-pack-<version>.zip`
- `qianwenai-forge-pack-<version>.zip`
- `SHA256SUMS`

在解压目录运行 `shasum -a 256 -c SHA256SUMS`，确认三个文件全部通过。记录本次运行的提交 SHA。打标前若 `main` 有更新，在最新提交上重新演练。

本地检查使用 Node.js 24、npm 11 和 Python 3.9+，在 macOS 或 Linux 上执行。

```sh
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
python3 tests/release-assets-test.py
npm run release:check
```

`release:check` 从已有构建创建全新临时目录，校验包的文件白名单，对安装后的 CLI 运行命令、技能和模拟推理测试。本地检查结束后清理临时文件。不要把工作区的 `release/` 整个上传。

## 首次发布前

1. 按 [npm 账号注册指南](https://docs.npmjs.com/creating-a-new-npm-user-account/) 注册并验证邮箱。有账号时直接登录，确认已开启双重验证。用 `npm login --auth-type=web --registry=https://registry.npmjs.org/` 授权本机，再用 `npm whoami --registry=https://registry.npmjs.org/` 核对发布账号。登录只影响当前电脑。包名未被查到也不能保证能注册，需以 npm 首次发布结果为准。
2. 新包要先在 npm 上存在，才能配置 [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)。希望首个标签也自动发布时，按 [npm 令牌指南](https://docs.npmjs.com/creating-and-viewing-access-tokens/) 创建短期 **Granular Access Token**。在 **Packages and scopes** 中授予新建此包所需的读写权限，勾选 **Bypass two-factor authentication**。新包还不能单独勾选时，若不愿授予更大范围，使用下方的交互首发方案。
3. 使用临时令牌时，由有权限的维护者在仓库的 **Settings → Secrets and variables → Actions** 中选择 **New repository secret**，按 [GitHub 的配置说明](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) 将令牌保存为 `NPM_TOKEN`。令牌只填入 Secret，勿粘贴到聊天、代码、日志或命令行。不要把本机登录生成的令牌复制给 CI。做好公开分发准备后才推送版本标签。

### 可选的交互首发

若不想配置临时令牌，在确认要公开该版本后，先按下节推送标签。GitHub Release 生成后，npm 步骤会因没有首发权限而失败。登录正确的 npm 账号，下载该 Release 的 `.tgz`、两份 ZIP 和 `SHA256SUMS` 到空目录。核对版本及 SHA256 后，从该目录用同一文件发布一次。以下以正式版 0.9.0 为例，预发布版本须改用对应文件名并加 `--tag next`。

```sh
shasum -a 256 -c SHA256SUMS
npm publish ./qianwenai-cli-0.9.0.tgz --access public --ignore-scripts --registry=https://registry.npmjs.org/
```

完成浏览器验证后，在 Actions 中选择 **Re-run failed jobs**。工作流会核对 npm 上同版本的 SHA512，匹配就跳过重复发布。若提交超时也先核对原版本。

## 用版本标签发版

仅在待发布代码和 `package.json`、`package-lock.json` 的版本已经提交到 `main`，且确认可以公开 npm 包时执行。先核实本地分支、版本与远端提交。已有版本号可直接打标签。

```sh
git switch main
git pull --ff-only
git status --short
version=$(node -p 'require("./package.json").version')
git tag -a "v$version" -m "Release v$version"
git push origin "refs/tags/v$version"
```

后续升级也可在干净的 `main` 执行 `npm version patch` 或 `npm version minor`，由 npm 更新两份版本文件并创建提交和标签。先推送 `main`，再只推送本次生成的标签，无需再次运行 `git tag`。

- `v1.2.3` 发布为正式版，npm 默认使用 `latest`。形如 `v1.2.3-rc.1` 的版本在 GitHub 标为预发布，npm 使用 `next`。
- 工作流先校验版本和代码所属分支，再运行测试并生成全新附件。GitHub 创建 Release 后会回读四个附件，npm 发布的就是其中经过校验的 `.tgz`。
- 测试失败时先修复问题。若只发生鉴权或网络错误，保留原标签和附件，优先重跑失败的任务。若同一版本已有不同内容，工作流会停止，请核实后升级版本，勿强推标签或覆盖旧包。

## 切换到免令牌发布

首次发布成功后，使用有包管理权限的账号登录 npm，打开 `qianwenai-cli` 的包设置，按 [npm 可信发布指南](https://docs.npmjs.com/trusted-publishers/) 在 **Trusted Publisher** 下选择 **GitHub Actions**。组织或用户填 `cillins`，仓库填 `qianwenai-cli`，工作流文件只填 `release.yml`，环境名留空。启用直接发布权限。也可用 npm 11.15.0 或更高版本执行 [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) 并完成双重验证。

```sh
npm trust github qianwenai-cli --repo cillins/qianwenai-cli --file release.yml --allow-publish
```

新建信任配置后，[npm 要求在两天内完成首次 OIDC 发布](https://docs.npmjs.com/trusted-publishers/)。若近期没有下一版，可等到准备发版再建。用过临时令牌时，首发后删除 GitHub 的 `NPM_TOKEN` 并在 npm 吊销。工作流通过 GitHub 托管运行器的短期身份发布，不需要长期写入令牌。当前工作流显式设置了 `--provenance=false`，不生成 npm 构建来源证明。
