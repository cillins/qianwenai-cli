// Compare only syntax. No remote content is executed or copied into the project.
import { readFile } from 'node:fs/promises';

const url = 'https://platform.qianwenai.com/docs/api-reference/preparation/cli.md';
const flags = (text) => new Set(text.match(/--[a-z][a-z0-9-]*/g) ?? []);
const local = new Map();
const manifest = await readFile(new URL('./cli-coverage.txt', import.meta.url), 'utf8');
for (const line of manifest.trim().split(/\r?\n/)) {
  local.set(line.split(' --')[0], flags(line));
}

const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
if (!response.ok) throw new Error(`CLI reference returned HTTP ${response.status}`);
const text = (await response.text()).replaceAll('\r\n', '\n');
const upstream = new Map();
for (const match of text.matchAll(/^### ([a-z][a-z0-9 -]*)\n([\s\S]*?)(?=^##|(?![\s\S]))/gm)) {
  const [, name, body] = match;
  const usage = [...body.matchAll(/\x60{3}text\n([\s\S]*?)\x60{3}/g)].map((m) => m[1]);
  if (!usage.length)
    usage.push(...body.split('\n').filter((line) => line.startsWith('qianwen ' + name + ' ')));
  const column = [...body.matchAll(/^\|\s*(\x60--[^|\n]*)\|/gm)].map((m) => m[1]);
  upstream.set(name, flags([...usage, ...column].join('\n')));
}
if (upstream.size === 0)
  throw new Error('No command sections found. Check the upstream Markdown format.');
console.log(
  `Upstream ${text.match(/版本\s+\*\*([\d.]+)/)?.[1] ?? 'unknown'} · ${upstream.size} commands`,
);
for (const name of new Set([...local.keys(), ...upstream.keys()])) {
  const a = local.get(name),
    b = upstream.get(name);
  if (!a || !b) {
    console.log(a ? '-' : '+', name);
    process.exitCode = 1;
    continue;
  }
  const changed = [
    ...[...a].filter((f) => !b.has(f)).map((f) => '-' + f),
    ...[...b].filter((f) => !a.has(f)).map((f) => '+' + f),
  ];
  if (changed.length) {
    console.log(name, changed.join(' '));
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('Command names and options match scripts/cli-coverage.txt.');
