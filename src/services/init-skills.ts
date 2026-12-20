import fs from 'node:fs';
import path from 'node:path';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isSystemRootPath } from '../utils/system-paths.js';
import { bundledManifest, planBundledSkill } from './bundled-skills.js';
import { createServices } from './index.js';

const PACK = 'qianwenai-pack';

export function validateInitDirectory(dir: string): void {
  // Do not follow an untrusted project's .agents/skills symlink into the user's home.
  for (let current = dir; current !== path.dirname(current); current = path.dirname(current)) {
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) continue;
    if (
      stat.isSymbolicLink() &&
      process.platform === 'darwin' &&
      ['/var', '/tmp'].includes(current) &&
      current !== dir
    )
      continue;
    if (!stat.isDirectory()) {
      throw new CliError({
        code: 'INVALID_INSTALL_DIR',
        message: '技能目录及其上级必须是普通目录，请检查路径或用 --dir 指定真实目录。',
        exitCode: EXIT_CODES.INVALID_ARGUMENT,
      });
    }
  }
  if (isSystemRootPath(dir) || (fs.existsSync(dir) && isSystemRootPath(fs.realpathSync(dir)))) {
    throw new CliError({
      code: 'ROOT_DIR_NOT_ALLOWED',
      message: '请用 --dir 指定技能目录，不能使用系统根目录。',
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
}

export async function initSkills(dir: string, check: boolean) {
  const { skills } = bundledManifest(PACK)!;
  const result = {
    total: skills.length,
    ready: 0,
    installed: 0,
    updated: 0,
    missing: [] as string[],
    outdated: [] as string[],
    failed: [] as { name: string; code: string }[],
  };
  if (check) {
    // Same content, version and local-change checks as a real pack install. No mkdir or staging.
    for (const { skillName } of skills) {
      try {
        const { result: plan } = planBundledSkill(skillName, dir);
        if (plan.outcome === 'noop') result.ready++;
        else if (plan.outcome === 'installed') result.missing.push(skillName);
        else result.outdated.push(skillName);
      } catch (error) {
        result.failed.push({
          name: skillName,
          code: error instanceof CliError ? error.code : 'INSTALL_FAILED',
        });
      }
    }
    return result;
  }

  fs.mkdirSync(dir, { recursive: true });
  const { items, summary } = await createServices().skillsPackService.installPack({
    packName: PACK,
    baseDir: dir,
  });
  result.installed = summary.installed;
  result.updated = summary.changed;
  result.ready = summary.installed + summary.changed + summary.skipped;
  for (const item of items) {
    if (item.outcome === 'failed') {
      result.failed.push({
        name: item.fullSlug.split('/').pop()!,
        code: item.error?.code ?? 'INSTALL_FAILED',
      });
    }
  }
  return result;
}
