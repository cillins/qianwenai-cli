import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isRagObject, ragError, withRequestId, type JsonObject, type RagApi } from './rag-api.js';
import { AsyncWaiter } from './async-waiter.js';
import { readMonitor, type MonitorRequest } from './rag-monitor.js';
import { uploadRagFiles } from './rag-upload.js';

export const KNOWLEDGE_TYPES = ['document', 'table', 'image', 'multimedia'] as const;
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number];

export const KNOWLEDGE_SCENES = {
  document: ['basic_document_qa', 'visual_perception_qa', 'lite_document_qa'],
  table: ['basic_table_qa'],
  image: ['image_qa'],
  multimedia: ['basic_multimedia_qa'],
} as const;
export type KnowledgeScene = (typeof KNOWLEDGE_SCENES)[KnowledgeType][number];
export const ALL_KNOWLEDGE_SCENES = Object.values(KNOWLEDGE_SCENES).flat() as KnowledgeScene[];

export const SINK_TYPES = ['DEFAULT', 'BUILT_IN'] as const;
export type SinkType = (typeof SINK_TYPES)[number];

export const CHUNK_MODES = ['h1', 'h2', 'h3', 'h4', 'h5', 'length', 'page', 'regex'] as const;
export type ChunkMode = (typeof CHUNK_MODES)[number];

export const DEFAULT_SCENE_BY_TYPE: Record<KnowledgeType, KnowledgeScene> = {
  document: 'basic_document_qa',
  table: 'basic_table_qa',
  image: 'image_qa',
  multimedia: 'basic_multimedia_qa',
};

type Page = { page: number; pageSize: number };
type ImportRequest = {
  files: string[];
  fileIds: string[];
  categoryIds: string[];
  wait: boolean;
} & (
  | {
      command: 'create';
      name: string;
      description?: string;
      knowledgeType: KnowledgeType;
      knowledgeScene: KnowledgeScene;
      sinkType: SinkType;
      embeddingModel?: string;
      multimodalEmbeddingModel?: string;
      chunkSize?: number;
    }
  | {
      command: 'doc-add';
      indexId: string;
      chunkMode?: ChunkMode;
      chunkSize?: number;
      overlapSize?: number;
      separator?: string;
      enableHeaders?: boolean;
    }
);
export type ManagementRequest =
  | MonitorRequest
  | (Page & { command: 'list'; name?: string })
  | (Page & { command: 'doc-list' | 'doc-details'; indexId: string })
  | (Page & { command: 'chunk-list'; indexId: string; docId?: string })
  | (Page & { command: 'service-list' })
  | ImportRequest
  | {
      command: 'update';
      indexId: string;
      name?: string;
      description?: string;
      rerankMinScore?: number;
    }
  | { command: 'delete'; indexId: string }
  | { command: 'doc-delete'; indexId: string; docId: string }
  | { command: 'doc-status'; indexId: string; jobId: string; wait: boolean }
  | { command: 'chunk-add'; indexId: string; dataId?: string; field: JsonObject }
  | {
      command: 'chunk-update';
      indexId: string;
      chunkId: string;
      dataId: string;
      content: string;
      title?: string;
      displayed: boolean;
    }
  | { command: 'chunk-delete'; indexId: string; chunkIds: string[] };

const index = '/api/v1/indices/rag/index/';
const jobStatus = '/api/v1/indices/rag/index_job/status';
const fileDetails = '/api/v1/indices/rag/list/index/file/details';

function rowsOf(data: JsonObject): JsonObject[] {
  if (!Array.isArray(data.rows) || !data.rows.every(isRagObject)) {
    throw ragError(withRequestId('Missing or invalid rows in knowledge service response.', data));
  }
  return data.rows;
}

function withContext(error: unknown, context: string): CliError {
  const cause = error instanceof CliError ? error : ragError('Knowledge service request failed.');
  return new CliError({
    code: cause.code,
    exitCode: cause.exitCode,
    message: cause.message + ' ' + context,
    hint: cause.hint,
  });
}

// The job can be COMPLETED even when individual documents failed. Inspect all
// pages before declaring a waited import successful.
async function readJob(
  api: RagApi,
  indexId: string,
  jobId: string,
  wait: boolean,
): Promise<JsonObject> {
  const ids = { index_id: indexId, job_id: jobId };
  const page = async (n: number) => {
    const data = await api(jobStatus, { ...ids, page_number: n, page_size: 100 }, 'GET');
    if (
      (data.page_number != null && Number(data.page_number) !== n) ||
      (data.id != null && data.id !== jobId) ||
      (n > 1 && data.ingestion_status !== 'COMPLETED')
    ) {
      throw ragError(withRequestId('Mismatched import job or page in status response.', data));
    }
    return data;
  };
  const waiter = new AsyncWaiter({
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  try {
    const { completed, value: data } = await waiter.wait(
      async () => {
        const value = await page(1);
        const state = value.ingestion_status;
        if (typeof state !== 'string' || !state) {
          throw ragError(withRequestId('Missing ingestion_status in job response.', value));
        }
        const active = state === 'PENDING' || state === 'RUNNING';
        return { status: wait && active ? 'pending' : 'terminal', value };
      },
      { timeoutMs: 300_000, pollIntervalMs: 2000 },
    );
    if (!completed) {
      throw new CliError({
        code: 'RAG_IMPORT_TIMEOUT',
        exitCode: EXIT_CODES.TASK_NOT_COMPLETED,
        message: 'Stopped waiting after 5 minutes. The import may still be running.',
      });
    }
    if (data.ingestion_status !== 'COMPLETED') {
      if (!wait) return { ...data, ...ids };
      throw ragError(
        withRequestId(
          'Import stopped. ' + data.ingestion_status + ' ' + (data.ingestion_message ?? ''),
          data,
        ),
        'RAG_IMPORT_FAILED',
      );
    }
    const rows = [...rowsOf(data)];
    const total = Number(data.total_count ?? rows.length);
    if (!Number.isSafeInteger(total) || total < rows.length)
      throw ragError('Invalid import document count.');
    for (let n = 2; rows.length < total; n++) {
      const more = rowsOf(await page(n));
      if (!more.length || rows.length + more.length > total)
        throw ragError('Incomplete document status response.');
      rows.push(...more);
    }
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.ingestion_id != null && row.ingestion_id !== jobId) {
        throw ragError('Document belongs to a different import job.');
      }
      if (typeof row.doc_id !== 'string') continue;
      if (seen.has(row.doc_id)) throw ragError('Duplicate document in import job response.');
      seen.add(row.doc_id);
    }
    const failed = rows.find(
      (r) => (r.status ?? r.code) !== 'FINISH' || /FAIL|ERROR/.test(String(r.code)),
    );
    if (wait && (!rows.length || failed)) {
      const detail = failed
        ? [failed.doc_id, failed.code ?? failed.status, failed.message].filter(Boolean).join(' ')
        : 'No documents returned.';
      throw ragError(
        withRequestId('Import did not finish successfully. ' + detail, data),
        'RAG_IMPORT_FAILED',
      );
    }
    return { ...data, ...ids, rows };
  } catch (error) {
    throw withContext(
      error,
      'Check rag doc status --index-id ' + indexId + ' --job-id ' + jobId + '.',
    );
  }
}

async function submitImport(request: ImportRequest, api: RagApi): Promise<JsonObject> {
  const hasCategories = request.categoryIds.length > 0;
  const hasFiles = request.files.length > 0 || request.fileIds.length > 0;
  if (hasCategories === hasFiles) {
    throw ragError('Specify either files/file IDs or category IDs, not both.');
  }
  const uploaded =
    !hasCategories && request.files.length ? await uploadRagFiles(request.files, api) : [];
  const docIds = hasCategories ? [] : [...new Set([...request.fileIds, ...uploaded])];
  const categoryIds = hasCategories ? [...new Set(request.categoryIds)] : [];
  // Never omit sourceType. The add endpoint otherwise selects the entire data center.
  const sourceType = hasCategories ? 'DATA_CENTER_CATEGORY' : 'DATA_CENTER_FILE';
  if (!hasCategories && !docIds.length) throw ragError('No files to import.');
  if (hasCategories && !categoryIds.length) throw ragError('No categories to import.');
  const sourcePayload = hasCategories ? { sourceType, categoryIds } : { sourceType, docIds };
  let data: JsonObject;
  try {
    if (request.command === 'create') {
      const knowledgeType = request.knowledgeType;
      const structureType = knowledgeType === 'table' ? 'structured' : 'unstructured';
      const embeddingModelName =
        request.embeddingModel ?? (knowledgeType === 'document' ? 'text-embedding-v4' : undefined);
      const chunkSize = request.chunkSize ?? (knowledgeType === 'document' ? 600 : undefined);
      data = await api(index + 'create_v2', {
        name: request.name,
        description: request.description ?? request.name,
        structureType,
        knowledgeType,
        knowledgeScene: request.knowledgeScene,
        pipelineCommercialType: 'standard',
        sinkType: request.sinkType,
        ...(embeddingModelName !== undefined ? { embeddingModelName } : {}),
        ...(request.multimodalEmbeddingModel !== undefined
          ? { multimodalEmbeddingModelName: request.multimodalEmbeddingModel }
          : {}),
        ...(chunkSize !== undefined ? { chunkSize } : {}),
        ...sourcePayload,
        dataSources: [{ sourceType }],
      });
    } else {
      data = await api(index + 'job/create', {
        indexId: request.indexId,
        ...sourcePayload,
        ...(request.chunkMode !== undefined ? { chunkMode: request.chunkMode } : {}),
        ...(request.chunkSize !== undefined ? { chunkSize: request.chunkSize } : {}),
        ...(request.overlapSize !== undefined ? { overlapSize: request.overlapSize } : {}),
        ...(request.separator !== undefined ? { separator: request.separator } : {}),
        ...(request.enableHeaders ? { enableHeaders: true } : {}),
      });
    }
    if (
      (request.command === 'doc-add' &&
        data.pipelineId != null &&
        data.pipelineId !== request.indexId) ||
      typeof data.ingestionId !== 'string' ||
      !data.ingestionId ||
      (request.command === 'create' && (typeof data.pipelineId !== 'string' || !data.pipelineId))
    ) {
      throw ragError(
        withRequestId(
          'Invalid index or job ID. Check rag list and rag doc list before resubmitting.',
          data,
        ),
      );
    }
  } catch (error) {
    if (!uploaded.length) throw error;
    throw withContext(
      error,
      'Registered file IDs: ' +
        uploaded.join(', ') +
        '. Check the import before retrying with --file-id.',
    );
  }
  const indexId = request.command === 'create' ? String(data.pipelineId) : request.indexId;
  const jobId = data.ingestionId;
  const result = {
    index_id: indexId,
    job_id: jobId,
    ...(hasCategories ? { category_ids: categoryIds } : { file_ids: docIds }),
    request_id: data.request_id,
  };
  if (!request.wait) return { ...result, ingestion_status: data.status };
  const job = await readJob(api, indexId, jobId, true);
  return { ...job, ...result, status_request_id: job.request_id };
}

export async function runRagManagement(
  request: ManagementRequest,
  api: RagApi,
): Promise<JsonObject> {
  switch (request.command) {
    case 'monitor':
    case 'storage':
      return readMonitor(request, api);
    case 'list':
    case 'doc-list':
    case 'service-list': {
      const page = { page_number: request.page, page_size: request.pageSize };
      if (request.command === 'service-list') {
        const data = await api('/api/v1/indices/rag/app/list', {
          agent_scene: 'search',
          agent_status: 'deployed',
          ...page,
        });
        const rows = rowsOf(data).filter(
          (r) =>
            r.agent_id &&
            r.agent_scene !== 'chat' &&
            r.agent_status !== 'draft' &&
            r.agent_status !== 'deleted',
        );
        return { ...data, rows };
      }
      const data =
        request.command === 'list'
          ? await api(index + 'list', { ...page, pipeline_name: request.name }, 'GET')
          : await api(index + 'files', { index_id: request.indexId, ...page }, 'GET');
      rowsOf(data);
      return data;
    }
    case 'doc-details': {
      // This endpoint uses camelCase pagination fields rather than snake_case.
      const data = await api(fileDetails, {
        indexId: request.indexId,
        pageNumber: request.page,
        pageSize: request.pageSize,
      });
      rowsOf(data);
      return data;
    }
    case 'chunk-list': {
      const data = await api(index + 'chunklist', {
        indexId: request.indexId,
        pageNum: request.page,
        pageSize: request.pageSize,
        ...(request.docId !== undefined ? { docId: request.docId } : {}),
      });
      if (!Array.isArray(data.nodes) || !data.nodes.every(isRagObject)) {
        throw ragError(withRequestId('Missing or invalid nodes in chunk list response.', data));
      }
      return data;
    }
    case 'chunk-add': {
      const data = await api(index + 'chunk/create', {
        pipelineId: request.indexId,
        ...(request.dataId !== undefined ? { dataId: request.dataId } : {}),
        field: request.field,
      });
      return {
        index_id: request.indexId,
        ...(request.dataId !== undefined ? { data_id: request.dataId } : {}),
        success: true,
        request_id: data.request_id,
      };
    }
    case 'chunk-update': {
      const data = await api(index + 'chunk/update', {
        pipelineId: request.indexId,
        chunkId: request.chunkId,
        dataId: request.dataId,
        content: request.content,
        ...(request.title !== undefined ? { title: request.title } : {}),
        isDisplayedChunkContent: request.displayed,
      });
      return {
        index_id: request.indexId,
        chunk_id: request.chunkId,
        data_id: request.dataId,
        displayed: request.displayed,
        ...(request.title === '' && {
          warning:
            'Empty title submitted. The platform may retain the previous title. Verify with rag chunk list.',
        }),
        success: true,
        request_id: data.request_id,
      };
    }
    case 'chunk-delete': {
      const data = await api(index + 'chunk/delete', {
        pipelineId: request.indexId,
        chunkIds: request.chunkIds,
      });
      return {
        index_id: request.indexId,
        chunk_ids: request.chunkIds,
        success: true,
        request_id: data.request_id,
      };
    }
    case 'create':
    case 'doc-add':
      return submitImport(request, api);
    case 'doc-status':
      return readJob(api, request.indexId, request.jobId, request.wait);
    case 'update': {
      const data = await api(index + 'update', {
        id: request.indexId,
        name: request.name,
        description: request.description,
        rerankMinScore: request.rerankMinScore,
      });
      if (data.id !== request.indexId)
        throw ragError(
          withRequestId('Update response did not confirm the requested knowledge base.', data),
        );
      return { ...data, index_id: request.indexId };
    }
    case 'delete': {
      const data = await api(index + 'delete', { index_id: request.indexId });
      return { index_id: request.indexId, request_id: data.request_id, success: true };
    }
    case 'doc-delete': {
      const data = await api(index + 'delete_file', {
        index_id: request.indexId,
        doc_ids: [request.docId],
      });
      if (!Array.isArray(data.deleted))
        throw ragError(
          withRequestId('Missing deletion result. Check rag doc list before retrying.', data),
        );
      return { ...data, index_id: request.indexId, doc_id: request.docId };
    }
  }
}
