import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import {
  formatTextTable,
  outputJSON,
  outputText,
  resolveFormatFromCommand,
} from '../../output/format.js';
import {
  collision,
  COMMAND_NAME,
  inspectPlugin,
  PACKAGE_NAME,
  pluginOwners,
} from '../../plugins/manifest.js';
import { install, installed, localPath, uninstall, updates } from '../../plugins/store.js';
import { handleError, invalidArgError } from '../../utils/errors.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { registerInstalledPlugins } from '../../plugins/runtime.js';

const example = `// Match each handlerKey in package.json to a function here.
export const handlers = {
  async hello(ctx, opts, [name = 'world']) {
    const greeting = 'Hello, ' + name + '!';
    console.log(ctx.format === 'json' ? JSON.stringify({ greeting, name }) : greeting);
  },
};
`;

interface InitOptions {
  name?: string;
  command?: string;
  force?: boolean;
}

function scaffold(program: Command, dir: string, opts: InitOptions) {
  const name =
    opts.name ??
    basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-');
  const command =
    opts.command ??
    basename(name)
      .replace(/^qianwen-plugin-/, '')
      .replace(/\./g, '-');
  if (
    !PACKAGE_NAME.test(name) ||
    !COMMAND_NAME.test(command) ||
    collision(program, [command], name, false)
  ) {
    throw invalidArgError('Choose a valid package name and an unused top-level command.');
  }
  const pkg = {
    name,
    version: '0.1.0',
    type: 'module',
    main: './index.mjs',
    qianwen: {
      command,
      description: `${command} plugin`,
      subcommands: [
        {
          command: 'hello [name]',
          handlerKey: 'hello',
          description: 'Print a greeting',
          options: [{ flag: '--format <fmt>', description: 'Output format' }],
        },
      ],
    },
  };
  const nextSteps = ['plugin validate .', 'plugin install .', `${command} hello`].map(formatCmd);
  const files = {
    'package.json': JSON.stringify(pkg, null, 2) + '\n',
    'index.mjs': example,
    'README.md': `# ${name}\n\nRun these commands in this directory.\n\n~~~sh\n${nextSteps.join('\n')}\n~~~\n`,
  };
  mkdirSync(dir, { recursive: true });
  const existing = Object.keys(files).filter((file) =>
    lstatSync(join(dir, file), { throwIfNoEntry: false }),
  );
  if (existing.length && !opts.force)
    throw invalidArgError(
      `Already exists: ${existing.join(', ')}. Use --force to replace only package.json.`,
    );
  if (existing.some((file) => !lstatSync(join(dir, file)).isFile()))
    throw invalidArgError('Scaffold targets must be regular files.');
  const created: string[] = [];
  for (const [file, data] of Object.entries(files)) {
    const dest = join(dir, file);
    if (existing.includes(file)) {
      if (file !== 'package.json') continue;
      const tmp = dest + '.' + randomUUID();
      writeFileSync(tmp, data, { flag: 'wx' });
      renameSync(tmp, dest);
    } else writeFileSync(dest, data, { flag: 'wx' });
    created.push(dest);
  }
  const selfCheckOk = inspectPlugin(program, dir).report.summary.errors === 0;
  const warnings = existing.includes('index.mjs')
    ? ['Existing index.mjs preserved. Verify its exported handlers match package.json.']
    : [];
  return { created, name, command, selfCheckOk, warnings, nextSteps };
}

export function registerPluginCommands(program: Command) {
  const plugin = program.command('plugin').description('Manage plugins and create local commands');
  plugin.action(() => {
    plugin.outputHelp();
  });

  function add(
    spec: string,
    description: string,
    run: (
      value: string | undefined,
      opts: InitOptions,
    ) => Promise<[unknown, string]> | [unknown, string],
  ) {
    const cmd = plugin
      .command(spec)
      .description(description)
      .option('--format <fmt>', 'Output format: auto, table, json, text');
    cmd.action(async () => {
      const format = resolveFormatFromCommand(cmd, getEffectiveConfig());
      try {
        const [data, text] = await run(cmd.processedArgs[0], cmd.opts());
        if (format === 'json') outputJSON(data);
        else outputText(text);
      } catch (error) {
        handleError(error, format);
      }
    });
    return cmd;
  }

  add('list', 'List installed plugins', () => {
    const plugins = installed().map(({ id: _id, ...item }) => {
      const enabled = program.commands.some((cmd) => pluginOwners.get(cmd) === item.name);
      return { ...item, enabled, installed: true, status: enabled ? 'enabled' : 'disabled' };
    });
    return [
      { plugins },
      plugins.length
        ? formatTextTable(
            ['Package', 'Version', 'Command', 'Source', 'Status'],
            plugins.map((p) => [p.name, p.version, p.command, p.source, p.status]),
          )
        : 'No installed plugins.',
    ];
  });
  add(
    'install <pkg|path>',
    'Install an official npm package or a trusted local directory',
    async (input) => {
      const result = await install(program, input!);
      return [
        result,
        `Installed ${result.installed}. Run ${formatCmd(result.command + ' --help')}`,
      ];
    },
  );
  add('uninstall <name>', 'Remove an installed plugin', (input) => {
    const result = uninstall(input!);
    return [result, `Uninstalled ${result.uninstalled}.`];
  });
  add('update [name]', 'Check for plugin updates without installing them', async (input) => {
    const result = await updates(input);
    const lines = [
      ...result.updates.map((p) => p.command),
      ...result.unsupported.map((p) => `${p.name} is a local plugin.`),
      ...result.invalidMetadata.map((p) => `Invalid metadata for ${p.name}.`),
      ...result.uncheckable.map((p) => `Unable to check ${p.name}.`),
      ...result.incompatible.map((p) => `${p.name} requires plugin API ${p.minCliVersion}.`),
    ];
    return [result, lines.join('\n') || 'No updates available.'];
  });
  add('validate [path]', 'Check a local plugin without executing it', (input) => {
    const dir = localPath(input ?? '.');
    if (!existsSync(dir) || !lstatSync(dir).isDirectory())
      throw invalidArgError('Expected a local plugin directory.');
    const { report } = inspectPlugin(program, dir);
    if (report.summary.errors) process.exitCode = 1;
    return [
      report,
      formatTextTable(
        ['Check', 'Status', 'Details'],
        report.checks.map((c) => [c.name, c.status, c.detail]),
      ),
    ];
  });
  add('init [dir]', 'Create a local plugin with a sample command', (input, opts) => {
    const dir = localPath(input ?? '.');
    const result = scaffold(program, dir, opts);
    return [
      result,
      [`Created ${result.name} in ${dir}`, ...result.warnings, ...result.nextSteps].join('\n'),
    ];
  })
    .option('--name <pkg>', 'Package name')
    .option('--command <cmd>', 'Top-level command')
    .option('--force', 'Replace package.json and preserve source and README');
}
