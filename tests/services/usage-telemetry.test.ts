import { describe, expect, it, vi } from 'vitest';
import { unwrapUsageTelemetry, usagePrefix } from '../../src/api/usage-telemetry.js';
import { workspaceQuery, useWorkspaceUsage } from '../../src/commands/usage/workspace.js';
import { getWorkspaceUsage } from '../../src/services/usage-telemetry.js';
import type { ServiceContainer } from '../../src/services/index.js';
import { WorkspaceService } from '../../src/services/workspace-service.js';

const workspace = {
  id: 'ws-a',
  name: 'alpha',
  region: 'cn-beijing',
  tenantId: 42,
  isDefault: true,
};
function fixture() {
  const callEnvelopeApi = vi.fn().mockResolvedValue({ usages: [], callCount: 0 });
  const services = {
    workspaceService: { resolveUsageWorkspace: vi.fn().mockResolvedValue(workspace) },
    apiClient: { callEnvelopeApi },
    tokenplanService: { fetchTokenPlan: vi.fn().mockResolvedValue({ subscribed: false }) },
    freetierService: { fetchFreeTierUsageList: vi.fn().mockResolvedValue([]) },
  } as unknown as ServiceContainer;
  return { services, callEnvelopeApi };
}

describe('workspace usage queries', () => {
  it('preserves existing date-based commands and handles new switches', () => {
    expect(useWorkspaceUsage('summary', { period: 'month' })).toBe(false);
    expect(useWorkspaceUsage('payg', { period: 'last-month' })).toBe(false);
    expect(useWorkspaceUsage('breakdown', { model: 'qwen', granularity: 'quarter' })).toBe(false);
    expect(useWorkspaceUsage('summary', { period: '1h' })).toBe(true);
    expect(useWorkspaceUsage('payg', { sortOrder: 'asc' })).toBe(true);
    expect(useWorkspaceUsage('breakdown', { model: 'qwen', granularity: 'hour' })).toBe(true);
  });

  it('rejects invalid sort keys, pages and ranges', () => {
    for (const options of [
      { sortField: 'invalid' },
      { sortOrder: 'invalid' },
      { page: 0 },
      { pageSize: 25 },
      { days: 15 },
      { from: '2026-08-01' },
      { days: 1, period: 'week' },
    ]) {
      expect(() => workspaceQuery('payg', options)).toThrow();
    }
  });

  it('scopes totals and paginated rows to the same models and tenant', async () => {
    const { services, callEnvelopeApi } = fixture();
    const common = { callCount: 27, usages: [{ key: 'tokens', unit: 'tokens', value: '123.5' }] };
    callEnvelopeApi
      .mockResolvedValueOnce(common)
      .mockResolvedValueOnce({ list: [{ ...common, model: 'qwen-a' }], totalCount: 11 });
    const query = workspaceQuery('payg', {
      workspace: 'ws-a',
      model: ['qwen-a', 'qwen-a', 'qwen-b'],
      sortField: 'callSuccessCount',
      sortOrder: 'asc',
      page: '2',
      pageSize: '10',
      period: '24h',
    });
    const result = await getWorkspaceUsage(services, query);
    expect(result.models?.[0]).toEqual({
      model_id: 'qwen-a',
      request_count: 27,
      usage: [{ metric: 'tokens', unit: 'tokens', value: '123.5' }],
    });
    expect(result.hasMore).toBe(false);
    for (const [req] of callEnvelopeApi.mock.calls) {
      expect(req.switchAgent).toBe(42);
      expect(req.data.models).toEqual(['qwen-a', 'qwen-b']);
    }
    expect(callEnvelopeApi.mock.calls[0][0].data.sortField).toBeUndefined();
    expect(callEnvelopeApi.mock.calls[1][0].data).toMatchObject({
      skip: 10,
      maxResults: 10,
      sortField: 'callSuccessCount',
      sortOrder: 'ASC',
    });
  });

  it('omits sorting on request and uses default workspace', async () => {
    const { services, callEnvelopeApi } = fixture();
    await getWorkspaceUsage(services, workspaceQuery('payg', { sortOrder: 'none' }));
    expect(services.workspaceService.resolveUsageWorkspace).toHaveBeenCalledWith(undefined);
    expect(callEnvelopeApi.mock.calls[1][0].data.sortField).toBeUndefined();
  });

  it('includes account snapshots next to workspace totals', async () => {
    const { services } = fixture();
    const result = await getWorkspaceUsage(
      services,
      workspaceQuery('summary', { workspace: 'ws-a' }),
    );
    expect(result.token_plan).toEqual({ subscribed: false });
    expect(result.scope.id).toBe('ws-a');
    expect(result.free_tier).toEqual([]);
  });

  it('groups minute series by timestamp and excludes cumulative metrics', async () => {
    const { services, callEnvelopeApi } = fixture();
    const item = {
      labels: { usage_type: 'tokens', unit: 'tok' },
      points: [{ timestamp: 60000, value: 17 }],
    };
    callEnvelopeApi.mockResolvedValue({ originData: [item, { ...item, aggMethod: 'cumsum' }] });
    const result = await getWorkspaceUsage(
      services,
      workspaceQuery('breakdown', { workspace: 'ws-a', model: 'abc', period: '1h' }),
    );
    expect(result.stepSeconds).toBe(60);
    expect(result.rows?.[0].usage).toEqual([{ metric: 'tokens', unit: 'tok', value: 17 }]);
    expect(result.rows?.[0].period.from).toBe('1970-01-01T00:00:00.000Z');
  });

  it('does not silently use default workspace if explicit ID is unavailable', async () => {
    const { services, callEnvelopeApi } = fixture();
    callEnvelopeApi.mockResolvedValue({ items: [workspace] });
    const service = new WorkspaceService(services.apiClient);
    await expect(service.resolveUsageWorkspace('ws-b')).rejects.toThrow('Unable to resolve');
    await expect(service.resolveUsageWorkspace()).resolves.toMatchObject({
      id: 'ws-a',
      tenantId: 42,
    });
  });

  it('parses both gateway response shapes and rejects unsuccessful or mismatched responses', () => {
    const api = usagePrefix + 'getModelStatistic';
    const data = { callCount: 10 };
    expect(unwrapUsageTelemetry({ code: '200', data: { data } }, api)).toEqual(data);
    expect(
      unwrapUsageTelemetry(
        { successResponse: true, data: { DataV2: { api, ret: ['SUCCESS::OK'], data: { data } } } },
        api,
      ),
    ).toEqual(data);
    expect(() =>
      unwrapUsageTelemetry({ code: '200', data: { data: { success: false } } }, api),
    ).toThrow();
    expect(() =>
      unwrapUsageTelemetry({ code: '200', data: { data, api: 'other' } }, api),
    ).toThrow();
    expect(() => unwrapUsageTelemetry({ code: '200', data: { data } }, 'other')).toThrow();
  });
});
