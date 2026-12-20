// These skills ship with this CLI. Never resolve a local name against SkillHub.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackManifest, SkillsInstallResult } from '../types/skills.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isSemVerGreater } from '../utils/semver.js';
import { assessSkillDir, skillMetaFileName } from './skills-state-manager.js';

export const BUNDLED_PROVIDER = '@qianwenai-cli';
const forge = [
  'qianwenai-model-selector',
  'qianwenai-text',
  'qianwenai-vision',
  'qianwenai-image-generation',
  'qianwenai-video-generation',
  'qianwenai-audio-tts',
  'qianwenai-audio-asr',
  'qianwenai-music-generation',
  'qianwenai-3d-generation',
  'qianwenai-task',
  'qianwenai-docs',
  'qianwenai-rag',
  'qianwenai-memory',
  'qianwenai-managed-agent',
  'qianwenai-ops-auth',
];
const all = [...forge, 'qianwenai-usage', 'qianwenai-payment', 'qianwenai-cloud-deploy'];
const bundledPacks = new Map([
  ['qianwenai-pack', all],
  ['qianwenai-forge-pack', forge],
]);

// In source and dist/bin this module is two levels below the package root.
// The optional development library entry point is in dist/ itself.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, path.basename(here) === 'dist' ? '..' : '../..');
declare const __VERSION__: string;
function version(): string {
  return typeof __VERSION__ !== 'undefined'
    ? __VERSION__
    : JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
}

function fail(code: string, message: string): never {
  throw new CliError({ code, message, exitCode: EXIT_CODES.GENERAL_ERROR });
}

export function bundledName(slug: string): string | undefined {
  const qualified = slug.startsWith(BUNDLED_PROVIDER + '/');
  const name = qualified ? slug.slice(BUNDLED_PROVIDER.length + 1) : slug;
  if (all.includes(name)) return name;
  if (qualified) fail('SKILL_NOT_FOUND', '未知内置技能。运行 qianwenai skills list 查看可用名称。');
  return undefined;
}

export function bundledManifest(packName: string): PackManifest | undefined {
  const names = bundledPacks.get(packName);
  if (!names) return undefined;
  return {
    packName,
    displayName: packName,
    skills: names.map((skillName) => ({
      provider: BUNDLED_PROVIDER,
      skillName,
      version: version(),
    })),
  };
}

type Files = Record<string, string>;
function readFiles(name: string): Files {
  if (!all.includes(name)) fail('SKILL_NOT_FOUND', '未知内置技能。');
  const dir = path.join(root, 'skills', name);
  const files: Files = {};
  const paths = ['SKILL.md'];
  if (name === 'qianwenai-cloud-deploy') paths.push('scripts/check_release.py');
  for (const file of paths) {
    const source = path.join(dir, file);
    if (!fs.lstatSync(source).isFile()) fail('INSTALL_FAILED', '缺少内置技能文件 ' + file);
    files[file] = fs.readFileSync(source, 'utf8');
  }
  return files;
}

export function listBundledSkills() {
  return {
    source: 'bundled',
    version: version(),
    packs: Object.fromEntries(bundledPacks),
    skills: all.map((name) => {
      const doc = readFiles(name)['SKILL.md'];
      const match = doc.match(/^description: (".*")$/m);
      if (!match) fail('INSTALL_FAILED', '无效的内置技能说明 ' + name);
      return {
        name,
        slug: BUNDLED_PROVIDER + '/' + name,
        description: JSON.parse(match[1]) as string,
      };
    }),
  };
}

// Hash file names together with their content, in a stable order. A later
// update must not replace a user-edited installation or an unrelated directory.
function digest(files: Files): string {
  const pairs = Object.keys(files)
    .sort()
    .map((key) => [key, files[key]]);
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

function installedDigest(dir: string, files: Files): string | undefined {
  if (!fs.lstatSync(dir).isDirectory()) return undefined;
  const entries: Files = {};
  function visit(folder: string, prefix: string): boolean {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const name = prefix + item.name;
      const target = path.join(folder, item.name);
      if (item.isDirectory() && Object.keys(files).some((key) => key.startsWith(name + '/'))) {
        if (!visit(target, name + '/')) return false;
      } else if (!item.isFile()) return false;
      else if (name !== skillMetaFileName()) {
        if (!Object.hasOwn(files, name)) return false;
        entries[name] = fs.readFileSync(target, 'utf8');
      }
    }
    return true;
  }
  return visit(dir, '') ? digest(entries) : undefined;
}

export function planBundledSkill(name: string, baseDir: string) {
  const files = readFiles(name);
  const targetDir = path.resolve(baseDir, name);
  const state = assessSkillDir(targetDir);
  const result: SkillsInstallResult = {
    slug: BUNDLED_PROVIDER + '/' + name,
    targetDir,
    version: version(),
    outcome: 'installed',
    sha256: digest(files),
    securityStatus: '',
    securityLabel: 'bundled',
  };
  if (state.kind === 'absent') return { files, result };
  if (state.kind === 'managed' && state.meta.slug !== result.slug)
    fail('SLUG_CONFLICT', '目录已由其他技能管理，已保留原文件。' + targetDir);
  const current = installedDigest(targetDir, files);
  if (state.kind === 'unmanaged') {
    // The checked-out project already contains the skills, without installer metadata.
    if (current !== result.sha256)
      fail('UNMANAGED_CONFLICT', '目标目录已有其他内容，已保留原文件。' + targetDir);
    result.outcome = 'noop';
  } else {
    if (current !== state.meta.sha256)
      fail('LOCAL_CHANGES', '检测到本地改动，未覆盖。' + targetDir);
    if (isSemVerGreater(state.meta.version, result.version))
      fail('NEWER_VERSION', '已保留更高版本的技能。' + targetDir);
    result.previousVersion = state.meta.version;
    result.outcome =
      current === result.sha256 && state.meta.version === result.version ? 'noop' : 'updated';
  }
  return { files, result };
}
