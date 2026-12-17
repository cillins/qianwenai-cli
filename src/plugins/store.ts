import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { Command } from 'commander';
import { gt, valid } from 'semver';
import { getConfigDir } from '../config/paths.js';
import { formatCmd } from '../utils/runtime-mode.js';
import { CliError, invalidArgError } from '../utils/errors.js';
import {
  PACKAGE_NAME,
  PLUGIN_API_VERSION,
  SKILLS_PACKAGE,
  packageFile,
  readPlugin,
  within,
  type PluginPackage,
} from './manifest.js';

export interface Installation {
  name: string;
  version: string;
  source: 'local' | 'npm';
  id: string;
  command: string;
  minCliVersion: string | null;
}

const REGISTRY = 'https://registry.npmjs.org';
const official = (name: string) => /^@qianwenai\/qianwen-plugin-[a-z0-9][a-z0-9._-]*$/.test(name);
const root = () => join(getConfigDir(), 'plugins');
const record = (name: string) => createHash('sha256').update(name).digest('hex') + '.json';
const folder = (item: Installation) => join(root(), item.id);
export const packageDir = (item: Installation) => join(folder(item), 'node_modules', item.name);

// Keep the critical section synchronous and short. npm/network work happens outside it.
function withRegistryLock<T>(change: (items: Installation[]) => T): T {
  const lock = join(root(), '.registry.lock');
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    throw invalidArgError(`Plugin registry busy. Retry after the writer in ${lock} exits.`);
  }
  try {
    return change(installed());
  } finally {
    unlinkSync(lock);
  }
}

/** A record alone is insufficient authority to remove or load a directory. */
export function verifyFolder(item: Installation) {
  const dir = folder(item);
  if (
    !lstatSync(dir).isDirectory() ||
    readFileSync(packageFile(dir, '.owner'), 'utf8') !== item.name ||
    !within(realpathSync(dir), realpathSync(packageDir(item)))
  ) {
    throw invalidArgError('Plugin storage does not match its installation record.');
  }
}

export function localPath(input: string) {
  return resolve(/^~(?:[/\\]|$)/.test(input) ? join(homedir(), input.slice(2)) : input);
}

export function installed(): Installation[] {
  if (!existsSync(root())) return [];
  if (!lstatSync(root()).isDirectory()) throw invalidArgError('Invalid plugin directory.');
  const list: Installation[] = [];
  for (const file of readdirSync(root()).filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
    try {
      const item: Installation = JSON.parse(readFileSync(packageFile(root(), file), 'utf8'));
      if (
        typeof item.name !== 'string' ||
        !PACKAGE_NAME.test(item.name) ||
        record(item.name) !== file ||
        !['local', 'npm'].includes(item.source) ||
        (item.source === 'npm' && !official(item.name)) ||
        !valid(item.version) ||
        typeof item.id !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.id)
      )
        throw new Error();
      list.push(item);
    } catch {
      process.stderr.write(`Skipping invalid plugin record ${file}.\n`);
    }
  }
  return list;
}

function parseSpec(input: string) {
  const last = input.lastIndexOf('@');
  const name = last > 0 ? input.slice(0, last) : input;
  const version = last > 0 ? input.slice(last + 1) : undefined;
  if (
    !PACKAGE_NAME.test(name) ||
    (version !== undefined && version !== 'latest' && !valid(version))
  ) {
    throw invalidArgError('Expected a package name with an optional exact version.');
  }
  return { name, version };
}

async function installNpm(spec: string, dir: string) {
  // A fresh prefix isolates each plugin's dependencies. Never run install hooks.
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  const args = [
    'install',
    '--ignore-scripts',
    '--no-save',
    '--package-lock=false',
    '--no-audit',
    '--no-fund',
    '--fetch-retries=1',
    `--registry=${REGISTRY}`,
    `--@qianwenai:registry=${REGISTRY}`,
    spec,
  ];
  try {
    const windows = process.platform === 'win32';
    const executable = windows ? (process.env.ComSpec ?? 'cmd.exe') : 'npm';
    await promisify(execFile)(executable, windows ? ['/d', '/c', 'npm.cmd', ...args] : args, {
      cwd: dir,
      timeout: 120000,
      windowsHide: true,
    });
  } catch {
    throw new CliError({
      code: 'PLUGIN_INSTALL_FAILED',
      exitCode: 3,
      message: `Cannot install ${spec}. Check npm and network access.`,
    });
  }
}

export async function install(program: Command, input: string) {
  const local = /^(?:\.{1,2}|~)(?:[/\\]|$)|^(?:[a-zA-Z]:)?[/\\]/.test(input);
  if (local)
    process.stderr.write(
      'Warning: unreviewed local plugins run in the CLI process with full credential access.\n',
    );
  const dir = localPath(input);
  const { name, version } = local ? readPlugin(program, dir, false).pkg : parseSpec(input);
  if (!local && !official(name))
    throw invalidArgError('Only official @qianwenai/qianwen-plugin-* npm packages are supported.');
  if (local && name.startsWith('@qianwenai/'))
    throw invalidArgError('The @qianwenai scope is reserved for official npm plugins.');
  const previous = installed().find((item) => item.name === name);
  const item: Installation = {
    id: randomUUID(),
    name,
    version: '',
    source: local ? 'local' : 'npm',
    command: '',
    minCliVersion: null,
  };
  mkdirSync(root(), { recursive: true, mode: 0o700 });
  const stage = folder(item);
  const target = packageDir(item);
  mkdirSync(stage, { mode: 0o700 });
  const temp = join(root(), item.id + '.tmp');
  try {
    if (local) {
      if (within(realpathSync(dir), realpathSync(stage)))
        throw invalidArgError('Plugin source contains the installation directory.');
      cpSync(dir, target, {
        recursive: true,
        filter: (file) => {
          const stat = lstatSync(file);
          return (
            (stat.isFile() || stat.isDirectory()) &&
            !/^(?:\.git|\.env(?:\..*)?|\.npmrc)$/.test(basename(file))
          );
        },
      });
    } else {
      await installNpm(version ? `${name}@${version.trim()}` : name, stage);
    }
    if (!within(realpathSync(stage), realpathSync(target)))
      throw invalidArgError('Plugin escapes install directory.');
    const { pkg, manifest, root: cmd } = readPlugin(program, target, !local);
    if (
      pkg.name !== name ||
      (version && version !== 'latest' && pkg.version !== version) ||
      (name === SKILLS_PACKAGE && cmd.name() !== 'skills')
    )
      throw invalidArgError('Package metadata mismatch.');
    item.version = pkg.version;
    item.command = cmd.name();
    item.minCliVersion = manifest.minCliVersion ?? null;
    // Commit only after checking the complete installed copy. Failed updates leave the old version intact.
    writeFileSync(join(stage, '.owner'), name, { flag: 'wx', mode: 0o600 });
    writeFileSync(temp, JSON.stringify(item) + '\n', { flag: 'wx', mode: 0o600 });
    withRegistryLock((items) => {
      const current = items.find((p) => p.name === name);
      if (
        current?.id !== previous?.id ||
        items.some((p) => p.name !== name && [item.command, ...cmd.aliases()].includes(p.command))
      ) {
        throw invalidArgError(
          'Another writer changed the plugin registry. Check plugin list and retry.',
        );
      }
      if (current) verifyFolder(current);
      renameSync(temp, join(root(), record(name)));
    });
  } catch (error) {
    rmSync(temp, { force: true });
    rmSync(stage, { force: true, recursive: true });
    throw error;
  }
  if (previous) rmSync(folder(previous), { recursive: true, force: true });
  return { installed: name, source: item.source, command: item.command };
}

export function uninstall(input: string) {
  const { name, version } = parseSpec(input);
  if (!existsSync(root()) || !lstatSync(root()).isDirectory())
    throw invalidArgError('No plugins installed.');
  const item = withRegistryLock((items) => {
    const current = items.find((p) => p.name === name && (!version || version === p.version));
    if (!current) throw invalidArgError(`Plugin ${input} is not installed.`);
    verifyFolder(current);
    unlinkSync(join(root(), record(name)));
    return current;
  });
  rmSync(folder(item), { recursive: true, force: true });
  return { uninstalled: name };
}

export async function updates(input?: string) {
  const items = installed().filter((p) => !input || p.name === input);
  if (input && !items.length) throw invalidArgError(`Plugin ${input} is not installed.`);
  const updates: { name: string; current: string; latest: string; command: string }[] = [];
  const incompatible: { name: string; minCliVersion: string }[] = [];
  const unsupported: { name: string; source: string }[] = [];
  const invalidMetadata: { name: string }[] = [];
  const uncheckable: { name: string }[] = [];
  for (const { name, version: current, source } of items) {
    if (source === 'local') {
      unsupported.push({ name, source });
      continue;
    }
    try {
      const res = await fetch(`${REGISTRY}/${encodeURIComponent(name)}/latest`, {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error();
      const pkg = (await res.json()) as PluginPackage;
      const latest = pkg?.version;
      const min = pkg?.qianwen?.minCliVersion;
      if (
        pkg?.name !== name ||
        !pkg.qianwen ||
        !valid(latest) ||
        (min !== undefined && !valid(min))
      ) {
        invalidMetadata.push({ name });
      } else if (gt(latest, current)) {
        if (min && gt(min, PLUGIN_API_VERSION)) incompatible.push({ name, minCliVersion: min });
        else
          updates.push({
            name,
            current,
            latest,
            command: formatCmd(`plugin install ${name}@${latest}`),
          });
      }
    } catch {
      uncheckable.push({ name });
    }
  }
  return { updates, incompatible, invalidMetadata, uncheckable, unsupported };
}
