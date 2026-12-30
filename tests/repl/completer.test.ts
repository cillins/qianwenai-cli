// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import { describe, it, expect } from 'vitest';
import {
  TOP_COMMANDS,
  SUBCOMMANDS,
  COMMAND_FLAGS,
  isSubsequence,
  fuzzyFilter,
  tabCompleter,
  getGhostSuffix,
  stripOptionalCliPrefix,
  unknownCommandMsg,
} from '../../src/repl/completer.js';
import { IMAGE_MODELS } from '../../src/services/image-capabilities.js';
import { stripAnsi } from '../../src/ui/textWrap.js';

describe('stripOptionalCliPrefix', () => {
  it.each(['qianwenai', 'qianwenai-cli', 'qianwen'])('accepts pasted %s commands', (name) => {
    expect(stripOptionalCliPrefix([name, 'models', 'list'])).toEqual(['models', 'list']);
    expect(tabCompleter(name + ' subscription tokenplan addons l')[0]).toEqual(['list']);
    expect(getGhostSuffix(name + ' benefit free-tier free-quota-only sta')).toBe('tus');
  });

  it('removes only the first exact qianwen token', () => {
    expect(stripOptionalCliPrefix(['qianwen', 'billing', 'balance'])).toEqual([
      'billing',
      'balance',
    ]);
    expect(stripOptionalCliPrefix(['qianwen', 'qianwen', 'billing'])).toEqual([
      'qianwen',
      'billing',
    ]);
  });

  it('preserves approximate prefixes, case variants, and qianwen inside arguments', () => {
    expect(stripOptionalCliPrefix(['qianwen-cli', 'billing'])).toEqual(['qianwen-cli', 'billing']);
    expect(stripOptionalCliPrefix(['QianWen', 'billing'])).toEqual(['QianWen', 'billing']);
    expect(stripOptionalCliPrefix(['models', 'search', 'qianwen'])).toEqual([
      'models',
      'search',
      'qianwen',
    ]);
  });
});

describe('fuzzyFilter', () => {
  it('returns all candidates for empty query', () => {
    expect(fuzzyFilter(['auth', 'usage', 'models'], '')).toEqual(['auth', 'usage', 'models']);
  });

  it('matches prefix first', () => {
    expect(fuzzyFilter(['auth', 'usage', 'models'], 'au')).toEqual(['auth']);
  });

  it('matches substring when no prefix', () => {
    expect(fuzzyFilter(['login', 'logout', 'status'], 'gout')).toEqual(['logout']);
  });

  it('matches subsequence as fallback', () => {
    expect(fuzzyFilter(['models', 'config'], 'mdl')).toEqual(['models']);
  });

  it('returns empty for no match', () => {
    expect(fuzzyFilter(['auth', 'usage'], 'xyz')).toEqual([]);
  });

  it('matches case-insensitively and preserves candidate spelling', () => {
    expect(fuzzyFilter(['auth', 'usage'], 'AU')).toEqual(['auth']);
    expect(fuzzyFilter(['UHD', 'DCI'], 'uh')).toEqual(['UHD']);
  });
});

describe('isSubsequence', () => {
  it('matches in-order chars', () => {
    expect(isSubsequence('mdl', 'models')).toBe(true);
  });
  it('rejects out-of-order chars', () => {
    expect(isSubsequence('lmd', 'models')).toBe(false);
  });
  it('handles empty query', () => {
    expect(isSubsequence('', 'models')).toBe(true);
  });
});

// ── Tab completer ────────────────────────────────────────────────────

describe('tabCompleter', () => {
  it('suggests workspace presets and repeatable model filters on the right commands', () => {
    for (const sub of ['summary', 'payg', 'breakdown', 'logs']) {
      expect(tabCompleter(`usage ${sub} --period `)[0]).toContain('24h');
    }
    expect(tabCompleter('usage free-tier --period ')[0]).not.toContain('24h');
    expect(tabCompleter('usage payg --model a --mo')[0]).toEqual(['--model']);
    expect(tabCompleter('usage logs --model a --status 4xx --')[0]).toEqual(
      expect.arrayContaining(['--model', '--status']),
    );
  });

  it('completes project setup independently of plugin init', () => {
    expect(tabCompleter('qianwenai ini')[0]).toEqual(['init']);
    expect(tabCompleter('init --agent co')[0]).toEqual(['codex']);
    expect(tabCompleter('init --agent op')[0]).toEqual(['openclaw']);
    expect(tabCompleter('init --check ')[0]).not.toContain('--upgrade');
    expect(tabCompleter('init --upgrade ')[0]).not.toContain('--check');
    expect(tabCompleter('init --dir sr')[0]).toEqual(['src/']);
    expect(tabCompleter('init --dir package.j')[0]).toEqual([]);
    expect(getGhostSuffix('init --dir sr')).toBe('');
    expect(tabCompleter('plugin init ')[0]).not.toContain('--agent');
  });

  it.each(['events', 'stream'])(
    'completes session %s output switches without values',
    (command) => {
      const line = `agent session ${command} --session-id s `;
      expect(tabCompleter(line + '--us')[0]).toEqual(['--usage']);
      expect(tabCompleter(line + '--usage --ve')[0]).toEqual(['--verbose']);
      expect(tabCompleter(line + '--ra')[0]).toEqual(['--raw']);
      expect(tabCompleter(line + '--raw --fo')[0]).toEqual(['--format']);
      expect(tabCompleter(line + '--verbose --usage ')[0]).not.toContain('--usage');
    },
  );

  it('distinguishes managed resources, event inputs and repeated filter values', () => {
    expect(tabCompleter('qianwenai agent session resource get --r')[0]).toEqual(['--resource-id']);
    expect(tabCompleter('agent session events --type ')[0]).toEqual([]);
    expect(tabCompleter('agent session events --type message --ty')[0]).toEqual(['--type']);
    expect(tabCompleter('agent session stream --delta message --de')[0]).toEqual(['--delta']);
    expect(tabCompleter('agent ')[0]).not.toContain('webhook');
    expect(tabCompleter('agent session list --status idle --st')[0]).toEqual(['--status']);
    expect(tabCompleter('agent deployment list --status paused ')[0]).not.toContain('--status');
    expect(tabCompleter('agent session list --status ')[0]).toEqual([
      'idle',
      'running',
      'terminated',
    ]);
    expect(tabCompleter('agent deployment list --status ')[0]).toEqual(['active', 'paused']);
    expect(tabCompleter('agent skill list --source ')[0]).toEqual(['official', 'customer']);
    expect(tabCompleter('agent session send --interrupt ')[0].sort()).toEqual(
      ['--session-id', '--format', '--api-key', '--help'].sort(),
    );
    expect(tabCompleter('agent list --include-archived --p')[0]).toEqual(['--page']);
  });

  it('offers local paths only on Tab for managed transfers and @file input', () => {
    for (const arg of [
      'file upload --file',
      'file download --output',
      'skill download --output',
      'create --body',
    ]) {
      const prefix = arg.endsWith('--body') ? '@' : '';
      const line = `agent ${arg} ${prefix}package.j`;
      expect(tabCompleter(line)).toEqual([[`${prefix}package.json`], `${prefix}package.j`]);
      expect(getGhostSuffix(line)).toBe('');
    }
    expect(tabCompleter('agent create --body package.j')[0]).toEqual([]);
    expect(tabCompleter('agent file upload --file a.zip ')[0]).not.toContain('--file');
    expect(tabCompleter('agent create --api-key ')[0]).toEqual([]);
    expect(tabCompleter('models list --output ')[0]).toContain('audio');
  });

  it('distinguishes the memory, profile and schema commands', () => {
    expect(getGhostSuffix('qianwenai mem')).toBe('ory');
    expect(tabCompleter('memory profile ')[0]).toEqual(['get', '--help']);
    expect(tabCompleter('memory profile get --u')[0]).toEqual(['--user-id']);
    expect(tabCompleter('memory schema get --')[0]).not.toContain('--user-id');
    expect(tabCompleter('memory schema delete --s')[0]).toEqual(['--schema-id']);
    expect(tabCompleter('memory delete --n')[0]).toEqual(['--node-id']);
    expect(tabCompleter('memory event --w')[0]).toEqual(['--wait']);
  });

  it('repeats project IDs and skill tags and keeps memory inputs mutually exclusive', () => {
    const [messages] = tabCompleter('memory add --project-id p --messages=@chat.json --async ');
    expect(messages).toContain('--project-id');
    expect(messages).not.toContain('--content');
    expect(messages).not.toContain('--skill-tag');
    const [flags] = tabCompleter(
      'memory add --project-id p --skill-tag=tag --content text --async ',
    );
    expect(flags).not.toContain('--project-id');
    expect(flags).toContain('--skill-tag');
    expect(flags).toContain('--wait');
    expect(flags).not.toContain('--async');
    expect(flags).not.toContain('--messages');
    expect(tabCompleter('memory add --user-id ')[0]).toEqual([]);
    expect(getGhostSuffix('memory add --content a')).toBe('');
  });

  it('completes @file paths only on Tab for memory JSON inputs', () => {
    for (const arg of [
      'add --messages',
      'add --metadata',
      'search --messages',
      'schema create --attributes',
    ]) {
      const line = `memory ${arg} @package.j`;
      expect(tabCompleter(line)).toEqual([['@package.json'], '@package.j']);
      expect(getGhostSuffix(line)).toBe('');
    }
    expect(tabCompleter('memory add --content @package.j')[0]).toEqual([]);
  });

  it('repeats only multi-value memory filters and excludes the alternative search input', () => {
    const [flags] = tabCompleter(
      'memory search --messages=@chat.json --library-id lib --project-id p --memory-type=skill ',
    );
    expect(flags).toContain('--project-id');
    expect(flags).toContain('--memory-type');
    expect(flags).not.toContain('--library-id');
    expect(flags).not.toContain('--query');
    expect(flags).not.toContain('--messages');
    expect(tabCompleter('memory search --query text ')[0]).not.toContain('--messages');
    expect(tabCompleter('memory list --project-id p ')[0]).not.toContain('--project-id');
    expect(tabCompleter('memory search --memory-type ')[0]).toEqual(['observation', 'skill']);
    expect(getGhostSuffix('memory search --memory-type sk')).toBe('ill');
  });

  it('takes a timestamp value but treats profile detail as a switch', () => {
    expect(tabCompleter('memory add --timestamp ')[0]).toEqual([]);
    const [flags] = tabCompleter('memory profile get --detail ');
    expect(flags).toContain('--library-id');
    expect(flags).not.toContain('--detail');
  });

  it('scopes memory plans to search and schema writes', () => {
    for (const path of ['memory search', 'memory schema create', 'memory schema update']) {
      expect(tabCompleter(`${path} --plan `)[0]).toEqual(['Pro', 'Lite']);
      expect(getGhostSuffix(`${path} --plan L`)).toBe('ite');
    }
    expect(tabCompleter('subscription status --plan ')[0]).toEqual(['token']);
    expect(tabCompleter('memory schema get --')[0]).not.toContain('--plan');
  });

  it('keeps rewrite choices independent from reranking and plan selection', () => {
    const [flags] = tabCompleter('memory search --rewrite --plan=Pro ');
    expect(flags).not.toContain('--no-rewrite');
    expect(flags).not.toContain('--rerank');
    expect(flags).not.toContain('--no-rerank');
    expect(flags).toContain('--min-score');
    for (const flag of ['--rerank', '--no-rerank']) {
      const [remaining] = tabCompleter(`memory search ${flag} `);
      expect(remaining).not.toContain('--plan');
      expect(remaining).not.toContain('--rerank');
      expect(remaining).not.toContain('--no-rerank');
      expect(remaining).toContain('--rewrite');
    }
  });

  it('keeps document and service suggestions scoped to their RAG subcommands', () => {
    expect(tabCompleter('qianwenai rag doc a')[0]).toEqual(['add']);
    expect(getGhostSuffix('rag doc sta')).toBe('tus');
    expect(tabCompleter('rag doc status --j')[0]).toEqual(['--job-id']);
    expect(tabCompleter('rag service l')[0]).toEqual(['list']);
    expect(tabCompleter('rag update --rerank')[0]).toEqual(['--rerank-min-score']);
    expect(tabCompleter('rag delete --')[0]).not.toContain('--doc-id');
    expect(tabCompleter('rag doc delete --')[0]).toContain('--doc-id');
    for (const command of ['rag delete', 'rag doc delete']) {
      expect(tabCompleter(`${command} --y`)[0]).toEqual(['--yes']);
    }
  });

  it('offers the RAG operation enums without changing order type suggestions', () => {
    expect(tabCompleter('rag create --type ')[0]).toEqual([
      'document',
      'table',
      'image',
      'multimedia',
    ]);
    expect(tabCompleter('rag create --scene lite')[0]).toEqual(['lite_document_qa']);
    expect(tabCompleter('rag create --sink-type ')[0]).toEqual(['DEFAULT', 'BUILT_IN']);
    expect(tabCompleter('rag doc add --chunk-mode ')[0]).toEqual([
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'length',
      'page',
      'regex',
    ]);
    expect(tabCompleter('subscription orders --type ')[0]).toEqual([
      'purchase',
      'renew',
      'upgrade',
    ]);
    expect(tabCompleter('rag doc det')[0]).toEqual(['details']);
    expect(tabCompleter('rag doc add --enable-headers --ch')[0]).toEqual([
      '--chunk-mode',
      '--chunk-size',
    ]);
  });

  it('keeps category and file imports separate while allowing repeated sources', () => {
    for (const command of ['rag create', 'rag doc add']) {
      expect(tabCompleter(command + ' --category-id ')[0]).toEqual([]);
      const categories = tabCompleter(command + ' --category-id c1 ')[0];
      expect(categories).toContain('--category-id');
      expect(categories).not.toContain('--file');
      expect(categories).not.toContain('--file-id');
      expect(tabCompleter(command + ' --file-id=d1 ')[0]).not.toContain('--category-id');
    }
  });

  it('completes request files and keeps chunk flags compatible with their inputs', () => {
    const line = 'rag chunk add --request @package.j';
    expect(tabCompleter(line)).toEqual([['@package.json'], '@package.j']);
    expect(getGhostSuffix(line)).toBe('');
    const native = tabCompleter('rag chunk add --request @chunk.json ')[0];
    for (const field of ['--content', '--title', '--image-url']) {
      expect(native).not.toContain(field);
    }
    expect(native).toContain('--data-id');
    const fields = tabCompleter('rag chunk add --image-url https://example.org/1.png ')[0];
    expect(fields).toContain('--image-url');
    expect(fields).not.toContain('--request');
    expect(tabCompleter('rag chunk update --content ')[0]).toEqual([]);
    expect(tabCompleter('rag chunk update --displayed ')[0]).not.toContain('--no-displayed');
    expect(tabCompleter('rag chunk update --no-displayed ')[0]).not.toContain('--displayed');
    expect(tabCompleter('rag chunk delete --chunk-id a --ch')[0]).toEqual(['--chunk-id']);
  });

  it('offers monitor periods only for RAG monitoring and keeps storage options minimal', () => {
    expect(tabCompleter('rag mon')[0]).toEqual(['monitor']);
    expect(getGhostSuffix('rag stor')).toBe('age');
    expect(tabCompleter('rag storage --')[0]).toEqual([
      '--index-id',
      '--api-key',
      '--format',
      '--help',
    ]);
    expect(tabCompleter('rag monitor --period ')[0]).toEqual(['1h', '6h', '24h', '7d', '30d']);
    expect(tabCompleter('usage summary --period ')[0]).toContain('today');
  });

  it('keeps preset and explicit RAG monitoring intervals mutually exclusive', () => {
    const [preset] = tabCompleter('rag monitor --period=7d ');
    expect(preset).toContain('--details');
    expect(preset).not.toContain('--from');
    expect(preset).not.toContain('--to');
    const [range] = tabCompleter('rag monitor --from 1780900000 ');
    expect(range).toContain('--to');
    expect(range).not.toContain('--period');
    expect(tabCompleter('rag monitor --to=1781000000 ')[0]).not.toContain('--period');
  });

  it.each(['rag create', 'rag doc add'])(
    'repeats file options and completes only local paths on Tab for %s',
    (command) => {
      const prefix = `${command} --file a.txt --file-id=abc --wait`;
      const [flags] = tabCompleter(`${prefix} --`);
      expect(flags).toContain('--file');
      expect(flags).toContain('--file-id');
      expect(flags).not.toContain('--wait');
      const line = `${prefix} --file src/repl/completer.`;
      expect(tabCompleter(line)).toEqual([['src/repl/completer.ts'], 'src/repl/completer.']);
      expect(getGhostSuffix(line)).toBe('');
      expect(tabCompleter(`${prefix} --file-id `)[0]).toEqual([]);
    },
  );

  it('offers the supported knowledge rerankers and avoids contradictory flags', () => {
    expect(tabCompleter('rag retrieve --rerank-model ')[0]).toEqual([
      'qwen3-rerank',
      'qwen3-rerank-hybrid',
    ]);
    expect(tabCompleter('rag retrieve --no-rerank ')[0]).not.toContain('--rerank-model');
    expect(tabCompleter('rag retrieve --rerank-model qwen3-rerank ')[0]).not.toContain(
      '--no-rerank',
    );
  });

  it('empty line → all top commands', () => {
    const [completions, partial] = tabCompleter('');
    expect(completions).toEqual(TOP_COMMANDS);
    expect(partial).toBe('');
  });

  it('partial top command → fuzzy-filtered candidates', () => {
    // "mod" is a prefix of both "models" and "model3d".
    const [completions, partial] = tabCompleter('mod');
    expect(completions).toEqual(['models', 'model3d']);
    expect(partial).toBe('mod');
  });

  it('top command + space → list of subcommands', () => {
    const [completions] = tabCompleter('models ');
    expect(completions).toEqual(['list', 'info', 'search', 'capabilities', '--help']);
  });

  it('partial subcommand → filtered subcommands', () => {
    const [completions, partial] = tabCompleter('models in');
    expect(completions).toEqual(['info']);
    expect(partial).toBe('in');
  });

  it('returns the same completions for a full qianwen prefix and a bare REPL command', () => {
    expect(tabCompleter('qianwenai billing balance re')).toEqual(
      tabCompleter('billing balance re'),
    );
    expect(tabCompleter('qianwenai billing balance recharge --channel ')).toEqual([['alipay'], '']);
    expect(tabCompleter('qianwenai billing balance recharge ')[0]).not.toContain('--method');
    expect(tabCompleter('qianwenai billing balance recharge-history --range ')).toEqual([
      ['1d', '3d', '7d', '30d'],
      '',
    ]);
    expect(tabCompleter('subscription tokenplan purchase token_plan_individual_e')).toEqual([
      ['token_plan_individual_essential'],
      'token_plan_individual_e',
    ]);
    expect(tabCompleter('subscription tokenplan purchase --pro-seat')).toEqual([
      ['--pro-seat-count'],
      '--pro-seat',
    ]);
    expect(tabCompleter('subscription tokenplan purchase --max-seat')).toEqual([
      ['--max-seat-count'],
      '--max-seat',
    ]);
  });

  it('subcommand + space → suggests available flags', () => {
    const [completions] = tabCompleter('usage breakdown ');
    expect(completions).toContain('--model');
    expect(completions).toContain('--granularity');
    expect(completions).toContain('--format');
  });

  it('partial flag → filtered flags', () => {
    const [completions, partial] = tabCompleter('usage breakdown --gr');
    expect(completions).toEqual(['--granularity']);
    expect(partial).toBe('--gr');
  });

  it('after flag with known values + space → suggests values', () => {
    const [completions] = tabCompleter('usage breakdown --granularity ');
    expect(completions).toEqual(['minute', 'hour', 'day', 'month', 'quarter']);
  });

  it('partial value after enumerated flag → filtered values', () => {
    const [completions, partial] = tabCompleter('usage breakdown --granularity m');
    expect(completions).toEqual(['minute', 'month']);
    expect(partial).toBe('m');
  });

  it('already-used flags are removed from suggestions', () => {
    const [completions] = tabCompleter('usage breakdown --model qwen3-max --');
    expect(completions).not.toContain('--model');
    expect(completions).toContain('--granularity');
  });

  it('unknown top command → empty', () => {
    expect(tabCompleter('bogus ')).toEqual([[], '']);
  });

  it('unknown subcommand → empty (no flag suggestion)', () => {
    expect(tabCompleter('models bogus ')).toEqual([[], '']);
  });

  // ── --help auto-injection ───────────────────────────────────────────

  it('top command with subcommands + space → includes --help alongside subcommands', () => {
    const [completions] = tabCompleter('auth ');
    expect(completions).toContain('login');
    expect(completions).toContain('--help');
  });

  it('auth + space → completes to login/logout/status only, never refresh', () => {
    const [completions] = tabCompleter('auth ');
    // The three real auth subcommands must all be offered.
    expect(completions).toContain('login');
    expect(completions).toContain('logout');
    expect(completions).toContain('status');
    // `refresh` was never implemented as an auth subcommand; the completer
    // must not advertise it.
    expect(completions).not.toContain('refresh');
  });

  it('partial --h after top command → completes to --help', () => {
    const [completions, partial] = tabCompleter('auth --h');
    expect(completions).toEqual(['--help']);
    expect(partial).toBe('--h');
  });

  it('subcommand + space → includes --help in flags', () => {
    const [completions] = tabCompleter('models list ');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
  });

  it('partial --h after subcommand → completes to --help', () => {
    const [completions, partial] = tabCompleter('usage summary --h');
    expect(completions).toEqual(['--help']);
    expect(partial).toBe('--h');
  });

  it('command without subcommands (doctor) + space → suggests flags + --help', () => {
    const [completions] = tabCompleter('doctor ');
    expect(completions).toEqual(['--format', '--help']);
  });

  it('doctor --format + space → suggests format values', () => {
    const [completions] = tabCompleter('doctor --format ');
    expect(completions).toEqual(['table', 'json', 'text']);
  });

  it('doctor --format t → fuzzy matches format values', () => {
    const [completions, partial] = tabCompleter('doctor --format t');
    expect(completions).toEqual(['table', 'text']);
    expect(partial).toBe('t');
  });

  it('command without subcommands (version) + partial --h → completes --help', () => {
    const [completions, partial] = tabCompleter('version --h');
    expect(completions).toEqual(['--help']);
    expect(partial).toBe('--h');
  });

  it('subcommand with no defined flags (workspace list) + space → suggests --help', () => {
    // `workspace list` is a real leaf subcommand. It has no further nested
    // subcommands; the completer offers its flags plus the auto-injected --help.
    const [completions] = tabCompleter('workspace list ');
    expect(completions).toContain('--help');
  });

  it('auth refresh + space → empty (refresh is not a valid auth subcommand)', () => {
    // `refresh` was never implemented as an auth subcommand, so it is an
    // unknown subcommand and the completer offers nothing — same contract as
    // any other unknown subcommand (cf. "models bogus ").
    expect(tabCompleter('auth refresh ')).toEqual([[], '']);
  });

  it('--help is excluded once already used', () => {
    const [completions] = tabCompleter('models list --help ');
    expect(completions).not.toContain('--help');
  });

  // ── New option coverage ───────────────────────────────────────────

  it('models list suggests --page, --per-page, --verbose', () => {
    const [completions] = tabCompleter('models list ');
    expect(completions).toContain('--page');
    expect(completions).toContain('--per-page');
    expect(completions).toContain('--verbose');
  });

  it('models search suggests --page, --per-page, --all but not --input/--output', () => {
    const [completions] = tabCompleter('models search term ');
    expect(completions).toContain('--page');
    expect(completions).toContain('--per-page');
    expect(completions).toContain('--all');
    // models search does not support --input/--output (only models list does)
    expect(completions).not.toContain('--input');
    expect(completions).not.toContain('--output');
  });

  it('suggests the local media models and shortcuts in the right commands', () => {
    expect(tabCompleter('models capabilities --output ')[0]).toEqual(['image', 'video']);
    expect(tabCompleter('models capabilities --model happy')[0]).toContain('happywan');
    expect(tabCompleter('image generate --model qwen')[0]).toContain('qwen-image-3.0-pro');
    expect(tabCompleter('image generate --model qwen')[0]).toContain('qwen-image-3.5');
    expect(tabCompleter('video generate --resolution 7')[0]).toContain('720P');
    expect(tabCompleter('video generate --')[0]).toContain('--duration');
  });

  it('offers only the listed Qwen Image models and their supported sizes', () => {
    expect(tabCompleter('image generate --model ')[0]).toEqual(IMAGE_MODELS.map((m) => m.id));
    expect(tabCompleter('image generate --size ')[0]).toEqual(['1K', '2K']);
    expect(tabCompleter('image generate --')[0]).not.toContain('--no-wait');
  });

  it('offers the four video models and completes modes after a prompt', () => {
    expect(tabCompleter('video generate --model ')[0]).toEqual([
      'happywan',
      'happywan-prime',
      'wan3.0-video',
      'wan3.0-video-prime',
    ]);
    expect(tabCompleter('video generate scene --mode ')[0]).toEqual([
      'auto',
      'reference',
      'edit',
      'extend',
    ]);
    expect(tabCompleter('video generate --mode ex')).toEqual([['extend'], 'ex']);
    expect(tabCompleter('image generate --')[0]).not.toContain('--mode');
  });

  it.each(['video generate scene', 'task get vt-123'])(
    'offers each output flag once for %s',
    (command) => {
      expect(tabCompleter(`${command} --out clip.mp4 --save`)[0]).toEqual(['--save-last-frame']);
      expect(getGhostSuffix(`${command} --save-last-`)).toBe('frame');
      for (const arg of ['--save-last-frame end.jpg', '--save-last-frame=end.jpg']) {
        const [flags] = tabCompleter(`${command} ${arg} --`);
        expect(flags).not.toContain('--save-last-frame');
        expect(flags).toContain('--out');
      }
    },
  );

  it('completes music models and audio formats independently of the CLI output format', () => {
    expect(tabCompleter('music generate --model ')[0]).toEqual(['happyshrimp-2.0', 'fun-music-v1']);
    expect(getGhostSuffix('music generate --model happy')).toBe('shrimp-2.0');
    expect(tabCompleter('music generate song --audio-format ')[0]).toEqual(['mp3', 'wav']);
    expect(tabCompleter('music generate song --audio-format wav --format ')[0]).toEqual([
      'table',
      'json',
      'text',
    ]);
  });

  it('repeats music references while hiding used options and their opposites', () => {
    const [flags] = tabCompleter(
      'music generate --title demo --ref-audio a --no-watermark --wait --',
    );
    expect(flags).toContain('--ref-audio');
    expect(flags).toContain('--lyrics');
    for (const flag of ['--title', '--watermark', '--no-watermark', '--wait', '--no-wait']) {
      expect(flags).not.toContain(flag);
    }
  });

  it('offers music files only on Tab, with @ prefixes for lyrics and request bodies', () => {
    for (const arg of ['--ref-audio ', '--out ', '--lyrics @', '--request @']) {
      const line = `music generate ${arg}package.j`;
      expect(tabCompleter(line)[0]).toContain(arg.endsWith('@') ? '@package.json' : 'package.json');
      expect(getGhostSuffix(line)).toBe('');
    }
    expect(tabCompleter('music generate --lyrics ')[0]).toEqual([]);
    expect(tabCompleter('music generate --title ')[0]).toEqual([]);
  });

  it('keeps last-frame input independent of saving a generated frame', () => {
    expect(tabCompleter('video generate --last-frame ref.jpg --')[0]).toContain(
      '--save-last-frame',
    );
    expect(tabCompleter('task get vt-123 --')[0]).not.toContain('--last-frame');
    expect(tabCompleter('image generate --')[0]).not.toContain('--save-last-frame');
  });

  it.each(['video generate scene', 'task get vt-123'])(
    'completes output paths only on Tab for %s',
    (command) => {
      for (const flag of ['--save-last-frame', '--out']) {
        const line = `${command} ${flag} src/repl/completer.`;
        expect(tabCompleter(line)).toEqual([['src/repl/completer.ts'], 'src/repl/completer.']);
        expect(getGhostSuffix(line)).toBe('');
        expect(tabCompleter(`${command} ${flag} src/rep`)[0]).toContain('src/repl/');
        expect(tabCompleter(`${command} ${flag} missing-dir/result`)[0]).toEqual([]);
      }
    },
  );

  it('completes video output values independently of the CLI output format', () => {
    expect(tabCompleter('video generate scene --ratio ')[0]).toEqual([
      'adaptive',
      '21:9',
      '16:9',
      '4:3',
      '1:1',
      '3:4',
      '9:16',
      'UHD',
      'DCI',
    ]);
    expect(tabCompleter('video generate --ratio 16:')).toEqual([['16:9'], '16:']);
    expect(getGhostSuffix('video generate --ratio D')).toBe('CI');
    expect(tabCompleter('video generate --dynamic-range ')[0]).toEqual(['sdr', 'hdr']);
    expect(tabCompleter('video generate --output-format ')[0]).toEqual(['mp4', 'mov']);
    expect(tabCompleter('video generate --output-format mov --format ')[0]).toEqual([
      'table',
      'json',
      'text',
    ]);
    for (const flag of ['--ratio', '--dynamic-range', '--output-format']) {
      expect(tabCompleter('video generate --')[0]).toContain(flag);
      expect(tabCompleter(`video generate ${flag} value --`)[0]).not.toContain(flag);
      expect(tabCompleter('image generate --')[0]).not.toContain(flag);
    }
  });

  it.each(['audio', 'watermark', 'prompt-extend'])(
    'offers both %s switches until one is used and then accepts the next flag',
    (name) => {
      const pair = [`--${name}`, `--no-${name}`];
      expect(tabCompleter('video generate --')[0]).toEqual(expect.arrayContaining(pair));
      for (const flag of pair) {
        const [next] = tabCompleter(`video generate ${flag} `);
        expect(next).toContain('--ratio');
        expect(next).not.toContain(pair[0]);
        expect(next).not.toContain(pair[1]);
      }
    },
  );

  it('keeps only repeatable video reference flags available after use', () => {
    const repeatable = ['--ref-image', '--ref-video', '--ref-audio'];
    const single = ['--first-frame', '--last-frame', '--ref-file', '--ref-link', '--mode'];
    const all = tabCompleter('video generate --')[0];
    expect(all).not.toContain('--image');
    for (const flag of [...repeatable, ...single]) expect(all).toContain(flag);
    for (const flag of single) {
      expect(tabCompleter(`video generate ${flag} value --`)[0]).not.toContain(flag);
    }
    expect(
      tabCompleter('video generate --ref-image a --ref-video b --ref-audio c --ref-')[0],
    ).toEqual(expect.arrayContaining(repeatable));
    expect(getGhostSuffix('video generate --ref-video a --ref-vi')).toBe('deo');
  });

  it('models info suggests --model and --format', () => {
    const [completions] = tabCompleter('models info ');
    expect(completions).toContain('--model');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
  });

  it('auth login suggests --format', () => {
    const [completions] = tabCompleter('auth login ');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
  });

  it('auth logout suggests --format', () => {
    const [completions] = tabCompleter('auth logout ');
    expect(completions).toContain('--format');
  });

  it('auth status suggests --format', () => {
    const [completions] = tabCompleter('auth status ');
    expect(completions).toContain('--format');
  });

  it('version suggests --check and --help', () => {
    const [completions] = tabCompleter('version ');
    expect(completions).toContain('--check');
    expect(completions).toContain('--help');
  });

  it('version partial --ch completes to --check', () => {
    const [completions, partial] = tabCompleter('version --ch');
    expect(completions).toEqual(['--check']);
    expect(partial).toBe('--ch');
  });

  // ── skills command coverage ──────────────────────────────────

  it('top-level command list includes skills', () => {
    expect(TOP_COMMANDS).toContain('skills');
    const [completions, partial] = tabCompleter('skil');
    expect(completions).toEqual(['skills']);
    expect(partial).toBe('skil');
  });

  it('skills + space → suggests list/search/install/pack-install subcommands plus --help', () => {
    expect(SUBCOMMANDS.skills).toEqual(['list', 'search', 'install', 'pack-install']);
    const [completions] = tabCompleter('skills ');
    expect(completions).toEqual(['list', 'search', 'install', 'pack-install', '--help']);
  });

  it('offers output formatting for the offline skill list', () => {
    expect(tabCompleter('skills list --f')[0]).toEqual(['--format']);
  });

  it('skills pack- prefix → completes to pack-install', () => {
    const [completions, partial] = tabCompleter('skills pack-');
    expect(completions).toEqual(['pack-install']);
    expect(partial).toBe('pack-');
  });

  it('partial skills subcommand → filtered candidates', () => {
    const [completions, partial] = tabCompleter('skills in');
    expect(completions).toEqual(['install']);
    expect(partial).toBe('in');
  });

  it('skills search + space → suggests --limit, --format and --help', () => {
    expect(COMMAND_FLAGS['skills search']).toEqual(['--limit', '--format']);
    const [completions] = tabCompleter('skills search term ');
    expect(completions).toContain('--limit');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
  });

  it('skills install + space → suggests --dir, --format and --help but not --limit', () => {
    expect(COMMAND_FLAGS['skills install']).toEqual(['--dir', '--format']);
    const [completions] = tabCompleter('skills install my-skill ');
    expect(completions).toContain('--dir');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
    expect(completions).not.toContain('--limit');
  });

  it('skills install partial --d → completes to --dir', () => {
    const [completions, partial] = tabCompleter('skills install my-skill --d');
    expect(completions).toEqual(['--dir']);
    expect(partial).toBe('--d');
  });

  it('skills pack-install + space → suggests --dir, --format and --help but not --limit', () => {
    expect(COMMAND_FLAGS['skills pack-install']).toEqual(['--dir', '--format']);
    const [completions] = tabCompleter('skills pack-install my-pack ');
    expect(completions).toContain('--dir');
    expect(completions).toContain('--format');
    expect(completions).toContain('--help');
    expect(completions).not.toContain('--limit');
  });

  it('skills pack-install partial --d → completes to --dir', () => {
    const [completions, partial] = tabCompleter('skills pack-install my-pack --d');
    expect(completions).toEqual(['--dir']);
    expect(partial).toBe('--d');
  });

  it('skills search --format + space → suggests format values', () => {
    const [completions] = tabCompleter('skills search term --format ');
    expect(completions).toEqual(['table', 'json', 'text']);
  });
});

// ── Ghost text ───────────────────────────────────────────────────────

describe('getGhostSuffix', () => {
  it('returns empty for empty line', () => {
    expect(getGhostSuffix('')).toBe('');
  });

  it('returns empty when line ends with whitespace', () => {
    expect(getGhostSuffix('models ')).toBe('');
  });

  it('completes a partial top command (single match)', () => {
    // "au" now matches both "auth" and "audio", so it is no longer unique;
    // use a prefix that resolves to a single command.
    expect(getGhostSuffix('mus')).toBe('ic'); // → music
  });

  it('returns longest common prefix when multiple match', () => {
    // co → completion + config — both start with "co"
    // LCP among {completion, config} after "co" is "" (next chars 'm' vs 'n')
    expect(getGhostSuffix('co')).toBe('');
    // 'com' uniquely picks completion → suffix is 'pletion'
    expect(getGhostSuffix('com')).toBe('pletion');
  });

  it('completes a subcommand', () => {
    expect(getGhostSuffix('models in')).toBe('fo');
  });

  it('returns empty for unknown top command', () => {
    expect(getGhostSuffix('xyz')).toBe('');
  });

  it('returns empty for unknown subcommand prefix', () => {
    expect(getGhostSuffix('models xyz')).toBe('');
  });

  it('completes a flag name', () => {
    expect(getGhostSuffix('usage breakdown --gr')).toBe('anularity');
  });

  it('completes a flag value', () => {
    expect(getGhostSuffix('usage breakdown --format te')).toBe('xt');
  });

  it('completes a flag value for 1-level command (doctor --format ta → ble)', () => {
    expect(getGhostSuffix('doctor --format ta')).toBe('ble');
  });

  it('returns the same ghost text for a full qianwen prefix and a bare command', () => {
    expect(getGhostSuffix('qianwenai billing balance re')).toBe(
      getGhostSuffix('billing balance re'),
    );
    expect(getGhostSuffix('qianwenai billing balance recharge --channel ali')).toBe('pay');
  });
});

describe('hidden agent options', () => {
  it('omits Agent-only options from Token Plan purchase completion', () => {
    const agentOptions = [
      '--preview',
      '--confirm',
      '--coupon',
      '--no-coupon',
      '--preview-amount',
      '--balance-deduction',
    ];
    for (const option of agentOptions) {
      expect(COMMAND_FLAGS['subscription tokenplan purchase']).not.toContain(option);
    }
    const [completions] = tabCompleter('subscription tokenplan purchase --');
    for (const option of agentOptions) expect(completions).not.toContain(option);
  });
});

describe('Token Plan seat spec completion', () => {
  it('offers current seat filters without suggesting the other spelling after selection', () => {
    const seats = 'subscription tokenplan seats ';
    expect(tabCompleter(seats + '--seat-type ')[0]).toEqual(['standard', 'pro', 'max']);
    expect(tabCompleter(seats + '--status ')[0]).toEqual(['active', 'expired', 'refunded', 'all']);
    expect(tabCompleter(seats + '--assignment ')[0]).toEqual(['assigned', 'unassigned']);
    expect(tabCompleter(seats + '--seat-type max ')[0]).not.toContain('--spec-type');
    expect(tabCompleter(seats + '--spec-type=max ')[0]).not.toContain('--seat-type');
  });

  it('offers standard, pro and max after --spec-type', () => {
    expect(tabCompleter('subscription tokenplan seats --spec-type ')).toEqual([
      ['standard', 'pro', 'max'],
      '',
    ]);
  });

  it('completes max from its prefix', () => {
    expect(tabCompleter('subscription tokenplan seats --spec-type m')).toEqual([['max'], 'm']);
  });
});

// ── Unknown-command message ──────────────────────────────────────────

describe('unknownCommandMsg', () => {
  it('shows did-you-mean for typo of a top command', () => {
    const msg = stripAnsi(unknownCommandMsg('mdoels'));
    expect(msg).toContain('Unknown command: mdoels.');
    expect(msg).toContain('Did you mean models?');
  });

  it('shows did-you-mean for typo of a subcommand under known top', () => {
    const msg = stripAnsi(unknownCommandMsg('models lst'));
    expect(msg).toContain('Did you mean list?');
  });

  it('falls back to generic help hint when nothing matches', () => {
    const msg = stripAnsi(unknownCommandMsg('totally-bogus-thing'));
    expect(msg).toContain('Run help for available commands.');
    expect(msg).not.toContain('Did you mean');
  });

  it('does not suggest subcommand when top command itself is unknown', () => {
    const msg = stripAnsi(unknownCommandMsg('bogus list'));
    expect(msg).not.toContain('Did you mean');
  });
});

describe('tabCompleter — yunqi 三级补全', () => {
  const RESOURCES = ['forums', 'exhibitors', 'subscriptions', 'summaries', '--help'];

  it('yunqi + 空格 → 子命令', () => {
    expect(tabCompleter('yunqi ')[0]).toEqual(['list', 'subscribe', 'unsubscribe', '--help']);
  });

  it('yunqi list + 空格 → 资源名而非 flag', () => {
    expect(tabCompleter('yunqi list ')[0]).toEqual(RESOURCES);
  });

  it('部分资源名 → 过滤后的候选', () => {
    const [completions, partial] = tabCompleter('yunqi list su');
    expect(completions).toEqual(['subscriptions', 'summaries']);
    expect(partial).toBe('su');
  });

  it('未知资源名 → 无候选', () => {
    expect(tabCompleter('yunqi list typo ')[0]).toEqual([]);
  });

  it('forums 只提示论坛 flag，不提示展商专属 flag', () => {
    const [completions] = tabCompleter('yunqi list forums ');
    expect(completions).toContain('--industry');
    expect(completions).toContain('--theme-name');
    expect(completions).toContain('--page');
    expect(completions).toContain('--format');
    expect(completions).not.toContain('--enabled');
    expect(completions).not.toContain('--hall-name');
  });

  it('exhibitors 只提示展商 flag，不提示论坛专属 flag', () => {
    const [completions] = tabCompleter('yunqi list exhibitors ');
    expect(completions).toContain('--enabled');
    expect(completions).toContain('--hall-name');
    expect(completions).toContain('--format');
    expect(completions).not.toContain('--industry');
    expect(completions).not.toContain('--theme-name');
    expect(completions).not.toContain('--guest-name');
  });

  it('subscriptions 不接受业务参数，只提示 --format', () => {
    expect(tabCompleter('yunqi list subscriptions ')[0]).toEqual(['--format', '--help']);
  });

  it('summaries 只提示 --forum-id 与 --format', () => {
    expect(tabCompleter('yunqi list summaries ')[0]).toEqual(['--forum-id', '--format', '--help']);
  });

  it('--enabled 后提示 true/false', () => {
    expect(tabCompleter('yunqi list exhibitors --enabled ')).toEqual([['true', 'false'], '']);
  });

  it('两个资源共享的 --keyword 在两侧都可补全', () => {
    expect(tabCompleter('yunqi list forums --key')[0]).toEqual(['--keyword']);
    expect(tabCompleter('yunqi list exhibitors --key')[0]).toEqual(['--keyword']);
  });

  it('已用过的 flag 不再重复提示', () => {
    const [completions] = tabCompleter('yunqi list summaries --forum-id F-1 ');
    expect(completions).not.toContain('--forum-id');
    expect(completions).toContain('--format');
  });

  it('静态补全表与运行时校验的资源集合一致', () => {
    expect(SUBCOMMANDS['yunqi list']).toEqual([
      'forums',
      'exhibitors',
      'subscriptions',
      'summaries',
    ]);
    for (const resource of SUBCOMMANDS['yunqi list']) {
      expect(COMMAND_FLAGS[`yunqi list ${resource}`]).toBeDefined();
    }
  });
});
