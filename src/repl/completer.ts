// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * REPL helpers — extracted from repl.ts so they're testable without
 * standing up readline / process.stdin.
 *
 * The command tree (TOP_COMMANDS / SUBCOMMANDS / COMMAND_FLAGS / FLAG_VALUES)
 * is hand-maintained: it must stay in sync with src/commands/ on changes.
 */

import { readdirSync } from 'node:fs';
import { sep } from 'node:path';
import { managedRepeatable, managedSwitches, managedValues } from '../managed-agent.js';
import {
  extraGroups,
  extraCommands,
  extraFlags,
  managedPathFlags,
  memoryPlans,
  memorySkillFlags,
  memorySwitches,
  memoryTypes,
  ragFileFlags,
  ragSwitches,
  ragValues,
} from './extended-commands.js';
import chalk from 'chalk';
import { site } from '../site.js';
import { IMAGE_MODELS, IMAGE_SIZES } from '../services/image-capabilities.js';
import { INIT_AGENTS } from '../services/init-target.js';
import { MUSIC_MODELS } from '../services/music-models.js';
import {
  VIDEO_DYNAMIC_RANGES,
  VIDEO_MODELS,
  VIDEO_MODES,
  VIDEO_OUTPUT_FORMATS,
  VIDEO_RATIOS,
  VIDEO_RESOLUTIONS,
  videoReferenceOptions,
  videoSwitchOptions,
} from '../services/video-capabilities.js';
import { didYouMean } from '../utils/strings.js';
import {
  SUPPORTED_CHANNELS,
  getChannelsForScope,
  SCOPE_TOKENPLAN_PURCHASE,
} from '../config/payment-channels.js';
import { TOKEN_PLAN_PURCHASE_TYPES } from '../types/tokenplan-purchase.js';

/**
 * Remove one optional CLI executable token from REPL input.
 *
 * Users commonly paste a complete one-shot command into the interactive
 * prompt. Commander receives its executable name separately, so retaining the
 * pasted prefix would make it look like an unknown top-level command.
 */
export function stripOptionalCliPrefix(tokens: readonly string[]): string[] {
  return [site.cliName, site.npmPackage, 'qianwen'].includes(tokens[0])
    ? tokens.slice(1)
    : [...tokens];
}

// ── Command tree ──────────────────────────────────────────────────────

export const TOP_COMMANDS = [
  // Identity & primary resources
  'auth',
  ...Object.keys(extraGroups),
  'models',
  // Model invocation
  'chat',
  'image',
  'video',
  'audio',
  'model3d',
  'music',
  'task',
  'usage',
  // Billing & subscription
  'billing',
  'subscription',
  // Account-scoped resources
  'workspace',
  // Operations & references
  'support',
  'update',
  'docs',
  'skills',
  // Local utilities & meta
  'config',
  'doctor',
  'completion',
  'version',
  'yunqi',
  // REPL built-ins
  'help',
  'clear',
];

export const SUBCOMMANDS: Record<string, string[]> = {
  ...extraCommands,
  auth: ['login', 'logout', 'status'],
  models: ['list', 'info', 'search', 'capabilities'],
  chat: ['create'],
  image: ['generate'],
  video: ['generate'],
  audio: ['speech', 'transcribe'],
  model3d: ['generate'],
  music: ['generate'],
  task: ['get'],
  usage: ['summary', 'free-tier', 'payg', 'breakdown', 'logs'],
  billing: ['overview', 'total-due', 'payg-breakdown', 'limit', 'breakdown', 'summary', 'balance'],
  'billing balance': ['summary', 'recharge', 'recharge-history'],
  subscription: ['status', 'orders', 'tokenplan'],
  'subscription tokenplan': ['list', 'purchase', 'status', 'seats', 'addons'],
  workspace: ['list', 'limit'],
  support: ['list', 'view', 'create', 'reply', 'close', 'rate'],
  docs: ['search', 'view'],
  skills: ['list', 'search', 'install', 'pack-install'],
  config: ['list', 'get', 'set', 'unset'],
  completion: ['install', 'generate'],
  yunqi: ['list', 'subscribe', 'unsubscribe'],
  'yunqi list': ['forums', 'exhibitors', 'subscriptions', 'summaries'],
};

/** Switches and the descriptions of their positive and negative forms. */
const waitSwitch = [
  'wait',
  'Wait for the task to complete',
  'Return the task id immediately',
] as const;
export const VIDEO_SWITCHES = [
  ...videoSwitchOptions.map(([, name, on, off]) => [name, on, off] as const),
  waitSwitch,
] as const;
export const MUSIC_SWITCHES = [
  ['watermark', 'Enable the audible AI watermark', 'Disable the audible AI watermark (default)'],
  waitSwitch,
] as const;

/** Available flags per "cmd subcmd". */
export const COMMAND_FLAGS: Record<string, string[]> = {
  ...extraFlags,
  'models list': ['--input', '--output', '--all', '--page', '--per-page', '--verbose', '--format'],
  'models info': ['--model', '--format'],
  'models capabilities': ['--model', '--output', '--format'],
  'models search': ['--page', '--per-page', '--all', '--format'],
  'chat create': [
    '--model',
    '--temperature',
    '--max-tokens',
    '--stream',
    '--thinking',
    '--no-thinking',
    '--image',
    '--video',
    '--request',
    '--api-key',
    '--format',
  ],
  'image generate': [
    '--model',
    '--size',
    '--n',
    '--image',
    '--out',
    '--response-format',
    '--request',
    '--timeout',
    '--api-key',
    '--format',
  ],
  'video generate': [
    '--model',
    ...videoReferenceOptions.map(([, flag]) => flag),
    '--duration',
    '--resolution',
    '--ratio',
    '--dynamic-range',
    '--output-format',
    ...VIDEO_SWITCHES.flatMap(([name]) => [`--${name}`, `--no-${name}`]),
    '--timeout',
    '--out',
    '--save-last-frame',
    '--request',
    '--api-key',
    '--format',
  ],
  'audio speech': ['--model', '--voice', '--out', '--request', '--api-key', '--format'],
  'audio transcribe': [
    '--model',
    '--language',
    '--wait',
    '--no-wait',
    '--timeout',
    '--request',
    '--api-key',
    '--format',
  ],
  'model3d generate': [
    '--model',
    '--image',
    '--texture-quality',
    '--wait',
    '--no-wait',
    '--timeout',
    '--out',
    '--request',
    '--api-key',
    '--format',
  ],
  'music generate': [
    '--model',
    '--lyrics',
    '--title',
    '--ref-audio',
    '--audio-format',
    ...MUSIC_SWITCHES.flatMap(([name]) => [`--${name}`, `--no-${name}`]),
    '--out',
    '--timeout',
    '--no-stream',
    '--request',
    '--api-key',
    '--format',
  ],
  'task get': ['--out', '--save-last-frame', '--api-key', '--format'],
  'usage summary': ['--workspace', '--from', '--to', '--period', '--format'],
  'usage breakdown': [
    '--workspace',
    '--model',
    '--granularity',
    '--from',
    '--to',
    '--period',
    '--days',
    '--format',
  ],
  'usage free-tier': ['--from', '--to', '--period', '--format'],
  'usage payg': [
    '--workspace',
    '--model',
    '--page',
    '--page-size',
    '--sort-field',
    '--sort-order',
    '--from',
    '--to',
    '--period',
    '--days',
    '--format',
  ],
  'usage logs': [
    '--workspace',
    '--from',
    '--to',
    '--period',
    '--model',
    '--status',
    '--request-id',
    '--page',
    '--page-size',
    '--format',
  ],
  'billing limit': ['--format'],
  'billing breakdown': [
    '--granularity',
    '--group-by',
    '--from',
    '--to',
    '--period',
    '--charge-type',
    '--top',
    '--format',
  ],
  'billing summary': ['--from', '--to', '--charge-type', '--format'],
  'billing balance': [],
  'billing balance summary': ['--format'],
  'billing balance recharge': ['--channel', '--amount', '--format'],
  'billing balance recharge-history': [
    '--start-time',
    '--end-time',
    '--range',
    '--page',
    '--page-size',
    '--format',
  ],
  'subscription status': ['--plan', '--format'],
  'subscription orders': [
    '--payment-status',
    '--order-id',
    '--detail',
    '--from',
    '--to',
    '--type',
    '--page',
    '--page-size',
    '--format',
  ],
  'subscription tokenplan': [],
  'subscription tokenplan list': ['--include-models', '--edition', '--billing-cycle', '--format'],
  'subscription tokenplan purchase': [
    '--billing-cycle',
    '--channel',
    '--standard-seat-count',
    '--pro-seat-count',
    '--max-seat-count',
    '--auto-renew',
    '--no-auto-renew',
    '--format',
  ],
  'subscription tokenplan status': ['--edition', '--format'],
  'subscription tokenplan seats': [
    '--seat-type',
    '--status',
    '--member-id',
    '--assignment',
    '--spec-type',
    '--page',
    '--page-size',
    '--format',
  ],
  'account info': ['--format'],
  'api-key list': ['--description', '--workspace', '--page', '--page-size', '--format'],
  'workspace list': ['--format'],
  'workspace limit': ['--format'],
  'alert rules': ['--resource-type', '--page', '--page-size', '--format'],
  'alert history': ['--rule-id', '--from', '--to', '--period', '--page', '--page-size', '--format'],
  'alert notifications': [
    '--alert-history-id',
    '--from',
    '--to',
    '--next-token',
    '--page-size',
    '--format',
  ],
  'alert templates': ['--source', '--page', '--page-size', '--format'],
  'support list': ['--page', '--page-size', '--format'],
  'support view': ['--format'],
  'support create': [
    '--list-categories',
    '--category-id',
    '--description',
    '--accept-language',
    '--format',
  ],
  'support reply': ['--message', '--format'],
  'support close': ['--yes', '--format'],
  'support confirm': ['--format'],
  'support rate': ['--rating', '--comment', '--format'],
  'docs search': ['--limit', '--page', '--language', '--view', '--format'],
  'docs view': ['--format'],
  'skills list': ['--format'],
  'skills search': ['--limit', '--format'],
  'skills install': ['--dir', '--format'],
  'skills pack-install': ['--dir', '--format'],
  'config list': ['--format'],
  'config get': ['--format'],
  'config set': ['--format'],
  'config unset': ['--format'],
  'auth login': ['--format', '--init-only', '--complete', '--timeout'],
  'auth logout': ['--format'],
  'auth status': ['--format'],
  update: [],
  doctor: ['--format'],
  version: ['--check'],
  'completion install': ['--shell'],
  'completion generate': ['--shell'],
  'yunqi list': [],
  'yunqi list forums': [
    '--page',
    '--page-size',
    '--industry',
    '--interest',
    '--location',
    '--forum-id',
    '--keyword',
    '--forum-name',
    '--member-name',
    '--theme-name',
    '--topic-name',
    '--guest-name',
    '--company-name',
    '--format',
  ],
  'yunqi list exhibitors': [
    '--page',
    '--page-size',
    '--keyword',
    '--company-name',
    '--hall-name',
    '--zone-name',
    '--booth-name',
    '--exhibit-name',
    '--enabled',
    '--format',
  ],
  'yunqi list subscriptions': ['--format'],
  'yunqi list summaries': ['--forum-id', '--format'],
  'yunqi subscribe': ['--forum-id', '--format'],
  'yunqi unsubscribe': ['--forum-id', '--format'],
};

/** Universal flag injected into every command level. */
const HELP_FLAG = '--help';
export const REPEATABLE_VIDEO_FLAGS = new Set(['--ref-image', '--ref-video', '--ref-audio']);

/** Valid values per flag (for flags that take an enumerated argument). */
export const FLAG_VALUES: Record<string, string[]> = {
  '--format': ['table', 'json', 'text'],
  '--granularity': ['day', 'month', 'quarter'],
  '--period': ['today', 'yesterday', 'week', 'month', 'last-month', 'quarter', 'year'],
  '--shell': ['bash', 'zsh', 'fish'],
  '--input': ['text', 'image', 'audio', 'video'],
  '--output': ['text', 'image', 'audio', 'video'],
  '--charge-type': ['all', 'subscription', 'payg'],
  '--type': ['purchase', 'renew', 'upgrade'],
  '--source': ['official', 'custom'],
  '--language': ['en', 'zh'],
  '--edition': ['all', 'individual', 'team'],
  '--billing-cycle': ['monthly', 'quarterly', 'yearly'],
  '--spec-type': ['standard', 'pro', 'max'],
  '--status': ['0', '2xx', '4xx', '5xx'],
  '--group-by': ['model', 'api-key'],
  '--channel': SUPPORTED_CHANNELS,
  '--range': ['1d', '3d', '7d', '30d'],
  '--enabled': ['true', 'false'],
  '--texture-quality': ['standard', 'detailed'],
  '--response-format': ['url', 'b64'],
};

/** Per-command flag value overrides (takes precedence over FLAG_VALUES). */
export const COMMAND_FLAG_VALUES: Record<string, Record<string, string[]>> = {
  ...managedValues,
  init: { '--agent': [...INIT_AGENTS] },
  ...ragValues,
  'memory search': { '--plan': memoryPlans, '--memory-type': memoryTypes },
  'memory schema create': { '--plan': memoryPlans },
  'memory schema update': { '--plan': memoryPlans },
  'subscription status': { '--plan': ['token'] },
  'models capabilities': {
    '--output': ['image', 'video'],
    '--model': [...IMAGE_MODELS, ...VIDEO_MODELS].map((m) => m.id),
  },
  'image generate': { '--size': [...IMAGE_SIZES], '--model': IMAGE_MODELS.map((m) => m.id) },
  'music generate': { '--model': [...MUSIC_MODELS], '--audio-format': ['mp3', 'wav'] },
  'video generate': {
    '--mode': [...VIDEO_MODES],
    '--resolution': [...VIDEO_RESOLUTIONS],
    '--ratio': [...VIDEO_RATIOS],
    '--dynamic-range': [...VIDEO_DYNAMIC_RANGES],
    '--output-format': [...VIDEO_OUTPUT_FORMATS],
    '--model': VIDEO_MODELS.map((m) => m.id),
  },
  'benefit coupon': {
    '--type': ['voucher', 'full-reduction', 'discount'],
    '--status': ['active', 'fully-redeemed', 'expired', 'voided'],
  },
  'benefit free-tier': {
    '--status': ['eligible', 'exhausted', 'expired', 'low-balance', 'expiring-soon'],
  },
  'benefit agent-infra free-tier': {
    '--status': ['active', 'exhausted', 'expired', 'low-balance', 'expiring-soon'],
  },
  'billing overview': { '--charge-type': ['all', 'payg', 'subscription'] },
  'billing breakdown': {
    '--group-by': ['model', 'api-key'],
    '--granularity': ['day', 'month'],
  },
  'subscription tokenplan purchase': {
    '--channel': getChannelsForScope(SCOPE_TOKENPLAN_PURCHASE),
  },
  'usage payg': {
    '--sort-field': ['callCount', 'callSuccessCount'],
    '--sort-order': ['asc', 'desc', 'none'],
    '--page-size': ['10', '20', '50'],
  },
  'usage breakdown': {
    '--granularity': ['minute', 'hour', 'day', 'month', 'quarter'],
  },
  'usage logs': {
    '--period': ['today', 'yesterday', 'week', '1h', '3h', '6h', '24h', '7d', '14d'],
  },
};

/** Resolve flag values with command-specific overrides. */
function getFlagValues(cmdKey: string, flag: string): string[] | undefined {
  return COMMAND_FLAG_VALUES[cmdKey]?.[flag] ?? FLAG_VALUES[flag];
}

// ── Fuzzy helpers ─────────────────────────────────────────────────────

/** True if every character of query appears in order in target. */
export function isSubsequence(query: string, target: string): boolean {
  let qi = 0;
  for (let i = 0; i < target.length && qi < query.length; i++) {
    if (target[i] === query[qi]) qi++;
  }
  return qi === query.length;
}

/**
 * Filter candidates against a partial string.
 * Priority: prefix match → substring match → subsequence match.
 */
export function fuzzyFilter(candidates: string[], partial: string): string[] {
  if (!partial) return candidates;
  const q = partial.toLowerCase();
  const prefix = candidates.filter((c) => c.toLowerCase().startsWith(q));
  if (prefix.length) return prefix;
  const sub = candidates.filter((c) => c.toLowerCase().includes(q));
  if (sub.length) return sub;
  return candidates.filter((c) => isSubsequence(q, c.toLowerCase()));
}

// ── Tab completer ─────────────────────────────────────────────────────

function filePaths(partial: string, directoriesOnly = false): string[] {
  const split = Math.max(partial.lastIndexOf('/'), partial.lastIndexOf(sep)) + 1;
  const directory = partial.slice(0, split);
  const prefix = partial.slice(split);
  try {
    return readdirSync(directory || '.', { withFileTypes: true })
      .filter((entry) => !directoriesOnly || entry.isDirectory())
      .filter(
        ({ name }) => name.startsWith(prefix) && (!name.startsWith('.') || prefix.startsWith('.')),
      )
      .filter(({ name }) => !/[\p{Cc}"']/u.test(name))
      .map((entry) => {
        const path = directory + entry.name + (entry.isDirectory() ? '/' : '');
        return /\s/.test(path) ? `"${path}"` : path;
      });
  } catch {
    // The directory may not exist or be readable.
    return [];
  }
}

/**
 * readline completer: returns [completions, substringToReplace].
 * Supports: top-level commands → subcommands → flag names → flag values.
 */
export function tabCompleter(line: string): [string[], string] {
  return completeLine(line, true);
}

function completeLine(line: string, includePaths: boolean): [string[], string] {
  const tokens = stripOptionalCliPrefix(line.trimStart().split(/\s+/));
  const partial = tokens.pop() ?? '';
  if (!tokens.length) return [fuzzyFilter(TOP_COMMANDS, partial), partial];
  const [first, ...rest] = tokens;
  if (!TOP_COMMANDS.includes(first)) return [[], ''];
  let key = first;
  while (rest.length && SUBCOMMANDS[key]?.includes(rest[0])) {
    key += ' ' + rest.shift();
  }
  const subs = SUBCOMMANDS[key] ?? [];
  const flags = COMMAND_FLAGS[key] ?? [];
  if (subs.length && rest.length && !flags.length) return [[], ''];
  if (key === 'subscription tokenplan purchase' && !rest.length && !partial.startsWith('-')) {
    return [fuzzyFilter([...TOKEN_PLAN_PURCHASE_TYPES], partial), partial];
  }
  const previous = rest.at(-1) ?? '';
  if (first === 'agent' && flags.includes(previous) && !managedSwitches.has(previous)) {
    if (managedPathFlags.has(previous)) return [includePaths ? filePaths(partial) : [], partial];
    if (previous === '--body' && includePaths && partial.startsWith('@')) {
      return [filePaths(partial.slice(1)).map((path) => '@' + path), partial];
    }
    // An option like --status or --type means something else outside this group.
    const values =
      previous === '--format' ? FLAG_VALUES[previous] : COMMAND_FLAG_VALUES[key]?.[previous];
    return [values ? fuzzyFilter(values, partial) : [], partial];
  }
  const acceptsFiles = flags.includes('--file');
  if (key === 'init' && previous === '--dir') {
    return [includePaths ? filePaths(partial, true) : [], partial];
  }
  if (
    (acceptsFiles && previous === '--file') ||
    (key === 'music generate' && (previous === '--ref-audio' || previous === '--out')) ||
    ((key === 'video generate' || key === 'task get') &&
      (previous === '--out' || previous === '--save-last-frame'))
  ) {
    // Only an explicit Tab should read the directory, never a ghost-text update.
    return [includePaths ? filePaths(partial) : [], partial];
  }
  if (acceptsFiles && previous === '--file-id') return [[], partial];
  const values = getFlagValues(key, previous);
  if (values) return [fuzzyFilter(values, partial), partial];
  if (
    key === 'music generate' &&
    ['--lyrics', '--request', '--title', '--timeout', '--api-key'].includes(previous)
  ) {
    if (
      includePaths &&
      partial.startsWith('@') &&
      (previous === '--lyrics' || previous === '--request')
    ) {
      return [filePaths(partial.slice(1)).map((path) => '@' + path), partial];
    }
    return [[], partial];
  }
  if (first === 'rag' && flags.includes(previous) && !ragSwitches.has(previous)) {
    if (previous === '--request' && includePaths && partial.startsWith('@')) {
      return [filePaths(partial.slice(1)).map((path) => '@' + path), partial];
    }
    return [[], partial];
  }
  if (first === 'memory' && flags.includes(previous) && !memorySwitches.has(previous)) {
    if (
      includePaths &&
      partial.startsWith('@') &&
      ['--messages', '--metadata', '--attributes'].includes(previous)
    ) {
      return [filePaths(partial.slice(1)).map((path) => '@' + path), partial];
    }
    return [[], partial];
  }
  const used = new Set(rest.map((token) => token.split('=', 1)[0]));
  if (key === 'init' && (used.has('--check') || used.has('--upgrade'))) {
    used.add('--check');
    used.add('--upgrade');
  }
  if (first === 'agent') {
    for (const flag of flags) {
      if (managedRepeatable(key, flag.slice(2))) used.delete(flag);
    }
    if (key === 'agent session send') {
      const inputs = ['--message', '--interrupt', '--body'];
      if (inputs.some((flag) => used.has(flag))) {
        for (const flag of inputs) used.add(flag);
      }
    }
  }
  if (first === 'rag' && acceptsFiles) {
    if (used.has('--category-id')) {
      used.delete('--category-id');
      for (const flag of ragFileFlags) used.add(flag);
    } else if (ragFileFlags.some((flag) => used.has(flag))) {
      used.add('--category-id');
      for (const flag of ragFileFlags) used.delete(flag);
    }
  }
  if (key === 'rag chunk add') {
    const fields = ['--content', '--title', '--image-url'];
    if (used.has('--request')) {
      for (const field of fields) used.add(field);
    } else if (fields.some((field) => used.has(field))) {
      used.add('--request');
      used.delete('--image-url');
    }
  }
  if (key === 'rag chunk update') {
    if (used.has('--displayed')) used.add('--no-displayed');
    if (used.has('--no-displayed')) used.add('--displayed');
  }
  if (key === 'rag chunk delete') {
    used.delete('--chunk-id');
  }
  if (key === 'rag monitor') {
    if (used.has('--period')) {
      used.add('--from');
      used.add('--to');
    } else if (used.has('--from') || used.has('--to')) {
      used.add('--period');
    }
  }
  if (key === 'rag retrieve') {
    if (used.has('--rerank') || used.has('--rerank-model')) used.add('--no-rerank');
    if (used.has('--no-rerank')) {
      used.add('--rerank');
      used.add('--rerank-model');
    }
  }
  if (key === 'memory add') {
    // Repeated project IDs require messages. Skill tags require direct content.
    const content = used.has('--content') || memorySkillFlags.some((flag) => used.has(flag));
    if (!content) used.delete('--project-id');
    if (used.has('--messages')) {
      used.add('--content');
      for (const flag of memorySkillFlags) used.add(flag);
    } else {
      if (content) used.add('--messages');
      used.delete('--skill-tag');
    }
  }
  if (key === 'memory search') {
    used.delete('--project-id');
    used.delete('--memory-type');
    for (const group of [
      ['--query', '--messages'],
      ['--rewrite', '--no-rewrite'],
      ['--rerank', '--no-rerank', '--plan'],
    ]) {
      if (group.some((flag) => used.has(flag))) {
        for (const flag of group) used.add(flag);
      }
    }
  }
  if (key === 'video generate' || key === 'music generate') {
    const video = key === 'video generate';
    for (const flag of video ? REPEATABLE_VIDEO_FLAGS : ['--ref-audio']) used.delete(flag);
    for (const [name] of video ? VIDEO_SWITCHES : MUSIC_SWITCHES) {
      if (used.has(`--${name}`)) used.add(`--no-${name}`);
      if (used.has(`--no-${name}`)) used.add(`--${name}`);
    }
  }
  const candidates = [
    ...(rest.length ? [] : subs),
    ...[...flags, HELP_FLAG].filter((flag) => !used.has(flag)),
  ];
  return [fuzzyFilter(candidates, partial), partial];
}

/** Display just the common prefix of the candidates that match literally. */
export function getGhostSuffix(line: string): string {
  if (!line || /\s$/.test(line)) return '';
  const [candidates, partial] = completeLine(line, false);

  if (!partial) return '';

  const prefix = candidates.filter((c) => c.startsWith(partial));

  if (prefix.length === 1) {
    return prefix[0].slice(partial.length);
  }
  if (prefix.length > 1) {
    let lcp = prefix[0];
    for (const h of prefix.slice(1)) {
      let i = 0;
      while (i < lcp.length && i < h.length && lcp[i] === h[i]) i++;
      lcp = lcp.slice(0, i);
    }
    return lcp.slice(partial.length);
  }

  return '';
}

// ── Unknown-command message ───────────────────────────────────────────

/**
 * Build a "Unknown command … Did you mean: X?" message for the REPL.
 * Returns ANSI-colored text (chalk). Strip colors with chalk.level=0
 * or `s.replace(/\u001b\[[0-9;]*m/g, '')` in tests if needed.
 */
export function unknownCommandMsg(input: string): string {
  const tokens = input.trim().split(/\s+/);
  let suggestion: string | null = null;

  if (tokens.length === 1) {
    suggestion = didYouMean(tokens[0], TOP_COMMANDS);
  } else if (tokens.length >= 2) {
    const subs = SUBCOMMANDS[tokens[0]];
    if (subs) suggestion = didYouMean(tokens[1], subs);
  }

  const base = `  Unknown command: ${chalk.bold(input)}.`;
  if (suggestion) return `${base} Did you mean ${chalk.bold(suggestion)}?`;
  return `${base} Run ${chalk.dim('help')} for available commands.`;
}
