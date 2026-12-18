import { formatAsiaShanghaiDate } from '../utils/date.js';
import { isRagObject, ragError, withRequestId, type JsonObject, type RagApi } from './rag-api.js';

export type MonitorRequest = {
  command: 'monitor' | 'storage';
  indexId: string;
  from: number;
  to: number;
  details: boolean;
};

// The platform represents a missing metric group as [] in its example responses.
function group(data: JsonObject, key: string): JsonObject | null {
  const value = data[key];
  if (value == null || (Array.isArray(value) && !value.length)) return null;
  if (!isRagObject(value))
    throw ragError(withRequestId('Invalid ' + key + ' in monitor response.', data));
  return value;
}

function metric(value: unknown): number | null {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function storageSummary(storage: JsonObject | null) {
  const used = metric(storage?.indexStorageUsage);
  const limit = metric(storage?.indexStorageLimit);
  if (used === null && limit === null) return null;
  const known = used !== null && limit !== null;
  return {
    used_gb: used,
    limit_gb: limit,
    remaining_gb: known ? Number(Math.max(0, limit - used).toPrecision(12)) : null,
    usage_percent: known && limit > 0 ? Number(((used / limit) * 100).toFixed(2)) : null,
  };
}

export async function readMonitor(request: MonitorRequest, api: RagApi): Promise<JsonObject> {
  const data = await api('/api/v1/indices/rag/index/monitor', {
    indexId: request.indexId,
    startTimestamp: String(request.from),
    endTimestamp: String(request.to),
  });
  if (!('storageMonitorData' in data || 'qpsMonitorData' in data)) {
    throw ragError(withRequestId('Missing knowledge base monitoring data.', data));
  }
  const summary = {
    index_id: request.indexId,
    edition: data.pipelineCommercialType ?? null,
    storage: storageSummary(group(data, 'storageMonitorData')),
    request_id: data.request_id,
  };
  if (request.command === 'storage') return summary;

  const traffic = group(data, 'qpsMonitorData');
  const metrics = {
    total_requests: metric(traffic?.totalRequests),
    peak_qps: metric(traffic?.peakQps),
    avg_qps_of_active_seconds: metric(traffic?.avgQpsOfActiveSeconds),
  };
  const windows = traffic?.monitorData ?? [];
  if (request.details && (!Array.isArray(windows) || !windows.every(isRagObject))) {
    throw ragError(withRequestId('Invalid QPS monitoring windows.', data));
  }
  return {
    ...summary,
    from: formatAsiaShanghaiDate(request.from * 1000, 'iso'),
    to: formatAsiaShanghaiDate(request.to * 1000, 'iso'),
    qps: Object.values(metrics).every((value) => value === null) ? null : metrics,
    ...(request.details ? { windows } : {}),
  };
}
