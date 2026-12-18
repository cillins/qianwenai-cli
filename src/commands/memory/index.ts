import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { runMemory } from '../../services/memory-service.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { handleError } from '../../utils/errors.js';
import { formatCmd, isReplMode } from '../../utils/runtime-mode.js';
import { append, required } from '../agent-options.js';
import { memoryRequest } from './request.js';
import { renderMemory } from './render.js';

async function memoryAction(this: Command): Promise<void> {
  const format = resolveFormatFromCommand(this, getEffectiveConfig());
  try {
    const request = memoryRequest(this);
    const key = this.opts().apiKey;
    const data = await runMemory(
      request,
      key === undefined ? undefined : required(key, '--api-key'),
    );
    if (format === 'json') outputJSON(data);
    else renderMemory(request, data);
  } catch (error) {
    handleError(error, format);
  }
}

function group(parent: Command, name: string, description: string) {
  const cmd = parent.command(name).description(description);
  cmd.action(() => cmd.outputHelp());
  return cmd;
}

function register(cmd: Command, ...examples: string[]) {
  cmd
    .option('--api-key <key>', 'Platform API key for this invocation')
    .option('--format <fmt>', 'Output format: auto, table, json, text')
    .action(memoryAction);
  addExamples(
    cmd,
    examples.map((example) => formatCmd('memory ' + example)),
  );
}

export function registerMemoryCommands(program: Command): void {
  const memory = group(
    program,
    'memory',
    'Manage long-term memories, user profiles and profile schemas',
  );
  const user = (cmd: Command) =>
    cmd.option('--user-id <id>', 'Memory owner ID, up to 64 characters (required)');
  const scopedUser = (cmd: Command) =>
    user(cmd).option('--library-id <id>', 'Memory library ID (default: account default)', append);
  const paged = (cmd: Command) =>
    cmd
      .option('--page <n>', 'Page number, starting at 1')
      .option('--page-size <n>', 'Number of items per page');
  const schemaId = (cmd: Command) => cmd.option('--schema-id <id>', 'Profile schema ID (required)');
  const nodeId = (cmd: Command) =>
    cmd.option('--node-id <id>', 'Memory node ID from list or search (required)');
  const plan = (cmd: Command) => cmd.option('--plan <version>', 'Strategy version: Pro or Lite');
  const content = 'Memory text, up to 512 characters';
  const json = isReplMode() ? 'inline JSON or @file' : 'inline JSON, @file or - for stdin';

  register(
    scopedUser(
      memory.command('add').description('Store a fact or extract memories from selected messages'),
    )
      .option('--content <text>', content + ' (use instead of --messages)')
      .option('--messages <json>', '1–50 messages as ' + json + ' (use instead of --content)')
      .option('--timestamp <seconds>', 'Original message time in Unix seconds (default: now)')
      .option('--project-id <id>', 'Memory rule ID (repeatable with --async --messages)', append)
      .option('--schema-id <id>', 'Also extract a user profile with this schema')
      .option('--metadata <json>', 'Metadata object as ' + json)
      .option('--async', 'Submit once and return an event ID')
      .option('--wait', 'With --async, wait up to 5 minutes for all tasks')
      .option('--skill-name <name>', 'Skill name for asynchronous skill content')
      .option('--skill-description <text>', 'Description of the skill content')
      .option('--skill-tag <tag>', 'Tag for skill content (repeatable)', append),
    'add --user-id USER_ID --content "Prefers short replies"',
    'add --user-id USER_ID --messages @messages.json --async --wait --format json',
  );
  register(
    memory
      .command('event')
      .description('Check asynchronous memory extraction')
      .option('--event-id <id>', 'Event ID from memory add --async (required)')
      .option('--wait', 'Wait up to 5 minutes for all tasks'),
    'event --event-id EVENT_ID --wait',
  );
  register(
    paged(scopedUser(memory.command('list').description('List one user’s stored memories'))).option(
      '--project-id <id>',
      'Filter by one memory rule ID',
      append,
    ),
    'list --user-id USER_ID --page 1 --page-size 10',
    'list --user-id USER_ID --library-id LIBRARY_ID --project-id PROJECT_ID',
  );
  register(
    plan(
      scopedUser(memory.command('search').description('Find relevant memories for one user'))
        .option('--query <text>', 'Semantic query (use instead of --messages)')
        .option('--messages <json>', 'Conversation as ' + json + ' (use instead of --query)')
        .option('--project-id <id>', 'Filter by memory rule ID (repeatable)', append)
        .option(
          '--memory-type <type>',
          'observation or skill (repeatable, default: observation)',
          append,
        )
        .option('--limit <n>', 'Maximum results returned by the service, 1–100')
        .option('--min-score <n>', 'Minimum similarity, 0–1 (filtered locally for Lite)')
        .option('--rewrite', 'Rewrite the query before retrieval')
        .option('--no-rewrite', 'Disable query rewriting')
        .option('--rerank', 'Rerank results (omit --plan)')
        .option('--no-rerank', 'Disable reranking (omit --plan)'),
    ),
    'search --user-id USER_ID --query "Reply style" --limit 5 --format json',
    'search --user-id USER_ID --library-id LIBRARY_ID --messages @messages.json --memory-type skill',
  );
  register(
    nodeId(
      user(memory.command('update').description('Replace the contents of a memory node')),
    ).option('--content <text>', content + ' (required)'),
    'update --user-id USER_ID --node-id NODE_ID --content "Prefers concise summaries"',
  );
  register(
    nodeId(memory.command('delete').description('Permanently remove one memory node')).option(
      '--yes',
      'Confirm irreversible deletion (required)',
    ),
    'delete --node-id NODE_ID --yes',
  );

  const profile = group(memory, 'profile', 'Read user profiles extracted from conversations');
  register(
    schemaId(
      scopedUser(profile.command('get').description('Get the attributes of a user profile')),
    ).option('--detail', 'Request individual attribute values with item IDs and status'),
    'profile get --schema-id SCHEMA_ID --user-id USER_ID',
    'profile get --schema-id SCHEMA_ID --user-id USER_ID --library-id LIBRARY_ID --detail --format json',
  );

  const schema = group(memory, 'schema', 'Manage templates for user profiles');
  register(
    plan(
      schema
        .command('create')
        .description('Create a profile schema')
        .option('--name <name>', 'Schema name (required)')
        .option('--description <text>', 'When to use this schema')
        .option(
          '--attributes <json>',
          'Array of name and description pairs as ' + json + ' (required)',
        ),
    ),
    'schema create --name Preferences --attributes @attributes.json',
  );
  register(
    paged(schema.command('list').description('List profile schemas')),
    'schema list --format json',
  );
  register(
    schemaId(schema.command('get').description('Inspect one profile schema')),
    'schema get --schema-id SCHEMA_ID',
  );
  register(
    plan(
      schemaId(schema.command('update').description('Update schema settings for future writes'))
        .option('--name <name>', 'New schema name')
        .option('--description <text>', 'New schema description'),
    ),
    'schema update --schema-id SCHEMA_ID --plan Lite',
  );
  register(
    schemaId(
      schema
        .command('delete')
        .description('Permanently delete a schema and all its extracted profiles'),
    ).option('--yes', 'Confirm irreversible deletion of the schema and profiles (required)'),
    'schema delete --schema-id SCHEMA_ID --yes',
  );
}
