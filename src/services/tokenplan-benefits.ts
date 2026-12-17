import { randomUUID } from 'node:crypto';
import type { ApiClient } from '../api/api-client.js';
import { API_TOKENPLAN_MODELS, API_TOKENPLAN_PROVIDERS } from '../types/api-routes.js';
import { isoTime } from './tokenplan-addons.js';

type Item = Record<string, unknown>;
function text(s: unknown) {
  return typeof s === 'string' && s.trim() ? s.trim() : null;
}

export async function loadPlanModels(client: ApiClient, edition: string, signal: AbortSignal) {
  const providers = new Map<string, string>();
  function walk(items: Item[], depth = 0) {
    if (!Array.isArray(items) || depth > 32) throw new Error('Invalid provider tree.');
    for (const entry of items) {
      if (Array.isArray(entry.items) && entry.items.length) walk(entry.items, depth + 1);
      else if (text(entry.providerId))
        providers.set(
          String(entry.providerId),
          text(entry.displayName) ?? String(entry.providerId),
        );
    }
  }
  await client.callCsDataApi({
    api: API_TOKENPLAN_PROVIDERS,
    signal,
    authMode: 'none',
    data: {},
    parse: (raw) => walk((raw as { data: Item[] }).data),
  });
  const models: Item[] = [];
  const seen = new Set<string>();
  for (let pageNo = 1; pageNo <= 100; pageNo++) {
    const input = { edition: edition === 'team' ? 'TEAM' : 'PERSONAL', pageNo, pageSize: 100 };
    const data = await client.callCsDataApi({
      api: API_TOKENPLAN_MODELS,
      signal,
      authMode: 'none',
      data: { input },
      parse: (raw) => (raw as { data: { list: Item[]; pageNo: number; total: number } }).data,
    });
    if (!Array.isArray(data?.list) || data.pageNo !== pageNo || !Number.isSafeInteger(data.total))
      throw new Error('Invalid model page.');
    for (const m of data.list) {
      const modelId = text(m.modelId);
      if (!modelId || seen.has(modelId)) throw new Error('Missing or duplicate model ID.');
      seen.add(modelId);
      let modelName = text(m.name) ?? modelId;
      if (modelName.startsWith('{')) {
        const names = JSON.parse(modelName);
        modelName = text(names['zh-CN']) ?? text(names['en-US']) ?? modelId;
      }
      models.push({
        modelId,
        modelName,
        modelBrand: providers.get(String(m.provider)) ?? text(m.provider),
        capabilities: Array.isArray(m.capabilities)
          ? m.capabilities.filter((v) => typeof v === 'string')
          : [],
        isNew: m.isNew === true,
        ...(text(m.badgeLabel) ? { badgeLabel: m.badgeLabel } : {}),
        ...(text(m.badgeDescription) ? { badgeDescription: m.badgeDescription } : {}),
      });
    }
    if (models.length === data.total) return models;
    if (!data.list.length || models.length > data.total) break;
  }
  throw new Error('Incomplete model list.');
}

export async function loadHarnessAllowances(client: ApiClient, signal: AbortSignal) {
  const [catalog, quotas] = await Promise.all([
    client.callEnvelopeApi<{ items: Item[] }>({
      api: 'zeldaEasy.broadscope-bailian.token-plan.detail',
      dataMode: 'flat',
      data: {},
      signal,
    }),
    client.callEnvelopeApi<{ tokenPlanEquityInfos: Item[] }>({
      api: 'zeldaEasy.bailian-commerce.tokenPlan.queryTokenPlanEquityInfo',
      dataMode: 'flat',
      data: { queryTokenPlanEquityInfoRequest: { requestId: randomUUID() } },
      signal,
    }),
  ]);
  if (!Array.isArray(catalog?.items) || !Array.isArray(quotas?.tokenPlanEquityInfos))
    throw new Error('Invalid tool quota response.');
  return quotas.tokenPlanEquityInfos.flatMap((row) => {
    const definition = catalog.items.find(
      (item) => Array.isArray(item.planCodes) && item.planCodes.includes(row.equityType),
    );
    if (definition && !definition.hasResourcePack) return [];
    const info = definition?.priceInfo as Item | undefined;
    return [
      {
        toolName: text(definition?.title) ?? text(row.equityType),
        totalQuota: row.totalQuota == null ? null : String(row.totalQuota),
        remainingQuota: row.availableQuota == null ? null : String(row.availableQuota),
        quotaUnit: text(definition?.quotaUnit) ?? text(info?.unit),
        startAt: isoTime(row.instanceStartTime),
        endAt: isoTime(row.instanceEndTime),
      },
    ];
  });
}
