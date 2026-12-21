import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { isRagObject } from '../../services/rag-api.js';
import {
  CHUNK_MODES,
  DEFAULT_SCENE_BY_TYPE,
  KNOWLEDGE_SCENES,
  KNOWLEDGE_TYPES,
  SINK_TYPES,
  ALL_KNOWLEDGE_SCENES,
  type ChunkMode,
  type KnowledgeScene,
  type KnowledgeType,
  type SinkType,
} from '../../services/rag-management.js';
import { runRag, type RagRequest } from '../../services/rag-service.js';
import { RequestPayloadParser } from '../../services/request-payload-parser.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { parseShanghaiDateTime } from '../../utils/date.js';
import { handleError } from '../../utils/errors.js';
import { formatCmd, isReplMode } from '../../utils/runtime-mode.js';
import { append, invalid, positive, required } from '../agent-options.js';
import { renderKnowledge } from './render.js';

function indexName(value: string | undefined, flag: string): string {
  const name = required(value, flag);
  if (!/^[\p{L}\p{N}:_.-]{1,20}$/u.test(name)) {
    invalid(flag + ' accepts 1-20 letters, digits, colons, underscores, dots or hyphens.');
  }
  return name;
}

function integerInRange(value: string, flag: string, min: number, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) {
    invalid(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return n;
}

function textLength(value: string, flag: string, min: number, max: number): string {
  const len = Array.from(value).length;
  if (len < min || len > max) {
    invalid(`${flag} must be ${min}-${max} characters.`);
  }
  return value;
}

function uniqueIds(values: string[] | undefined, flag: string): string[] {
  return [...new Set((values ?? []).map((id) => required(id, flag)))];
}

function resolveKnowledgeOptions(opts: {
  type?: string;
  scene?: string;
  sinkType?: string;
  embeddingModel?: string;
  multimodalEmbeddingModel?: string;
  chunkSize?: string;
}) {
  let knowledgeType: KnowledgeType | undefined;
  if (opts.type !== undefined) {
    const raw = required(opts.type, '--type');
    if (!(KNOWLEDGE_TYPES as readonly string[]).includes(raw)) {
      invalid('--type must be one of: ' + KNOWLEDGE_TYPES.join(', ') + '.');
    }
    knowledgeType = raw as KnowledgeType;
  }
  let knowledgeScene: KnowledgeScene | undefined;
  if (opts.scene !== undefined) {
    const raw = required(opts.scene, '--scene');
    if (!ALL_KNOWLEDGE_SCENES.includes(raw as KnowledgeScene)) {
      invalid('--scene must be one of: ' + ALL_KNOWLEDGE_SCENES.join(', ') + '.');
    }
    knowledgeScene = raw as KnowledgeScene;
  }
  if (knowledgeType === undefined && knowledgeScene !== undefined) {
    knowledgeType = KNOWLEDGE_TYPES.find((type) =>
      (KNOWLEDGE_SCENES[type] as readonly string[]).includes(knowledgeScene!),
    );
  }
  knowledgeType ??= 'document';
  knowledgeScene ??= DEFAULT_SCENE_BY_TYPE[knowledgeType];
  if (!(KNOWLEDGE_SCENES[knowledgeType] as readonly string[]).includes(knowledgeScene)) {
    invalid(`--scene ${knowledgeScene} is not valid for --type ${knowledgeType}.`);
  }
  let sinkType: SinkType = knowledgeScene === 'lite_document_qa' ? 'BUILT_IN' : 'DEFAULT';
  if (opts.sinkType !== undefined) {
    const raw = required(opts.sinkType, '--sink-type');
    if (!(SINK_TYPES as readonly string[]).includes(raw)) {
      invalid('--sink-type must be DEFAULT or BUILT_IN.');
    }
    sinkType = raw as SinkType;
  }
  if (knowledgeScene === 'lite_document_qa' && sinkType !== 'BUILT_IN') {
    invalid('lite_document_qa requires --sink-type BUILT_IN.');
  }
  const embeddingModel =
    opts.embeddingModel === undefined
      ? undefined
      : required(opts.embeddingModel, '--embedding-model');
  const multimodalEmbeddingModel =
    opts.multimodalEmbeddingModel === undefined
      ? undefined
      : required(opts.multimodalEmbeddingModel, '--multimodal-embedding-model');
  if (
    (knowledgeScene === 'image_qa' || knowledgeScene === 'visual_perception_qa') &&
    !multimodalEmbeddingModel
  ) {
    invalid(`--multimodal-embedding-model is required for ${knowledgeScene}.`);
  }
  const chunkSize =
    opts.chunkSize === undefined ? undefined : positive(opts.chunkSize, '--chunk-size', 6000);
  return {
    knowledgeType,
    knowledgeScene,
    sinkType,
    embeddingModel,
    multimodalEmbeddingModel,
    chunkSize,
  };
}

function resolveChunkingOptions(opts: {
  chunkMode?: string;
  chunkSize?: string;
  overlapSize?: string;
  separator?: string;
  enableHeaders?: boolean;
}) {
  let chunkMode: ChunkMode | undefined;
  if (opts.chunkMode !== undefined) {
    const raw = required(opts.chunkMode, '--chunk-mode');
    if (!(CHUNK_MODES as readonly string[]).includes(raw)) {
      invalid('--chunk-mode must be one of: ' + CHUNK_MODES.join(', ') + '.');
    }
    chunkMode = raw as ChunkMode;
  }
  const chunkSize =
    opts.chunkSize === undefined ? undefined : positive(opts.chunkSize, '--chunk-size', 6000);
  const overlapSize =
    opts.overlapSize === undefined
      ? undefined
      : integerInRange(opts.overlapSize, '--overlap-size', 0, 1024);
  let separator: string | undefined;
  if (opts.separator !== undefined) {
    if (!opts.separator.length) invalid('--separator cannot be empty.');
    separator = opts.separator;
  }
  if (chunkMode === 'length' && chunkSize === undefined) {
    invalid('--chunk-size is required when --chunk-mode is length.');
  }
  if (overlapSize !== undefined && chunkMode !== 'length') {
    invalid('--overlap-size is only supported when --chunk-mode is length.');
  }
  if (chunkMode === 'regex' && separator === undefined) {
    invalid('--separator is required when --chunk-mode is regex.');
  }
  if (separator !== undefined && chunkMode !== 'regex') {
    invalid('--separator is only supported when --chunk-mode is regex.');
  }
  if (
    chunkSize !== undefined &&
    chunkMode !== undefined &&
    chunkMode !== 'length' &&
    !/^h[1-5]$/.test(chunkMode)
  ) {
    invalid('--chunk-size only applies to length or h1-h5 chunk modes.');
  }
  return {
    chunkMode,
    chunkSize,
    overlapSize,
    separator,
    enableHeaders: opts.enableHeaders === true ? true : undefined,
  };
}

function parseChunkAddRequest(
  opts: {
    dataId?: string;
    content?: string;
    title?: string;
    imageUrl?: string[];
    request?: string;
  },
  indexId: string,
): { command: 'chunk-add'; indexId: string; dataId?: string; field: Record<string, unknown> } {
  const flagDataId = opts.dataId === undefined ? undefined : required(opts.dataId, '--data-id');
  if (opts.request !== undefined) {
    if (opts.content !== undefined || opts.title !== undefined || opts.imageUrl?.length) {
      invalid('--request cannot be combined with --content, --title or --image-url.');
    }
    if (opts.request === '-' && isReplMode()) {
      invalid('--request requires inline JSON or @file in the interactive shell.');
    }
    const parser = new RequestPayloadParser({
      readFile: (path) => readFileSync(path, 'utf8'),
      readStdin: () => readFileSync(0, 'utf8'),
    });
    const { body } = parser.parse(opts.request);
    for (const key of Object.keys(body)) {
      if (key !== 'pipelineId' && key !== 'dataId' && key !== 'field') {
        invalid(`Unexpected field "${key}" in --request. Expected pipelineId, dataId or field.`);
      }
    }
    if (body.pipelineId !== undefined && body.pipelineId !== indexId) {
      invalid('--request pipelineId conflicts with --index-id.');
    }
    let bodyDataId: string | undefined;
    if (body.dataId !== undefined) {
      if (typeof body.dataId !== 'string' || !body.dataId.trim()) {
        invalid('--request dataId must be a non-empty string.');
      }
      bodyDataId = body.dataId.trim();
    }
    if (flagDataId !== undefined && bodyDataId !== undefined && flagDataId !== bodyDataId) {
      invalid('--request dataId conflicts with --data-id.');
    }
    if (!isRagObject(body.field) || !Object.keys(body.field).length) {
      invalid('--request field must be a non-empty JSON object.');
    }
    return {
      command: 'chunk-add',
      indexId,
      dataId: flagDataId ?? bodyDataId,
      field: body.field,
    };
  }
  if (opts.content === undefined || !opts.content.trim()) {
    invalid('--content is required and cannot be blank unless --request is provided.');
  }
  const content = textLength(opts.content, '--content', 1, 6000);
  const title =
    opts.title === undefined
      ? undefined
      : textLength(required(opts.title, '--title'), '--title', 1, 50);
  const imageUrls = (opts.imageUrl ?? []).map((url) => required(url, '--image-url'));
  if (imageUrls.length > 10) invalid('--image-url accepts at most 10 URLs.');
  return {
    command: 'chunk-add',
    indexId,
    dataId: flagDataId,
    field: {
      content,
      ...(title !== undefined ? { title } : {}),
      ...(imageUrls.length ? { image_urls: imageUrls } : {}),
    },
  };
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

function validateChunkFlags(cmd: Command): void {
  // Commander can consume the next switch as the value of a required option.
  // Reject this before sending a write. Literal flags can use --content=--flag.
  let root = cmd;
  while (root.parent) root = root.parent;
  const args = (root as Command & { rawArgs: string[] }).rawArgs;
  const values = new Set(cmd.options.filter((o) => o.required).map((o) => o.long));
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break;
    if (values.has(args[i]) && /^--[a-z][\w-]*(?:=|$)/i.test(args[i + 1] ?? '')) {
      invalid(args[i] + ' requires a value before the next option.');
    }
  }
  if (cmd.name() === 'update' && args.includes('--displayed') && args.includes('--no-displayed')) {
    invalid('--displayed and --no-displayed cannot be combined.');
  }
}

function requestFor(cmd: Command): RagRequest {
  const opts = cmd.opts();
  const parent = cmd.parent?.name();
  if (parent === 'chunk') validateChunkFlags(cmd);
  const command =
    parent === 'doc' || parent === 'service' || parent === 'chunk'
      ? parent + '-' + cmd.name()
      : cmd.name();
  const indexId = () => required(opts.indexId, '--index-id');
  const page = (defaultSize = '10', maxSize = 100) => ({
    page: positive(opts.page ?? '1', '--page'),
    pageSize: positive(opts.pageSize ?? defaultSize, '--page-size', maxSize),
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
    case 'doc-details':
      return { command, indexId: indexId(), ...page('10', 10) };
    case 'doc-status':
      return { command, indexId: indexId(), jobId: required(opts.jobId, '--job-id'), wait };
    case 'chunk-list':
      return {
        command,
        indexId: indexId(),
        ...page('20', 100),
        docId: opts.docId === undefined ? undefined : required(opts.docId, '--doc-id'),
      };
    case 'chunk-add':
      return parseChunkAddRequest(opts, indexId());
    case 'chunk-update': {
      const id = indexId();
      const chunkId = required(opts.chunkId, '--chunk-id');
      const dataId = required(opts.dataId, '--data-id');
      if (opts.content === undefined || !opts.content.trim()) {
        invalid('--content is required and cannot be blank.');
      }
      const content = textLength(opts.content, '--content', 10, 6000);
      const title =
        opts.title === undefined ? undefined : textLength(String(opts.title), '--title', 0, 50);
      if (typeof opts.displayed !== 'boolean') {
        invalid(
          'Specify --displayed or --no-displayed. Check rag chunk list for the current setting.',
        );
      }
      return {
        command,
        indexId: id,
        chunkId,
        dataId,
        content,
        title,
        displayed: opts.displayed,
      };
    }
    case 'chunk-delete': {
      const id = indexId();
      const chunkIds = uniqueIds(opts.chunkId, '--chunk-id');
      if (!chunkIds.length) invalid('Provide at least one --chunk-id.');
      if (chunkIds.length > 10) invalid('--chunk-id accepts at most 10 IDs per request.');
      if (!opts.yes)
        invalid('Deletion is irreversible. Verify the target IDs and pass --yes to confirm.');
      return { command, indexId: id, chunkIds };
    }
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
      const categoryIds = uniqueIds(opts.categoryId, '--category-id');
      const hasFiles = files.length > 0 || fileIds.length > 0;
      const hasCategories = categoryIds.length > 0;
      if (hasFiles && hasCategories) {
        invalid('Provide either --file/--file-id or --category-id, not both.');
      }
      if (!hasFiles && !hasCategories) {
        invalid('Provide at least one --file, --file-id or --category-id.');
      }
      if (files.some((file) => !file.trim())) invalid('--file cannot be blank.');
      if (command === 'doc-add') {
        return {
          command,
          indexId: indexId(),
          files,
          fileIds,
          categoryIds,
          wait,
          ...resolveChunkingOptions(opts),
        };
      }
      const name = indexName(opts.name, '--name');
      const description =
        opts.description === undefined ? undefined : required(opts.description, '--description');
      if (description && Array.from(description).length > 200)
        invalid('--description accepts up to 200 characters.');
      return {
        command,
        name,
        description,
        files,
        fileIds,
        categoryIds,
        wait,
        ...resolveKnowledgeOptions(opts),
      };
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
        .option('--file-id <id>', 'Existing data center file ID (repeatable)', append)
        .option(
          '--category-id <id>',
          'Data center category ID to import instead of files (repeatable)',
          append,
        ),
    );
  const deletion = (cmd: Command) =>
    cmd.option('--yes', 'Confirm irreversible deletion (required)');
  const json = isReplMode() ? 'inline JSON or @file' : 'inline JSON, @file or - for stdin';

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
      .description(
        'Create a billable knowledge base and import files or a category. Does not auto-delete sources.',
      )
      .option('--name <name>', 'Knowledge base name, 1-20 characters (required)')
      .option('--description <text>', 'Description, 1-200 characters (default: name)')
      .option('--type <type>', 'Knowledge type: document (default), table, image or multimedia')
      .option(
        '--scene <scene>',
        'Scene: basic_document_qa, visual_perception_qa, lite_document_qa, basic_table_qa, image_qa or basic_multimedia_qa',
      )
      .option(
        '--sink-type <sink>',
        'Vector storage: DEFAULT or BUILT_IN (lite_document_qa requires BUILT_IN)',
      )
      .option(
        '--embedding-model <model>',
        'Text embedding model (default: text-embedding-v4 for document)',
      )
      .option(
        '--multimodal-embedding-model <model>',
        'Multimodal embedding model, required for image_qa and visual_perception_qa (e.g. qwen3-vl-embedding)',
      )
      .option(
        '--chunk-size <n>',
        'Default chunk size, 1-6000 (API docs note characters; console docs note tokens)',
      ),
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
        .description(
          'Permanently remove a knowledge base, its documents and chunks. Does not delete data center files or retrieval services.',
        ),
    ),
  );

  const doc = rag.command('doc').description('Manage indexed documents and import jobs');
  doc.action(() => doc.outputHelp());
  const docs = paged(
    indexed(doc.command('list').description('List documents, their IDs and import status')),
  );
  const docDetails = indexed(
    doc
      .command('details')
      .description('List document chunking settings, metadata and parsing status'),
  )
    .option('--page <n>', 'Page number (default: 1)')
    .option('--page-size <n>', 'Results per page, 1-10 (default: 10)');
  const add = importing(
    indexed(
      doc
        .command('add')
        .description(
          'Append documents or a category to an existing knowledge base with explicit sourceType',
        )
        .option('--chunk-mode <mode>', 'Chunk mode: h1, h2, h3, h4, h5, length, page or regex')
        .option(
          '--chunk-size <n>',
          'Chunk size, 1-6000; required for length, optional for h1-h5 (API docs note characters; console docs note tokens)',
        )
        .option('--overlap-size <n>', 'Overlap size, 0-1024 (only applies to length mode)')
        .option('--separator <pattern>', 'Regex separator (required for regex mode)')
        .option('--enable-headers', 'Enable header extraction for this import (default: false)'),
    ),
  );
  const removeDoc = deletion(
    indexed(
      doc
        .command('delete')
        .description(
          'Remove one document and its chunks from this knowledge base (keeps data center source file)',
        ),
    ).option('--doc-id <id>', 'Document ID from rag doc list (required)'),
  );
  const status = wait(
    indexed(doc.command('status').description('Inspect a document import job')).option(
      '--job-id <id>',
      'Job ID from rag create or rag doc add (required)',
    ),
  );
  const chunk = rag.command('chunk').description('Inspect, add, update and delete index chunks');
  chunk.action(() => chunk.outputHelp());
  const chunkList = indexed(
    chunk.command('list').description('List chunks in a knowledge base for inspection'),
  )
    .option('--doc-id <id>', 'Filter chunks to one document ID')
    .option('--page <n>', 'Page number (default: 1)')
    .option('--page-size <n>', 'Results per page, 1-100 (default: 20)');
  const chunkAdd = indexed(
    chunk
      .command('add')
      .description(
        'Add a chunk directly (document, table or image only; multimedia unsupported; table/image require Excel connector; <=10 QPS)',
      ),
  )
    .option('--data-id <id>', 'Parent document/file ID (dataId)')
    .option('--content <text>', 'Chunk body text for document bases, 1-6000 characters')
    .option('--title <text>', 'Optional chunk title for document bases, 1-50 characters')
    .option('--image-url <url>', 'Image URL for document bases (repeatable, max 10)', append)
    .option(
      '--request <json>',
      'Native chunk/create payload ({ dataId?, field }) as ' + json + ' (for table/image columns)',
    );
  const chunkUpdate = indexed(
    chunk.command('update').description('Update one chunk content, title or retrieval visibility'),
  )
    .option('--chunk-id <id>', 'Chunk ID from metadata._id (required)')
    .option('--data-id <id>', 'Document/file ID from metadata.doc_id (required)')
    .option('--content <text>', 'Updated chunk text, 10-6000 characters (required)')
    .option(
      '--title <text>',
      'Updated title, 0-50 characters (verify empty titles with rag chunk list)',
    )
    .option('--displayed', 'Include this chunk in retrieval (choose this or --no-displayed)')
    .option('--no-displayed', 'Exclude this chunk from retrieval (choose this or --displayed)');
  const chunkDelete = deletion(
    indexed(
      chunk
        .command('delete')
        .description('Permanently delete up to 10 chunks from a knowledge base per request'),
    ).option('--chunk-id <id>', 'Chunk ID to delete (repeatable, max 10)', append),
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
    docDetails,
    add,
    removeDoc,
    status,
    chunkList,
    chunkAdd,
    chunkUpdate,
    chunkDelete,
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
  addExamples(create, [
    formatCmd('rag create --name Products --file ./guide.pdf --wait'),
    formatCmd(
      'rag create --name Photos --type image --multimodal-embedding-model qwen3-vl-embedding --category-id CATE_ID',
    ),
  ]);
  addExamples(update, [formatCmd('rag update --index-id INDEX_ID --rerank-min-score 0.3')]);
  addExamples(remove, [formatCmd('rag delete --index-id INDEX_ID --yes')]);
  addExamples(docs, [formatCmd('rag doc list --index-id INDEX_ID --format json')]);
  addExamples(docDetails, [formatCmd('rag doc details --index-id INDEX_ID --format json')]);
  addExamples(add, [
    formatCmd('rag doc add --index-id INDEX_ID --file ./faq.md --wait'),
    formatCmd(
      'rag doc add --index-id INDEX_ID --category-id CATE_ID --chunk-mode length --chunk-size 600 --overlap-size 100',
    ),
  ]);
  addExamples(removeDoc, [formatCmd('rag doc delete --index-id INDEX_ID --doc-id DOC_ID --yes')]);
  addExamples(status, [formatCmd('rag doc status --index-id INDEX_ID --job-id JOB_ID --wait')]);
  addExamples(chunkList, [
    formatCmd('rag chunk list --index-id INDEX_ID --doc-id DOC_ID --format json'),
  ]);
  addExamples(chunkAdd, [
    formatCmd(
      'rag chunk add --index-id INDEX_ID --data-id FILE_ID --title "Overview" --content "Chunk text"',
    ),
    formatCmd('rag chunk add --index-id INDEX_ID --request @chunk.json --format json'),
  ]);
  addExamples(chunkUpdate, [
    formatCmd(
      'rag chunk update --index-id INDEX_ID --chunk-id CHUNK_ID --data-id FILE_ID --content "Updated chunk text" --no-displayed',
    ),
  ]);
  addExamples(chunkDelete, [
    formatCmd('rag chunk delete --index-id INDEX_ID --chunk-id CHUNK_ID --yes'),
  ]);
  addExamples(services, [formatCmd('rag service list --format json')]);
  addExamples(retrieve, [formatCmd('rag retrieve --index-id INDEX_ID --query "Refund policy"')]);
  addExamples(search, [
    formatCmd('rag search --agent-id SEARCH_ID --query "Refund policy"'),
    formatCmd('rag search --agent-id SEARCH_ID --query "Refund policy" --limit 5 --format json'),
  ]);
}
