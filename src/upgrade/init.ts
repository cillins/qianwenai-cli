import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gt, valid } from 'semver';
import { VERSION } from '../index.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isReplMode } from '../utils/runtime-mode.js';

const repo = 'cillins/qianwenai-cli';
const origin = 'https://github.com/' + repo;
const root = fileURLToPath(new URL('../../', import.meta.url));

function fail(message: string): never {
  throw new CliError({ code: 'UPGRADE_FAILED', message, exitCode: EXIT_CODES.GENERAL_ERROR });
}

// Keep subprocess logs (which can include credentials or remote URLs) out of the JSON result.
function run(cwd: string, exe: 'git' | 'npm', args: string[], reason: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const k of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'QIANWEN_API_KEY',
    'DASHSCOPE_API_KEY',
  ])
    delete env[k];
  // On Windows npm is a batch shim. Every npm argument below is fixed or a validated version.
  const result = spawnSync(exe, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && exe === 'npm',
    timeout: 300_000,
  });
  if (result.status !== 0) fail(reason);
  return result.stdout.trim();
}

function upgradeCheckout(dir: string): void {
  const git = (...args: string[]) =>
    run(dir, 'git', args, '无法检查或更新 CLI 源码，请检查 Git、网络和仓库状态。');
  if (
    fs.realpathSync(git('rev-parse', '--show-toplevel')) !== fs.realpathSync(dir) ||
    ![origin, origin + '.git', 'git@github.com:' + repo + '.git'].includes(
      git('remote', 'get-url', 'origin'),
    )
  ) {
    fail('无法确认 CLI 来源，请从 ' + origin + ' 安装。');
  }
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain')) {
    fail('CLI 源码需要在干净的 main 分支上才能升级，已保留本地文件。');
  }
  git('fetch', '--no-tags', 'origin', 'refs/heads/main');
  const next = git('rev-parse', '--verify', 'FETCH_HEAD^{commit}');
  run(
    dir,
    'git',
    ['merge-base', '--is-ancestor', 'HEAD', next],
    'CLI 有本地提交或分支已分叉，无法安全快进，请手动更新。',
  );
  git('merge', '--ff-only', next);
  // Rebuild even at the same revision, so a retry can repair an interrupted npm ci.
  run(
    dir,
    'npm',
    ['ci', '--include=dev', '--no-audit', '--no-fund'],
    'CLI 源码已同步，构建失败。请在 CLI 源码目录运行 npm ci --include=dev 后重试。',
  );
}

async function download(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok || new URL(response.url || url).protocol !== 'https:') {
    fail('暂时无法获取 GitHub 正式版，请检查网络或从源码安装。');
  }
  return response;
}

// Never resolve an unverified package name from a registry. Both npm and .tgz
// global installs consume the checked release asset from this GitHub project.
async function upgradeGlobal(dir: string): Promise<void> {
  const globalRoot = run(dir, 'npm', ['root', '-g'], '找不到 npm，请检查安装方式。');
  const installed = path.join(globalRoot, 'qianwenai-cli');
  if (!fs.existsSync(installed) || fs.realpathSync(installed) !== fs.realpathSync(dir)) {
    fail('请使用原包管理器升级此安装，再运行 qianwenai init 同步技能。');
  }
  const release = await download('https://api.github.com/repos/' + repo + '/releases/latest');
  const { tag_name: tag } = (await release.json()) as { tag_name?: string };
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag) || !valid(tag)) fail('没有可验证的正式版。');
  if (!gt(tag, VERSION)) return;
  const base = origin + '/releases/download/' + tag + '/';
  const filename = 'qianwenai-cli-' + tag.slice(1) + '.tgz';
  const sums = await (await download(base + 'SHA256SUMS')).text();
  const content = Buffer.from(await (await download(base + filename)).arrayBuffer());
  const digest = createHash('sha256').update(content).digest('hex');
  if (!sums.split(/\r?\n/).includes(digest + '  ' + filename))
    fail('安装包 SHA-256 校验失败，已停止升级。');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwenai-update-'));
  try {
    fs.writeFileSync(path.join(temp, filename), content, { flag: 'wx' });
    run(
      temp,
      'npm',
      ['install', '-g', '--ignore-scripts', '--no-audit', '--no-fund', './' + filename],
      'npm 全局安装失败，请检查权限和网络。',
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export async function upgradeAndRestart(args: string[], dir = root): Promise<number> {
  if (isReplMode()) fail('请退出交互模式后在终端运行 qianwenai init --upgrade。');
  try {
    if (fs.existsSync(path.join(dir, '.git'))) upgradeCheckout(dir);
    else await upgradeGlobal(dir);
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail('升级失败，请检查 CLI 安装来源、网络和文件权限。');
  }
  // Run the new version in the caller's project. Do not run the old bundle's
  // installer against the newly updated pack, or pass --upgrade recursively.
  const child = spawnSync(process.execPath, [path.join(dir, 'dist/bin/qianwenai.js'), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (child.status === null) fail('无法启动更新后的 CLI，请检查安装。');
  process.stdout.write(child.stdout);
  process.stderr.write(child.stderr);
  return child.status;
}
