import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  registerInstalledPlugins,
  registerPluginCommands,
} from '../../src/commands/plugin/index.js';
import { inspectPlugin } from '../../src/plugins/manifest.js';
import { install, installed, packageDir } from '../../src/plugins/store.js';
import { callOpenApi } from '../../src/services/open-api-service.js';
import { ensureAuthenticated } from '../../src/auth/credentials.js';

let scratch: string;
let dir: string;
let initialExitCode: typeof process.exitCode;

vi.mock('../../src/config/paths.js', () => ({ getConfigDir: () => join(scratch, 'config') }));
vi.mock('../../src/config/manager.js', () => ({
  getEffectiveConfig: () => ({ 'output.format': 'json', 'model.api_key': 'sensitive' }),
}));
vi.mock('../../src/services/open-api-service.js', () => ({
  callOpenApi: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../src/auth/credentials.js', () => ({ ensureAuthenticated: vi.fn() }));

function makeProgram() {
  const program = new Command('qianwenai').option('--format <fmt>');
  program.command('skills');
  program.command('auth').alias('login');
  registerPluginCommands(program);
  registerInstalledPlugins(program);
  return program;
}

async function run(...args: string[]) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  log.mockClear();
  await makeProgram().parseAsync([...args, '--format', 'json'], { from: 'user' });
  return JSON.parse(String(log.mock.calls.at(-1)?.[0]));
}

function alter(change: Record<string, unknown>) {
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(pkg.qianwen, change);
  writeFileSync(file, JSON.stringify(pkg));
}

beforeEach(() => {
  initialExitCode = process.exitCode;
  scratch = mkdtempSync(join(tmpdir(), 'cli-plugins-'));
  dir = join(scratch, 'my-plugin');
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(() => {
  process.exitCode = initialExitCode;
  rmSync(scratch, { force: true, recursive: true });
  vi.restoreAllMocks();
});

describe('Plugin management', () => {
  it('preserves the active copy on concurrent writes or a mismatched directory marker', async () => {
    await run('plugin', 'init', dir);
    await run('plugin', 'install', dir);
    const item = installed()[0];
    const store = join(scratch, 'config', 'plugins');
    const lock = join(store, '.registry.lock');
    writeFileSync(lock, String(process.pid));
    await expect(install(makeProgram(), dir)).rejects.toThrow(/busy/);
    await expect(run('plugin', 'uninstall', item.name)).rejects.toMatchObject({ exitCode: 1 });
    rmSync(lock);
    writeFileSync(join(store, item.id, '.owner'), 'unrelated');
    await expect(run('plugin', 'uninstall', item.name)).rejects.toMatchObject({ exitCode: 1 });
    expect(installed()).toEqual([item]);
    expect(readFileSync(join(packageDir(item), 'index.mjs'), 'utf8')).toContain('hello');
  });

  it('scaffolds, validates, installs a snapshot, executes, checks updates and uninstalls', async () => {
    expect(await run('plugin', 'list')).toEqual({ plugins: [] });
    const init = await run('plugin', 'init', dir, '--name', '@me/demo');
    expect(init).toMatchObject({ name: '@me/demo', command: 'demo', selfCheckOk: true });
    expect(init.created).toHaveLength(3);
    const check = await run('plugin', 'validate', dir);
    expect(check.summary).toEqual({ total: 8, passed: 8, errors: 0, warnings: 0 });
    expect(await run('plugin', 'install', dir)).toEqual({
      installed: '@me/demo',
      source: 'local',
      command: 'demo',
    });
    expect(process.stderr.write).toHaveBeenCalledWith(expect.stringContaining('credential access'));
    rmSync(dir, { recursive: true });
    expect((await run('plugin', 'list')).plugins).toMatchObject([
      { enabled: true, command: 'demo' },
    ]);
    expect(await run('demo', 'hello', '小林')).toEqual({ name: '小林', greeting: 'Hello, 小林!' });
    expect(await run('plugin', 'update')).toMatchObject({
      updates: [],
      unsupported: [{ name: '@me/demo', source: 'local' }],
    });
    expect(await run('plugin', 'uninstall', '@me/demo@0.1.0')).toEqual({ uninstalled: '@me/demo' });
    expect(makeProgram().commands.some((c) => c.name() === 'demo')).toBe(false);
  });

  it('keeps source and README in force mode and reports a warning', async () => {
    await run('plugin', 'init', dir);
    writeFileSync(join(dir, 'index.mjs'), '// custom');
    writeFileSync(join(dir, 'README.md'), 'read me');
    await expect(run('plugin', 'init', dir)).rejects.toMatchObject({ exitCode: 1 });
    const result = await run('plugin', 'init', dir, '--force', '--command', 'new-command');
    expect(result.warnings).toHaveLength(1);
    expect(result.created).toEqual([join(dir, 'package.json')]);
    expect(readFileSync(join(dir, 'index.mjs'), 'utf8')).toBe('// custom');
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('read me');
  });

  it('only loads code on invocation and supplies format, auth and API context', async () => {
    await run('plugin', 'init', dir);
    alter({ auth: 'required', commandAliases: ['demo'] });
    writeFileSync(
      join(dir, 'index.mjs'),
      `
      export const handlers = {async hello(ctx,opts,args) {
        const data=await ctx.callOpenApi('Test','GetData',{value:args[0]});
        console.log(JSON.stringify({data,apiKey:ctx.config['model.api_key'],format:ctx.format}));
      }};
    `,
    );
    await run('plugin', 'install', dir);
    makeProgram().helpInformation();
    expect(ensureAuthenticated).not.toHaveBeenCalled();
    expect(await run('demo', 'hello', 'arg')).toEqual({
      apiKey: '',
      format: 'json',
      data: { success: true },
    });
    expect(ensureAuthenticated).toHaveBeenCalledOnce();
    expect(callOpenApi).toHaveBeenCalledWith(
      'Test',
      'GetData',
      { value: 'arg' },
      expect.any(AbortSignal),
    );
  });

  it('rejects traversal, symlink entries, command collisions, malformed auth and incompatible updates', async () => {
    await run('plugin', 'init', dir);
    await run('plugin', 'install', dir);
    const initial = packageDir(installed()[0]);
    alter({ entry: '../index.mjs', command: 'login', auth: 'wrong' });
    const result = await run('plugin', 'validate', dir);
    expect(result.summary.errors).toBe(3);
    expect(process.exitCode).toBe(1);
    if (process.platform !== 'win32') {
      symlinkSync(join(dir, 'index.mjs'), join(dir, 'linked.mjs'));
      alter({ command: 'other', auth: 'optional', entry: './linked.mjs' });
      expect(inspectPlugin(makeProgram(), dir).report.summary.errors).toBe(1);
    }
    alter({ command: 'other', auth: 'optional', entry: './index.mjs', minCliVersion: '99.0.0' });
    await expect(install(makeProgram(), dir)).rejects.toThrow(/Requires plugin API/);
    expect(packageDir(installed()[0])).toBe(initial);
  });

  it('rejects unofficial npm packages and URL specs before accessing the network', async () => {
    for (const pkg of [
      'other',
      '@unknown/qianwen-plugin-plugin',
      '@qianwenai/qianwen-plugin-x@https://foo',
      '@qianwenai/qianwen-plugin-../target',
    ]) {
      await expect(install(makeProgram(), pkg)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(installed()).toEqual([]);
  });
});
