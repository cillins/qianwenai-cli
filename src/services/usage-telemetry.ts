import { usagePrefix } from '../api/usage-telemetry.js';
import type { ServiceContainer } from './index.js';

export interface WorkspaceUsageQuery {
  action: 'payg' | 'summary' | 'breakdown';
  workspace?: string;
  startTime: number;
  endTime: number;
  models: string[];
  page: number;
  pageSize: number;
  sortField: string;
  sortOrder: string;
  granularity: string;
}

interface Metric {
  key: string;
  unit?: string;
  value: number | string;
}

interface Statistic {
  model?: string;
  callCount?: number;
  usages?: Metric[];
}

interface Series {
  aggMethod?: string;
  labels?: { usage_type?: string; unit?: string; usage_unit?: string };
  step?: number;
  points?: { timestamp: number; value: number | string }[];
}

function statistic(row: Statistic) {
  return {
    request_count: row.callCount,
    usage: (row.usages ?? []).map(({ key, unit, value }) => ({
      metric: key,
      unit: unit ?? null,
      value,
    })),
  };
}

async function readSeries(data: {
  originData?: Series[];
  dataDownloadUrl?: string;
}): Promise<Series[]> {
  if (Array.isArray(data.originData)) return data.originData;
  if (!data.dataDownloadUrl) throw new Error('Missing workspace usage series.');
  const url = new URL(data.dataDownloadUrl);
  if (
    url.protocol !== 'https:' ||
    !url.hostname.endsWith('.aliyuncs.com') ||
    url.username ||
    url.password
  )
    throw new Error('Invalid workspace usage download URL.');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Workspace usage download failed.');
  const result: unknown = await response.json();
  if (!Array.isArray(result)) throw new Error('Invalid workspace usage series.');
  return result;
}

function breakdown(series: Series[], step: number) {
  const rows = new Map<
    number,
    { period: { from: string; to: string }; usage: ReturnType<typeof statistic>['usage'] }
  >();
  for (const item of series) {
    if (item.aggMethod === 'cumsum' || !item.labels?.usage_type) continue;
    const { usage_type: metric, unit, usage_unit } = item.labels;
    for (const { timestamp, value } of item.points ?? []) {
      const period = {
        from: new Date(timestamp - 1000 * (item.step ?? step)).toISOString(),
        to: new Date(timestamp).toISOString(),
      };
      const row = rows.get(timestamp) ?? {
        period,
        usage: [] as ReturnType<typeof statistic>['usage'],
      };
      row.usage.push({ metric, unit: unit ?? usage_unit ?? null, value });
      rows.set(timestamp, row);
    }
  }
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

export async function getWorkspaceUsage(services: ServiceContainer, query: WorkspaceUsageQuery) {
  const {
    workspace,
    models,
    startTime,
    endTime,
    page,
    pageSize,
    sortField,
    sortOrder,
    granularity,
  } = query;
  const { tenantId, id, name } = await services.workspaceService.resolveUsageWorkspace(workspace);
  const scope = { type: 'workspace', id, name, source: workspace ? 'explicit' : 'default' };
  const period = { from: new Date(startTime).toISOString(), to: new Date(endTime).toISOString() };
  function call<T>(method: string, data: Record<string, unknown>) {
    return services.apiClient.callEnvelopeApi<T>({
      api: usagePrefix + method,
      switchAgent: tenantId,
      responseMode: 'telemetry',
      data: { startTime, endTime, ...(models.length ? { models } : {}), ...data },
    });
  }
  if (query.action === 'breakdown') {
    const step = granularity === 'minute' ? 60 : granularity === 'hour' ? 3600 : 86400;
    const data = await call<{ originData?: Series[]; dataDownloadUrl?: string }>(
      'getModelMonitorDataWithOss',
      {
        step,
        metricFilters: [
          { metricName: 'model_usage', aggMethod: 'sum', handlers: ['ModelUsageGroupByUsageUnit'] },
        ],
      },
    );
    return {
      scope,
      period,
      model_id: models[0],
      granularity,
      stepSeconds: step,
      rows: breakdown(await readSeries(data), step),
    };
  }

  const usageMetricFilters = [{ aggMethod: 'sum' }];
  const totalQuery = call<Statistic>('getModelStatistic', { usageMetricFilters }).then(statistic);
  if (query.action === 'summary') {
    const [total, token_plan, free_tier] = await Promise.all([
      totalQuery,
      services.tokenplanService.fetchTokenPlan(),
      services.freetierService.fetchFreeTierUsageList(),
    ]);
    return { scope, period, total, token_plan, free_tier };
  }
  const [total, data] = await Promise.all([
    totalQuery,
    call<{ list?: Statistic[]; totalCount?: number; total?: number }>('listModelStatisticData', {
      skip: (page - 1) * pageSize,
      maxResults: pageSize,
      usageMetricFilters,
      ...(sortOrder === 'none' ? {} : { sortField, sortOrder: sortOrder.toUpperCase() }),
    }),
  ]);
  const rows = (data.list ?? []).map((row) => ({ model_id: row.model, ...statistic(row) }));
  const totalCount = data.totalCount ?? data.total;
  return {
    scope,
    period,
    filters: { models, sortField: sortOrder === 'none' ? null : sortField, sortOrder },
    models: rows,
    total,
    totalCount,
    page,
    pageSize,
    hasMore: totalCount === undefined ? null : page * pageSize < totalCount,
  };
}
