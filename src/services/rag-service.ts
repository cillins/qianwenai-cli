import type { DashScopeTransport } from '../api/providers/dashscope/transport.js';
import { site } from '../site.js';
import { withAgentTransport } from './agent-infra.js';
import {
  createRagApi,
  isRagObject,
  ragError,
  requestJson,
  unpack,
  withRequestId,
  type JsonObject,
} from './rag-api.js';
import { runRagManagement, type ManagementRequest } from './rag-management.js';

type RetrieveRequest = {
  command: 'retrieve';
  indexId: string;
  query: string;
  denseTopK: number;
  sparseTopK: number;
  rerankModel: 'qwen3-rerank' | 'qwen3-rerank-hybrid' | undefined;
};
export type RagRequest =
  | ManagementRequest
  | RetrieveRequest
  | { command: 'search'; agentId: string; query: string; limit?: number };

function visiblePassages(data: JsonObject): JsonObject[] {
  if (!Array.isArray(data.nodes) || !data.nodes.every(isRagObject)) {
    throw ragError('Missing or invalid nodes in knowledge retrieval response.');
  }
  // The retrieval API can return a hidden chunk even after acknowledging
  // the update. Exclude it before sending text to a reranker or applying a limit.
  return data.nodes.filter(
    (node) => !isRagObject(node.metadata) || node.metadata.is_displayed_chunk_content !== false,
  );
}

export function passageText(node: JsonObject): string | undefined {
  const fields = isRagObject(node.metadata) ? node.metadata : {};
  return [node.text, node.content, fields.content].find(
    (value): value is string => typeof value === 'string' && Boolean(value.trim()),
  );
}

async function rerank(
  transport: DashScopeTransport,
  query: string,
  data: JsonObject,
  nodes: JsonObject[],
): Promise<JsonObject> {
  const documents = nodes.map((node) => {
    const text = passageText(node);
    if (!text) {
      throw ragError('Cannot rerank a passage without text. Use --no-rerank for raw results.');
    }
    return text;
  });
  const model = 'qwen3-rerank';
  const ranked = await requestJson(transport, {
    path: '/api/v1/services/rerank/text-rerank/text-rerank',
    body: {
      model,
      input: { query, documents },
      parameters: { top_n: documents.length, return_documents: false },
    },
  });
  const results = isRagObject(ranked.output) ? ranked.output.results : undefined;
  if (!Array.isArray(results) || results.length !== nodes.length) {
    throw ragError(withRequestId('Incomplete rerank response.', ranked));
  }

  // Match by position, never by text. Distinct sources can contain identical passages.
  const seen = new Set<number>();
  const ordered = results.map((item: unknown) => {
    const { index, relevance_score: score } = isRagObject(item) ? item : {};
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      !nodes[index] ||
      seen.has(index) ||
      typeof score !== 'number' ||
      !Number.isFinite(score)
    ) {
      throw ragError(withRequestId('Invalid rerank index or score.', ranked));
    }
    seen.add(index);
    const node = nodes[index];
    return { ...node, retrieval_score: node.score, score };
  });
  return {
    ...data,
    nodes: ordered,
    rerank: { model, request_id: ranked.request_id, usage: ranked.usage },
  };
}

// The public retrieval endpoint takes one top_k. Use Bailian's native REST
// parameters when two recall limits or the hybrid model are required.
function nativeOptions({ denseTopK, sparseTopK, rerankModel }: RetrieveRequest) {
  const hybrid = rerankModel === 'qwen3-rerank-hybrid';
  if (!hybrid && denseTopK === 100 && sparseTopK === 100) return undefined;
  return {
    dense_similarity_top_k: denseTopK,
    sparse_similarity_top_k: sparseTopK,
    search_filters: [],
    enable_reranking: Boolean(rerankModel),
    rerank: rerankModel
      ? [{ model_name: rerankModel, ...(hybrid ? { rerank_mode: 'similar' } : {}) }]
      : undefined,
  };
}

export async function runRag(request: RagRequest, apiKey?: string): Promise<unknown> {
  const native = request.command === 'retrieve' ? nativeOptions(request) : undefined;
  return withAgentTransport(
    'rag-' + request.command,
    apiKey,
    async (transport) => {
      if (request.command !== 'retrieve' && request.command !== 'search') {
        return await runRagManagement(request, createRagApi(transport));
      }
      if (request.command === 'retrieve') {
        const result = await requestJson(transport, {
          path: '/api/v1/indices/rag/index/retrieve',
          body: { index_id: request.indexId, query: request.query, ...(native ?? { top_k: 100 }) },
        });
        const data = unpack(result);
        const nodes = visiblePassages(data);
        // Native retrieval already applies the requested ranker on the server.
        if (native || !request.rerankModel || !nodes.length) return { ...data, nodes };
        return await rerank(transport, request.query, data, nodes);
      }

      const result = await requestJson(transport, {
        path: '/api/v1/indices/knowledge/search',
        body: { agent_id: request.agentId, query: request.query },
      });
      if (!isRagObject(result.data)) throw ragError('Missing data in knowledge search response.');
      const nodes = visiblePassages(result.data);
      // Limit only the output. Keep the published service's ordering and reported total.
      return { ...result, data: { ...result.data, nodes: nodes.slice(0, request.limit) } };
    },
    native ? site.dashscopeEndpoint : site.agentInfraEndpoint,
  );
}
