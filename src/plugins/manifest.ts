import { Command, Option } from 'commander';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { gt, valid } from 'semver';
import {
  addExamples,
  setCommandHelpMetadata,
  setLongDescription,
} from '../utils/commander-helpers.js';
import { invalidArgError } from '../utils/errors.js';
import { formatCmd } from '../utils/runtime-mode.js';

// The upstream plugin ABI has a separate version from our npm package.
export const PLUGIN_API_VERSION = '1.15.0';
export const SKILLS_PACKAGE = '@qianwenai/qianwen-plugin-skillshub';
export const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const COMMAND_NAME = /^[a-zA-Z0-9][\w-]*$/;
export const pluginOwners = new WeakMap<Command, string>();

interface NodeSpec {
  command: string;
  commandAliases?: string[];
  description?: string;
  longDescription?: string;
  examples?: string[];
  options?: { flag: string; description?: string; choices?: string[] }[];
  auth?: 'required' | 'optional';
  timeoutMs?: number;
  subcommands?: NodeSpec[];
  handlerKey?: string;
}

interface Manifest extends NodeSpec {
  entry: string;
  minCliVersion?: string;
  category?: string;
  helpOrder?: number;
}

export interface PluginPackage {
  name: string;
  version: string;
  description?: string;
  main?: string;
  qianwen: Manifest;
}

export interface Handler {
  command: Command;
  key: string;
  timeoutMs: number;
  auth: 'required' | 'optional';
}

function strings(values: unknown): values is string[] {
  return Array.isArray(values) && values.every((v) => typeof v === 'string');
}

function validAuth(node: NodeSpec): boolean {
  return (
    (node.auth === undefined || ['optional', 'required'].includes(node.auth)) &&
    (node.subcommands ?? []).every(validAuth)
  );
}

export function within(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

/** Resolve both lexical and physical paths. Never import code during validation or help. */
export function packageFile(dir: string, entry: string): string {
  if (!entry || typeof entry !== 'string' || isAbsolute(entry) || entry.includes('\\')) {
    throw invalidArgError('Expected a relative plugin file path.');
  }
  const file = resolve(dir, entry);
  if (
    !within(dir, file) ||
    !lstatSync(file).isFile() ||
    !within(realpathSync(dir), realpathSync(file))
  ) {
    throw invalidArgError('Path must point to a regular file in the plugin directory.');
  }
  return file;
}

function buildTree(manifest: Manifest) {
  const handlers: Handler[] = [];
  function add(parent: Command, spec: NodeSpec, auth: Handler['auth'], timeoutMs: number): Command {
    if (
      typeof spec.command !== 'string' ||
      !/^[\w-]+(?: (?:<[\w.-]+>|\[[\w.-]+\]))*$/.test(spec.command) ||
      !COMMAND_NAME.test(spec.command.split(' ')[0])
    )
      throw invalidArgError('Invalid command name or arguments.');
    if (
      !strings(spec.commandAliases ?? []) ||
      spec.commandAliases?.some((a) => !COMMAND_NAME.test(a))
    ) {
      throw invalidArgError('Invalid command aliases.');
    }
    if (
      typeof (spec.description ?? '') !== 'string' ||
      typeof (spec.longDescription ?? '') !== 'string' ||
      !strings(spec.examples ?? []) ||
      !Array.isArray(spec.options ?? []) ||
      !Array.isArray(spec.subcommands ?? [])
    ) {
      throw invalidArgError('Invalid command metadata.');
    }
    timeoutMs = spec.timeoutMs ?? timeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1_800_000) {
      throw invalidArgError('timeoutMs must be between 1 and 1800000.');
    }
    const cmd = parent
      .command(spec.command)
      .description(spec.description ?? '')
      .aliases(spec.commandAliases ?? []);
    if (spec.longDescription) setLongDescription(cmd, spec.longDescription);
    if (spec.examples) addExamples(cmd, spec.examples.map(formatCmd));
    for (const { flag, description, choices } of spec.options ?? []) {
      if (
        typeof flag !== 'string' ||
        !/^(?:-\w(?:, )?)?(?:--[\w-]+)?(?: (?:<[\w.-]+>|\[[\w.-]+\]))?$/.test(flag) ||
        !flag.startsWith('-') ||
        typeof (description ?? '') !== 'string'
      )
        throw invalidArgError('Invalid option.');
      const opt = new Option(flag, description);
      if (choices !== undefined) {
        if (!strings(choices) || !choices.length || (!opt.required && !opt.optional))
          throw invalidArgError('Invalid choices.');
        opt.choices(choices);
      }
      cmd.addOption(opt);
    }
    auth = spec.auth ?? auth;
    if (spec.subcommands?.length) {
      for (const child of spec.subcommands) add(cmd, child, auth, timeoutMs);
      cmd.action(() => {
        cmd.outputHelp();
      });
    } else {
      if (typeof spec.handlerKey !== 'string' || !spec.handlerKey.trim())
        throw invalidArgError('Missing handlerKey.');
      handlers.push({ command: cmd, key: spec.handlerKey, auth, timeoutMs });
    }
    return cmd;
  }
  if (
    typeof (manifest.category ?? '') !== 'string' ||
    !Number.isSafeInteger(manifest.helpOrder ?? 600) ||
    (manifest.minCliVersion !== undefined && !valid(manifest.minCliVersion))
  ) {
    throw invalidArgError('Invalid category, helpOrder or minCliVersion.');
  }
  const root = add(new Command(), manifest, 'optional', 60_000);
  setCommandHelpMetadata(root, manifest.category ?? 'Plugins', manifest.helpOrder ?? 600);
  return { root, handlers };
}

export function collision(
  program: Command,
  names: string[],
  owner: string,
  official: boolean,
): string | undefined {
  const reserved = new Set(['help']);
  for (const cmd of program.commands) {
    if (pluginOwners.get(cmd) === owner) continue;
    if (official && owner === SKILLS_PACKAGE && cmd.name() === 'skills') continue;
    reserved.add(cmd.name());
    for (const alias of cmd.aliases()) reserved.add(alias);
  }
  return names.find((name) => reserved.has(name));
}

export function inspectPlugin(program: Command, dir: string, official = false) {
  const checks: { name: string; status: 'pass' | 'fail'; detail: string; action?: string }[] = [];
  function check(name: string, predicate: () => unknown, action: string) {
    try {
      if (predicate()) {
        checks.push({ name, status: 'pass', detail: 'OK' });
        return;
      }
    } catch (error) {
      checks.push({
        name,
        status: 'fail',
        detail: error instanceof Error ? error.message : action,
        action,
      });
      return;
    }
    checks.push({ name, status: 'fail', detail: action, action });
  }
  let pkg = {} as PluginPackage;
  check(
    'package.json',
    () => {
      const parsed = JSON.parse(readFileSync(packageFile(dir, 'package.json'), 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      pkg = parsed;
      return true;
    },
    'Provide a readable package.json object.',
  );
  check(
    'name',
    () => typeof pkg.name === 'string' && PACKAGE_NAME.test(pkg.name),
    'Set a valid package name.',
  );
  check('version', () => valid(pkg.version), 'Use a semantic package version.');
  check(
    'qianwen-manifest',
    () => pkg.qianwen && typeof pkg.qianwen === 'object' && !Array.isArray(pkg.qianwen),
    'Define qianwen in package.json.',
  );
  const manifest: Manifest = {
    ...pkg.qianwen,
    entry: pkg.qianwen?.entry ?? pkg.main ?? '',
    description: pkg.qianwen?.description ?? pkg.description,
  };
  let tree: ReturnType<typeof buildTree> | undefined;
  check(
    'manifest-structure',
    () => {
      tree = buildTree(manifest);
      return Boolean(manifest.entry);
    },
    'Define an entry and a command tree with a handlerKey on each leaf.',
  );
  check(
    'entry-file',
    () => packageFile(dir, manifest.entry),
    'Point main or qianwen.entry to an existing file in this directory.',
  );
  check('auth', () => validAuth(manifest), 'Use required or optional for auth.');
  check(
    'command-collision',
    () =>
      tree && !collision(program, [tree.root.name(), ...tree.root.aliases()], pkg.name, official),
    'Choose a command name and aliases that are not already in use.',
  );
  const errors = checks.filter((c) => c.status === 'fail').length;
  const report = {
    checks,
    summary: { total: checks.length, passed: checks.length - errors, errors, warnings: 0 },
  };
  return { pkg, manifest, tree, report };
}

export function readPlugin(program: Command, dir: string, official: boolean) {
  const { pkg, manifest, tree, report } = inspectPlugin(program, dir, official);
  const failed = report.checks.find((c) => c.status === 'fail');
  if (failed || !tree) throw invalidArgError(failed?.detail ?? 'Invalid plugin.');
  if (manifest.minCliVersion && gt(manifest.minCliVersion, PLUGIN_API_VERSION)) {
    throw invalidArgError(`Requires plugin API ${manifest.minCliVersion} or later.`);
  }
  return { pkg, manifest, ...tree };
}
