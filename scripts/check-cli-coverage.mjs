// Offline smoke test for https://platform.qianwenai.com/docs/api-reference/preparation/cli
// Update cli-coverage.txt when adopting a new reference version. Each row lists
// one command and its public long flags. Only command words and --help are run.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';

const run = promisify(execFile);
const entry = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../dist/bin/qianwenai.js', import.meta.url));
if (!existsSync(entry)) throw new Error(`Missing ${entry}. Run npm run build first.`);

const commands = new Map();
const manifest = readFileSync(new URL('./cli-coverage.txt', import.meta.url), 'utf8');
for (const row of manifest.trim().split(/\r?\n/)) {
  const [name, ...flags] = row.split(' --');
  if (!/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/.test(name) || commands.has(name)) {
    throw new Error(`Invalid or duplicate command in cli-coverage.txt: ${row}`);
  }
  // Keep the 1.13.0 manifest intact. Only video generate renames the first-frame option.
  commands.set(
    name,
    flags.map((flag) => {
      if (name === 'video generate' && flag === 'image') return '--first-frame';
      return '--' + flag;
    }),
  );
}
const cases = [
  ['', ['--format', '--quiet', '--version', '--help']],
  ['models capabilities', ['--model', '--output', '--format']],
  ['skills list', ['--format']],
  ['task get', ['--save-last-frame']],
  [
    'video generate',
    [
      '--duration',
      '--resolution',
      '--ratio',
      '--dynamic-range',
      '--output-format',
      '--audio',
      '--no-audio',
      '--watermark',
      '--no-watermark',
      '--prompt-extend',
      '--no-prompt-extend',
      '--last-frame',
      '--save-last-frame',
      '--ref-image',
      '--ref-video',
      '--ref-audio',
      '--ref-file',
      '--ref-link',
      '--mode',
    ],
  ],
  ['login', commands.get('auth login')],
  ['logout', commands.get('auth logout')],
  ...commands,
];

// Keep the user's config, plugins, and API keys outside these subprocesses.
const home = mkdtempSync(join(tmpdir(), 'qianwenai-help-'));
const failures = [];
async function check([command, flags]) {
  const name = command ? `qianwenai ${command}` : 'qianwenai';
  const args = command ? command.split(' ') : [];
  try {
    const { stdout } = await run(process.execPath, [entry, ...args, '--help'], {
      timeout: 15_000,
      cwd: home,
      env: { HOME: home, USERPROFILE: home, NO_COLOR: '1', PATH: process.env.PATH },
    });
    const help = stripVTControlCharacters(stdout);
    // Catch parent-level help returned with exit code 0 for an unknown subcommand.
    const usage = help.replace(/\s+/g, ' ').trim();
    if (!usage.startsWith(`Usage: ${name} `)) throw new Error(usage.slice(0, 90));
    const declared = new Set(
      Array.from(help.matchAll(/^[ \t]*(?:-\w, )?(--[a-z0-9-]+)/gm), (match) => match[1]),
    );
    if (command === 'video generate' && /--image(?![\w-])/.test(help)) {
      throw new Error('unexpected --image in help, use --first-frame');
    }
    if (command === 'video generate' && /--seed(?![\w-])/.test(help)) {
      throw new Error('unexpected --seed in help');
    }
    const missing = flags.filter((flag) => !declared.has(flag));
    if (missing.length) throw new Error(`missing flags ${missing.join(', ')}`);
  } catch (error) {
    failures.push(`${name} --help: ${error.message.slice(0, 300)}`);
  }
}

try {
  const pending = cases.values();
  const workers = Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    for (const item of pending) await check(item);
  });
  await Promise.all(workers);
} finally {
  rmSync(home, { recursive: true, force: true });
}

if (failures.length) {
  console.error(failures.sort().join('\n'));
  console.error(`${failures.length} of ${cases.length} help checks failed.`);
  process.exitCode = 1;
} else {
  const count = Array.from(commands.values()).reduce((n, flags) => n + flags.length, 0);
  console.log(
    `Verified ${commands.size} commands and ${count} flags from the 1.13.0 CLI reference (video --image renamed to --first-frame), local media extensions, root help and login/logout aliases.`,
  );
}
