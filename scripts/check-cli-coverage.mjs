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
  // Keep upstream spellings in the manifest. Only video generate renames the first frame.
  commands.set(
    name,
    flags.map((flag) => {
      if (name === 'video generate' && flag === 'image') return '--first-frame';
      return '--' + flag;
    }),
  );
}
const agentCommands = readFileSync(new URL('./agent-coverage.txt', import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => {
    const [name, method, path] = line.split(/ (?=(?:GET|POST|DELETE) |\/)/);
    if (!/^agent [a-z -]+$/.test(name) || !method || !path)
      throw new Error('Invalid Managed Agent route');
    const flags = ['--api-key', '--format'];
    if (name === 'agent session events' || name === 'agent session stream') {
      flags.push('--usage', '--verbose', '--raw');
    }
    return [name, flags];
  });
const cases = [
  ...agentCommands,
  ['', ['--format', '--quiet', '--version', '--help']],
  ['init', ['--check', '--upgrade', '--skip-auth', '--agent', '--dir', '--format']],
  ['models capabilities', ['--model', '--output', '--format']],
  ['skills list', ['--format']],
  // The 1.15.0 reference retains only a migration notice for usage free-tier.
  // Check the local compatibility flags separately from the upstream count.
  ['usage free-tier', ['--from', '--to', '--period', '--format']],
  ['subscription tokenplan seats', ['--spec-type']],
  ['task get', ['--save-last-frame']],
  ['rag list', ['--index-name', '--page', '--page-size', '--api-key', '--format']],
  [
    'rag create',
    [
      '--name',
      '--description',
      '--type',
      '--scene',
      '--sink-type',
      '--embedding-model',
      '--multimodal-embedding-model',
      '--chunk-size',
      '--file',
      '--file-id',
      '--category-id',
      '--wait',
      '--api-key',
      '--format',
    ],
  ],
  [
    'rag update',
    ['--index-id', '--name', '--description', '--rerank-min-score', '--api-key', '--format'],
  ],
  ['rag delete', ['--index-id', '--yes', '--api-key', '--format']],
  [
    'rag monitor',
    ['--index-id', '--period', '--from', '--to', '--details', '--api-key', '--format'],
  ],
  ['rag storage', ['--index-id', '--api-key', '--format']],
  ['rag doc list', ['--index-id', '--page', '--page-size', '--api-key', '--format']],
  ['rag doc details', ['--index-id', '--page', '--page-size', '--api-key', '--format']],
  [
    'rag doc add',
    [
      '--index-id',
      '--file',
      '--file-id',
      '--category-id',
      '--chunk-mode',
      '--chunk-size',
      '--overlap-size',
      '--separator',
      '--enable-headers',
      '--wait',
      '--api-key',
      '--format',
    ],
  ],
  ['rag doc delete', ['--index-id', '--doc-id', '--yes', '--api-key', '--format']],
  ['rag doc status', ['--index-id', '--job-id', '--wait', '--api-key', '--format']],
  ['rag chunk list', ['--index-id', '--doc-id', '--page', '--page-size', '--api-key', '--format']],
  [
    'rag chunk add',
    [
      '--index-id',
      '--data-id',
      '--content',
      '--title',
      '--image-url',
      '--request',
      '--api-key',
      '--format',
    ],
  ],
  [
    'rag chunk update',
    [
      '--index-id',
      '--chunk-id',
      '--data-id',
      '--content',
      '--title',
      '--displayed',
      '--no-displayed',
      '--api-key',
      '--format',
    ],
  ],
  ['rag chunk delete', ['--index-id', '--chunk-id', '--yes', '--api-key', '--format']],
  ['rag service list', ['--page', '--page-size', '--api-key', '--format']],
  [
    'rag retrieve',
    [
      '--index-id',
      '--query',
      '--dense-top-k',
      '--sparse-top-k',
      '--rerank',
      '--no-rerank',
      '--rerank-model',
      '--api-key',
      '--format',
    ],
  ],
  ['rag search', ['--agent-id', '--query', '--limit', '--api-key', '--format']],
  [
    'memory add',
    [
      '--user-id',
      '--timestamp',
      '--content',
      '--messages',
      '--library-id',
      '--project-id',
      '--schema-id',
      '--metadata',
      '--async',
      '--wait',
      '--skill-name',
      '--skill-description',
      '--skill-tag',
      '--api-key',
      '--format',
    ],
  ],
  ['memory event', ['--event-id', '--wait', '--api-key', '--format']],
  [
    'memory list',
    ['--user-id', '--library-id', '--project-id', '--page', '--page-size', '--api-key', '--format'],
  ],
  [
    'memory search',
    [
      '--user-id',
      '--query',
      '--messages',
      '--library-id',
      '--project-id',
      '--memory-type',
      '--limit',
      '--min-score',
      '--rewrite',
      '--no-rewrite',
      '--rerank',
      '--no-rerank',
      '--plan',
      '--api-key',
      '--format',
    ],
  ],
  ['memory update', ['--user-id', '--node-id', '--content', '--api-key', '--format']],
  ['memory delete', ['--node-id', '--yes', '--api-key', '--format']],
  [
    'memory profile get',
    ['--user-id', '--schema-id', '--library-id', '--detail', '--api-key', '--format'],
  ],
  [
    'memory schema create',
    ['--name', '--description', '--attributes', '--plan', '--api-key', '--format'],
  ],
  ['memory schema list', ['--page', '--page-size', '--api-key', '--format']],
  ['memory schema get', ['--schema-id', '--api-key', '--format']],
  [
    'memory schema update',
    ['--schema-id', '--name', '--description', '--plan', '--api-key', '--format'],
  ],
  ['memory schema delete', ['--schema-id', '--yes', '--api-key', '--format']],
  [
    'music generate',
    [
      '--lyrics',
      '--title',
      '--ref-audio',
      '--audio-format',
      '--watermark',
      '--no-watermark',
      '--wait',
      '--no-wait',
    ],
  ],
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
    `Verified ${commands.size} command sections and ${count} flags from the 1.15.0 CLI reference (video --image renamed to --first-frame), local compatibility flags, ${agentCommands.length} Managed Agent commands, local media, RAG and memory extensions, root help and login/logout aliases.`,
  );
}
