import type { Command } from 'commander';
import { VERSION } from '../index.js';
import { outputJSON, resolveExplicitFormat, resolveFormat } from '../output/format.js';
import { inspectInitAuth } from '../services/init-auth.js';
import { initSkills, validateInitDirectory } from '../services/init-skills.js';
import { INIT_AGENTS, resolveInitTarget } from '../services/init-target.js';
import { upgradeAndRestart } from '../upgrade/init.js';
import { addExamples } from '../utils/commander-helpers.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { formatCmd } from '../utils/runtime-mode.js';

interface InitOptions {
  agent?: string;
  dir?: string;
  check?: boolean;
  upgrade?: boolean;
  skipAuth?: boolean;
}

const complete = 'auth login --complete --timeout 180 --format json';

export function registerInitCommand(program: Command): void {
  const command = program
    .command('init')
    .description('Install bundled Agent skills and start device authorization if needed')
    .option('--check', 'Inspect local skills and credentials without network access or changes')
    .option('--upgrade', 'Upgrade this CLI and synchronize its bundled skills')
    .option('--skip-auth', 'Skip platform login and device authorization')
    .option('--agent <name>', 'Target Agent: ' + INIT_AGENTS.join(', ') + ' (default: auto)')
    .option('--dir <path>', 'Use a specific skills directory instead of the Agent default')
    .option('--format <fmt>', 'Output format: auto, table, json, text')
    .action(async (options: InitOptions) => {
      const format = resolveFormat(resolveExplicitFormat(command));
      if (options.check && options.upgrade) {
        throw new CliError({
          code: 'INVALID_ARGUMENT',
          message: '--check 和 --upgrade 不能同时使用。',
          exitCode: EXIT_CODES.INVALID_ARGUMENT,
        });
      }
      const target = resolveInitTarget(options);
      validateInitDirectory(target.dir);
      if (options.upgrade) {
        const args = ['init', '--agent', target.agent, '--dir', target.dir, '--format', format];
        if (options.skipAuth) args.push('--skip-auth');
        process.exitCode = await upgradeAndRestart(args);
        return;
      }

      const check = !!options.check;
      const skills = await initSkills(target.dir, check);
      const failed = skills.failed.length > 0;
      const { auth, api_key } = await inspectInitAuth({
        check,
        skipAuth: !!options.skipAuth || failed,
      });
      if (format === 'json') {
        outputJSON({
          version: VERSION,
          ...target,
          skills,
          auth,
          api_key,
          ...(auth.status === 'pending' && { complete_command: formatCmd(complete) }),
        });
      } else {
        console.log(`qianwenai v${VERSION} · ${target.agent} · ${target.dir}`);
        console.log(
          `技能 ${skills.ready}/${skills.total} 就绪` +
            (check
              ? `，缺少 ${skills.missing.length}，待更新 ${skills.outdated.length}`
              : `，新增 ${skills.installed}，更新 ${skills.updated}`),
        );
        for (const item of skills.failed) console.log(`  ${item.name}  ${item.code}`);
        if (failed) console.log('请先检查上面的技能目录，解决冲突或指定其他 --dir 后重试。');
        else if (check && skills.ready < skills.total)
          console.log('请在同一目录用相同的目标参数重新运行 init，去掉 --check。');
        const descriptions = {
          authenticated: '服务端已验证',
          login_required: '未发现登录凭证',
          skipped: '已跳过',
          pending: '请在浏览器中确认设备授权',
          unverified: '发现本地凭证，尚未通过服务端验证',
          error: '登录检查失败，请运行 auth status 排查',
        };
        console.log('千问网页登录  ' + descriptions[auth.status]);
        if (auth.status === 'pending') {
          console.log(auth.verification_url);
          console.log('确认后在本机运行 ' + formatCmd(complete));
        }
        console.log(
          'API Key  ' +
            (api_key === 'configured'
              ? '已配置，未验证权限'
              : '未配置。调用模型前请在本机设置 QIANWEN_API_KEY 或 DASHSCOPE_API_KEY。'),
        );
      }
      if (skills.ready !== skills.total || auth.status === 'error')
        process.exitCode = EXIT_CODES.GENERAL_ERROR;
    });

  addExamples(command, [
    formatCmd('init --format json'),
    formatCmd('init --check'),
    formatCmd('init --agent claude --skip-auth'),
    formatCmd('init --dir .agents/skills --upgrade'),
  ]);
}
