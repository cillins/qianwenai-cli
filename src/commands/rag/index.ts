import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { runRag, type RagRequest } from '../../services/rag-service.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { parseShanghaiDateTime } from '../../utils/date.js';
import { handleError } from '../../utils/errors.js';
import { append, invalid, positive, required } from '../agent-options.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import { renderKnowledge } from './render.js';

function indexName(value: string | undefined, flag: string): string {
  const name = required(value, flag);
  if (!/^[\p{L}\p{N}:_.-]{1,20}$/u.test(name)) {
    invalid(flag + ' accepts 1-20 letters, digits, colons, underscores, dots or hyphens.');
  }
  return name;
}

const daySeconds = 86_400;

function boundary(input: string, flag: '--from' | '--to', now: number): number {
  const value = required(input, flag);
  if (/^\d{1,10}$/.test(value)) return Number(value);
  try {
    // Validate the calendar date before Date.parse can normalize February 30.
    const zone = value.match(/(Z|[+-]\d{2}:\d{2})$/);
    const local = zone ? value.slice(0, -zone[0].length) : value;
    const ms = parseShanghaiDateTime(local, flag === '--to');
    if (zone) {
      const instant = Date.parse(value);
      if (local.includes('T') && Number.isFinite(instant)) return Math.floor(instant / 1000);
    } else {
      const seconds = Math.floor(ms / 1000);
      // A date-only end includes the whole day, or the elapsed part of today.
      if (flag === '--to' && value.length === 10 && seconds - now < daySeconds) {
        return Math.min(seconds, now);
      }
      return seconds;
    }
  } catch {
    // Report the offending flag without echoing its value.
  }
  invalid(flag + ' expects Unix seconds, YYYY-MM-DD or an RFC3339 timestamp.');
}

function monitorRange(opts: { period?: string; from?: string; to?: string }) {
  const now = Math.floor(Date.now() / 1000);
  let from: number;
  let to = now;
  if (opts.from !== undefined || opts.to !== undefined) {
    if (opts.period !== undefined) invalid('Choose --period or --from with --to.');
    if (opts.from === undefined || opts.to === undefined)
      invalid('Provide --from and --to together.');
    from = boundary(opts.from, '--from', now);
    to = boundary(opts.to, '--to', now);
  } else {
    const period = /^(\d+)(h|d)$/.exec(opts.period ?? '24h');
    if (!period) invalid('--period expects hours or days, e.g. 24h or 7d.');
    from = now - positive(period[1], '--period') * (period[2] === 'h' ? 3600 : daySeconds);
  }
  if (from < 0 || from >= to || to > now || to - from > 30 * daySeconds) {
    invalid('Use a past time range of up to 30 days with --from earlier than --to.');
  }
  return { from, to };
}

function requestFor(cmd: Command): RagRequest {
  const opts = cmd.opts();
  const parent = cmd.parent?.name();
  const command = parent === 'doc' || parent === 'service' ? parent + '-' + cmd.name() : cmd.name();
  const indexId = () => required(opts.indexId, '--index-id');
  const page = () => ({
    page: positive(opts.page ?? '1', '--page'),
    pageSize: positive(opts.pageSize ?? '10', '--page-size', 100),
  });
  const wait = opts.wait === true;
  switch (command) {
    case 'monitor':
    case 'storage':
      return { command, indexId: indexId(), ...monitorRange(opts), details: opts.details === true };
    case 'list':
      return {
        command,
        ...page(),
        name: opts.indexName === undefined ? undefined : indexName(opts.indexName, '--index-name'),
      };
    case 'service-list':
      return { command, ...page() };
    case 'doc-list':
      return { command, indexId: indexId(), ...page() };
    case 'doc-status':
      return { command, indexId: indexId(), jobId: required(opts.jobId, '--job-id'), wait };
    case 'delete':
    case 'doc-delete': {
      const id = indexId();
      if (!opts.yes)
        invalid('Deletion is irreversible. Verify the target IDs and pass --yes to confirm.');
      if (command === 'doc-delete')
        return { command, indexId: id, docId: required(opts.docId, '--doc-id') };
      return { command, indexId: id };
    }
    case 'create':
    case 'doc-add': {
      const files: string[] = opts.file ?? [];
      const fileIds = (opts.fileId ?? []).map((id: string) => required(id, '--file-id'));
      if (!files.length && !fileIds.length) invalid('Provide at least one --file or --file-id.');
      if (files.some((file) => !file.trim())) invalid('--file cannot be blank.');
      if (command === 'doc-add') return { command, indexId: indexId(), files, fileIds, wait };
      const name = indexName(opts.name, '--name');
      const description =
        opts.description === undefined ? undefined : required(opts.description, '--description');
      if (description && Array.from(description).length > 200)
        invalid('--description accepts up to 200 characters.');
      return { command, name, description, files, fileIds, wait };
    }
    case 'update': {
      const id = indexId();
      const name = opts.name === undefined ? undefined : indexName(opts.name, '--name');
      const description =
        opts.description === undefined ? undefined : required(opts.description, '--description');
      let rerankMinScore: number | undefined;
      if (opts.rerankMinScore !== undefined) {
        const score = required(opts.rerankMinScore, '--rerank-min-score');
        rerankMinScore = Number(score);
        if (!/^(?:\d+\.?\d*|\.\d+)$/.test(score) || rerankMinScore > 1) {
          invalid('--rerank-min-score must be a number from 0 to 1.');
        }
      }
      if (name === undefined && description === undefined && rerankMinScore === undefined) {
        invalid('Provide at least one of --name, --description or --rerank-min-score.');
      }
      return { command, indexId: id, name, description, rerankMinScore };
    }
  }
  const query = required(opts.query, '--query');
  if (command === 'retrieve') {
    if (opts.rerank === false && opts.rerankModel !== undefined) {
      invalid('--rerank-model conflicts with --no-rerank.');
    }
    const model = opts.rerankModel ?? 'qwen3-rerank';
    if (model !== 'qwen3-rerank' && model !== 'qwen3-rerank-hybrid') {
      invalid('--rerank-model must be qwen3-rerank or qwen3-rerank-hybrid.');
    }
    return {
      command,
      indexId: indexId(),
      query,
      denseTopK: positive(opts.denseTopK ?? '100', '--dense-top-k', 100),
      sparseTopK: positive(opts.sparseTopK ?? '100', '--sparse-top-k', 100),
      rerankModel: opts.rerank === false ? undefined : model,
    };
  }
  if (command !== 'search') invalid('Unknown RAG command.');
  return {
    command,
    agentId: required(opts.agentId, '--agent-id'),
    query,
    limit: opts.limit === undefined ? undefined : positive(opts.limit, '--limit'),
  };
}

async function ragAction(this: Command): Promise<void> {
  const format = resolveFormatFromCommand(this, getEffectiveConfig());
  try {
    const request = requestFor(this);
    // An explicitly blank credential must not select another workspace via fallback.
    const key = this.opts().apiKey;
    const result = await runRag(
      request,
      key === undefined ? undefined : required(key, '--api-key'),
    );
    if (format === 'json') outputJSON(result);
    else renderKnowledge(request.command, result);
  } catch (error) {
    handleError(error, format);
  }
}

export function registerRagCommands(program: Command): void {
  const rag = program
    .command('rag')
    .description('Manage and monitor knowledge bases, import documents and retrieve passages');
  rag.action(() => rag.outputHelp());

  const paged = (cmd: Command) =>
    cmd
      .option('--page <n>', 'Page number (default: 1)')
      .option('--page-size <n>', 'Results per page, 1-100 (default: 10)');
  const indexed = (cmd: Command) =>
    cmd.option('--index-id <id>', 'Knowledge base ID from rag list (required)');
  const wait = (cmd: Command) =>
    cmd.option('--wait', 'Wait up to 5 minutes for the indexing job and check each document');
  const importing = (cmd: Command) =>
    wait(
      cmd
        .option('--file <path>', 'Local document to upload to the data center (repeatable)', append)
        .option('--file-id <id>', 'Existing data center file ID (repeatable)', append),
    );
  const deletion = (cmd: Command) =>
    cmd.option('--yes', 'Confirm irreversible deletion (required)');

  const list = paged(
    rag
      .command('list')
      .description('List knowledge bases in the current API key workspace')
      .option('--index-name <text>', 'Filter by part of a knowledge base name (1-20 characters)'),
  );
  const monitor = indexed(
    rag.command('monitor').description('Show retrieval traffic, QPS and current index storage'),
  )
    .option('--period <duration>', 'Rolling hours or days, up to 30d (default: 24h)')
    .option('--from <time>', 'Start in Unix seconds, YYYY-MM-DD (UTC+08:00) or RFC3339')
    .option('--to <time>', 'End in the same format as --from. Use both instead of --period')
    .option('--details', 'Include per-window traffic, successes, throttling and failures');
  const storage = indexed(
    rag.command('storage').description('Show current index storage usage, quota and remaining GB'),
  );
  const create = importing(
    rag
      .command('create')
      .description('Create a billable standard knowledge base and import --file or --file-id')
      .option('--name <name>', 'Knowledge base name, 1-20 characters (required)')
      .option('--description <text>', 'Description, 1-200 characters (default: name)'),
  );
  const update = indexed(
    rag.command('update').description('Change only the specified knowledge base settings'),
  )
    .option('--name <name>', 'New knowledge base name (1-20 characters)')
    .option('--description <text>', 'New description')
    .option('--rerank-min-score <score>', 'Minimum reranking score, 0-1');
  const remove = deletion(
    indexed(
      rag
        .command('delete')
        .description('Permanently remove a knowledge base, its documents and chunks'),
    ),
  );

  const doc = rag.command('doc').description('Manage indexed documents and import jobs');
  doc.action(() => doc.outputHelp());
  const docs = paged(
    indexed(doc.command('list').description('List documents, their IDs and import status')),
  );
  const add = importing(
    indexed(
      doc
        .command('add')
        .description('Append documents from --file or --file-id to an existing knowledge base'),
    ),
  );
  const removeDoc = deletion(
    indexed(
      doc
        .command('delete')
        .description('Remove one document and its chunks from this knowledge base'),
    ).option('--doc-id <id>', 'Document ID from rag doc list (required)'),
  );
  const status = wait(
    indexed(doc.command('status').description('Inspect a document import job')).option(
      '--job-id <id>',
      'Job ID from rag create or rag doc add (required)',
    ),
  );
  const service = rag.command('service').description('Discover published retrieval services');
  service.action(() => service.outputHelp());
  const services = paged(
    service
      .command('list')
      .description('List published retrieval services and their agent IDs for rag search'),
  );

  const retrieve = rag
    .command('retrieve')
    .description(
      'Retrieve passages from one knowledge base. Hybrid reranking or custom candidate counts use dashscope.aliyuncs.com.',
    )
    .option('--index-id <id>', 'Knowledge base ID from rag list (required)')
    .option('--query <text>', 'Search text (required)')
    .option('--dense-top-k <n>', 'Semantic candidates, 1-100 (default: 100)')
    .option('--sparse-top-k <n>', 'Keyword candidates, 1-100 (default: 100)')
    .option('--rerank', 'Rerank results (default on, may incur a separate model charge)')
    .option('--no-rerank', 'Disable reranking')
    .option('--rerank-model <name>', 'qwen3-rerank (default) or qwen3-rerank-hybrid');
  const search = rag
    .command('search')
    .description('Search across the knowledge bases configured for a published retrieval service')
    .option('--agent-id <id>', 'Published retrieval service ID (required)')
    .option('--query <text>', 'Search text (required)')
    .option(
      '--limit <n>',
      'Show the first N passages in service order (positive integer, default: all returned)',
    );
  for (const cmd of [
    list,
    monitor,
    storage,
    create,
    update,
    remove,
    docs,
    add,
    removeDoc,
    status,
    services,
    retrieve,
    search,
  ]) {
    cmd
      .option('--api-key <key>', 'Platform API key for this invocation')
      .option('--format <fmt>', 'Output format: auto, table, json, text')
      .action(ragAction);
  }
  addExamples(list, [formatCmd('rag list --index-name "Products" --format json')]);
  addExamples(monitor, [
    formatCmd('rag monitor --index-id INDEX_ID --period 7d'),
    formatCmd('rag monitor --index-id INDEX_ID --details --format json'),
  ]);
  addExamples(storage, [formatCmd('rag storage --index-id INDEX_ID')]);
  addExamples(create, [formatCmd('rag create --name Products --file ./guide.pdf --wait')]);
  addExamples(update, [formatCmd('rag update --index-id INDEX_ID --rerank-min-score 0.3')]);
  addExamples(remove, [formatCmd('rag delete --index-id INDEX_ID --yes')]);
  addExamples(docs, [formatCmd('rag doc list --index-id INDEX_ID --format json')]);
  addExamples(add, [formatCmd('rag doc add --index-id INDEX_ID --file ./faq.md --wait')]);
  addExamples(removeDoc, [formatCmd('rag doc delete --index-id INDEX_ID --doc-id DOC_ID --yes')]);
  addExamples(status, [formatCmd('rag doc status --index-id INDEX_ID --job-id JOB_ID --wait')]);
  addExamples(services, [formatCmd('rag service list --format json')]);
  addExamples(retrieve, [formatCmd('rag retrieve --index-id INDEX_ID --query "Refund policy"')]);
  addExamples(search, [
    formatCmd('rag search --agent-id SEARCH_ID --query "Refund policy"'),
    formatCmd('rag search --agent-id SEARCH_ID --query "Refund policy" --limit 5 --format json'),
  ]);
}
