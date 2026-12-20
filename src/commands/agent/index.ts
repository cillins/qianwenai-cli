import { stripVTControlCharacters } from 'node:util';
import { Option, type Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import {
  managedOperations,
  managedRepeatable,
  managedSwitches,
  type ManagedOperation,
} from '../../managed-agent.js';
import { outputJSON, resolveFormatFromCommand, formatTextTable } from '../../output/format.js';
import { isObject, type JsonObject } from '../../services/agent-infra.js';
import { runManagedAgent } from '../../services/managed-agent-service.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { handleError } from '../../utils/errors.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import { append, required } from '../agent-options.js';
import { printHistory, streamOutput } from './events.js';
import { managedRequest, type Values } from './request.js';

const groups: Record<string, string> = {
  agent: 'Manage hosted agents, sessions, files, deployments and usage',
  env: 'Manage sandbox environments',
  session: 'Run tasks and inspect results',
  resource: 'Manage files mounted in a session',
  file: 'Transfer workspace and session files',
  deployment: 'Manage scheduled and manual runs',
  skill: 'Manage hosted skills and versions',
  vault: 'Manage credential vaults',
  credential: 'Manage credentials inside a vault',
  usage: 'Report managed runtime usage',
};
const labels: Record<string, string> = {
  'api-key': 'Platform API key for this invocation',
  'include-archived': 'Include archived resources',
  'env-id': 'Environment ID',
  'run-id': 'Deployment run ID',
  file: 'Local file path',
  output: 'New local file path (required)',
  'mount-path': 'Sandbox path under /uploads/',
  version: 'Version identifier',
  body: 'JSON object, @file or - for stdin. Do not duplicate fields supplied by flags',
  yes: 'Confirm the operation',
  limit: 'Page size (1–100)',
  page: 'Opaque next page token',
  model: 'Model ID',
  system: 'System prompt',
  message: 'Task text, submitted once',
  interrupt: 'Stop the current turn',
  type: 'Event type',
  delta: 'Incremental message text, or reasoning with --raw',
  usage: 'Include per-turn token usage when reported by the service',
  verbose: 'Include model, tool and status summaries without full tool results',
  raw: 'Show original JSON events with field masking. Overrides --usage and --verbose',
  order: 'asc or desc',
  from: 'Inclusive start (RFC 3339)',
  to: 'Inclusive end for list filters, end time for usage (RFC 3339)',
  after: 'Exclusive start (RFC 3339)',
  before: 'Exclusive end (RFC 3339)',
  source: 'official or customer',
  granularity: 'hour, day or month',
  keyword: 'Deployment name or ID filter',
};
const examples: Record<string, string> = {
  'agent create': '--name Analyst --model qwen3.8-max --system "Analyze reports"',
  'agent update': '--agent-id AGENT_ID --version 1 --body @definition.json --yes',
  'agent env create': '--name reports --body @environment.json',
  'agent session create': '--agent-id AGENT_ID --env-id ENV_ID',
  'agent session send': '--session-id SESSION_ID --message "Summarize the report"',
  'agent session events': '--session-id SESSION_ID --order desc --usage',
  'agent session stream': '--session-id SESSION_ID --delta message --verbose',
  'agent session resource create':
    '--session-id SESSION_ID --file-id FILE_ID --mount-path /uploads/report.csv',
  'agent deployment create':
    '--name report --agent-id AGENT_ID --env-id ENV_ID --message "Write a report"',
  'agent usage summary': '--session-id SESSION_ID',
};

function flagHelp(op: ManagedOperation, flag: string) {
  let help = labels[flag] ?? flag.replace('-id', ' ID');
  if (flag === 'status')
    help = op.name === 'agent session list' ? 'idle, running or terminated' : 'active or paused';
  if (flag === 'yes' && ['agent deployment create', 'agent deployment update'].includes(op.name))
    help = 'Confirm a recurring schedule';
  if (flag === 'body' && op.name.startsWith('agent credential '))
    help = 'Credential JSON via @file or - for stdin';
  if (op.ids.includes(flag)) help += ' (required)';
  if (managedRepeatable(op.name, flag)) help += ' (repeatable)';
  return help;
}

function render(data: JsonObject) {
  const rows = data.data;
  if (!Array.isArray(rows) || !rows.every(isObject)) {
    outputJSON(data);
    return;
  }
  const fields = [
    'id',
    'name',
    'display_name',
    'filename',
    'downloadable',
    'mount_path',
    'title',
    'version',
    'type',
    'status',
    'archived_at',
    'created_at',
  ].filter((k) => rows.some((row) => row[k] != null));
  if (!fields.length || rows.some((r) => r.content != null || r.error != null)) {
    outputJSON(data);
    return;
  }
  const cell = (v: unknown) => stripVTControlCharacters(String(v ?? '')).replace(/[\r\n\t]+/g, ' ');
  console.log(
    formatTextTable(
      fields.map((f) => f.toUpperCase()),
      rows.map((row) => fields.map((f) => cell(row[f]))),
    ),
  );
  if (data.next_page) console.log('Next page  ' + cell(data.next_page));
}

function register(cmd: Command, op: ManagedOperation) {
  const keys = new Map<string, string>();
  for (const key of op.flags) {
    if (key === 'format') {
      cmd.option('--format <fmt>', 'Output format: auto, table, json, text');
      continue;
    }
    if (key === 'api-key') {
      cmd.option('--api-key <key>', labels[key]);
      continue;
    }
    const flag = '--' + key;
    const toggle = managedSwitches.has(flag);
    const option = new Option(flag + (toggle ? '' : ' <value>'), flagHelp(op, key));
    if (!toggle) option.argParser(append);
    cmd.addOption(option);
    keys.set(key, option.attributeName());
  }
  if (examples[op.name])
    addExamples(cmd, [formatCmd(op.name + ' ' + examples[op.name] + ' --format json')]);
  cmd.action(async () => {
    const format = resolveFormatFromCommand(cmd, getEffectiveConfig());
    try {
      const opts = cmd.opts();
      const args: Values = {};
      for (const [key, attr] of keys)
        if (opts[attr] !== undefined) args[key] = opts[attr] === true ? ['true'] : opts[attr];
      const req = managedRequest(op, args);
      const key = opts.apiKey === undefined ? undefined : required(opts.apiKey, '--api-key');
      const stream = streamOutput(opts, format);
      const result = await runManagedAgent(req, key, stream.emit).finally(stream.finish);
      if (result) {
        if (op.name === 'agent session events') printHistory(result, opts, format);
        else if (format === 'json') outputJSON(result);
        else render(result);
      }
    } catch (error) {
      handleError(error, format);
    }
  });
}

export function registerManagedAgentCommands(program: Command) {
  for (const op of managedOperations) {
    const tokens = op.name.split(' ');
    const leaf = tokens.pop()!;
    let parent = program;
    for (const token of tokens) {
      let group = parent.commands.find((c) => c.name() === token);
      if (!group) {
        const cmd = parent.command(token).description(groups[token]);
        cmd.action(() => cmd.outputHelp());
        group = cmd;
      }
      parent = group;
    }
    register(parent.command(leaf).description(op.summary), op);
  }
}
