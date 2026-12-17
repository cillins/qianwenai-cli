import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import { listAddons, parseAddonQuery } from '../../src/services/tokenplan-addons.js';
import { loadPlanModels, loadHarnessAllowances } from '../../src/services/tokenplan-benefits.js';
import { SubscriptionTokenPlanService } from '../../src/services/subscription-tokenplan-service.js';
import { buildCsDataRequest } from '../../src/api/adapters/cs-data-adapter.js';
import { API_TOKENPLAN_SOLO_ADDONS } from '../../src/types/api-routes.js';

describe('Token Plan extensions', () => {
  it('keeps add-on credentials mandatory and limits personal statuses', () => {
    expect(() => parseAddonQuery({ edition: 'individual', status: 'refunded' })).toThrow();
    expect(() =>
      buildCsDataRequest({ api: API_TOKENPLAN_SOLO_ADDONS, authMode: 'none' }),
    ).toThrow();
  });
  it('matches personal short IDs before pagination', async () => {
    const client = {
      callCsDataApi: vi.fn(async (req) => {
        expect(buildCsDataRequest(req)).toMatchObject({ authMode: 'required' });
        return req.parse({
          success: true,
          code: 'SUCCESS',
          data: {
            total: 2,
            pageNum: 1,
            items: ['a', 'b'].map((id) => ({
              orderId: 'sfm_tokenplansoloaddon_public_cn-' + id,
              status: 'ACTIVE',
              totalCredits: '20',
              remainingCredits: '5',
            })),
          },
        });
      }),
    } as unknown as ApiClient;
    const result = await listAddons(
      client,
      parseAddonQuery({ edition: 'individual', addonId: 'b', pageSize: '1' }),
    );
    expect(result).toMatchObject({
      items: [{ addonId: 'sfm_tokenplansoloaddon_public_cn-b', remainingPct: 25 }],
      pagination: { totalCount: 1 },
    });
  });
  it('uses the team add-on endpoint and translates expired status', async () => {
    const client = {
      callFlatApi: vi
        .fn()
        .mockResolvedValue({
          Success: true,
          Data: { Total: 1, PageNo: 1, Items: [{ InstanceCode: '1', Status: 'STOP' }] },
        }),
    } as unknown as ApiClient;
    expect(
      await listAddons(client, parseAddonQuery({ edition: 'team', status: 'expired' })),
    ).toMatchObject({ items: [{ status: 'expired' }] });
    expect(client.callFlatApi).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PageQuerySubscriptionPackDetail',
        params: expect.objectContaining({ statusListStr: '["RELEASE","STOP"]' }),
      }),
    );
  });
  it('filters seat assignment and member IDs before pagination', async () => {
    const client = {
      callFlatApi: vi
        .fn()
        .mockResolvedValue({
          Success: true,
          Data: {
            Total: 2,
            PageNo: 1,
            Items: ['a', 'b'].map((id) => ({
              InstanceCode: id,
              AccountId: id,
              AssignedStatus: 'ASSIGNED',
              Status: 'NORMAL',
            })),
          },
        }),
    } as unknown as ApiClient;
    const result = await new SubscriptionTokenPlanService(client).listTokenPlanSeats({
      status: 'active',
      assignment: 'assigned',
      memberId: 'b',
      pageSize: 1,
    });
    expect(result).toMatchObject({ items: [{ instanceCode: 'b' }], page: { total: 1 } });
  });
  it('fetches model support using only public requests', async () => {
    const client = {
      callCsDataApi: vi.fn(async (req) => {
        expect(buildCsDataRequest(req)).toMatchObject({ authMode: 'none' });
        return req.parse({
          data: req.data.input
            ? {
                list: [
                  { modelId: 'm', provider: 'p', name: '{"zh-CN":"模型"}', capabilities: ['TG'] },
                ],
                total: 1,
                pageNo: 1,
              }
            : [{ providerId: 'p', displayName: '千问' }],
        });
      }),
    } as unknown as ApiClient;
    expect(await loadPlanModels(client, 'team', new AbortController().signal)).toMatchObject([
      { modelName: '模型', modelBrand: '千问' },
    ]);
  });
  it('joins tool allowances by plan code', async () => {
    const client = {
      callEnvelopeApi: vi
        .fn()
        .mockResolvedValueOnce({
          items: [{ hasResourcePack: true, planCodes: ['p'], title: 'Example' }],
        })
        .mockResolvedValueOnce({
          tokenPlanEquityInfos: [{ equityType: 'p', totalQuota: 2, availableQuota: 1 }],
        }),
    } as unknown as ApiClient;
    expect(await loadHarnessAllowances(client, new AbortController().signal)).toMatchObject([
      { toolName: 'Example', totalQuota: '2', remainingQuota: '1' },
    ]);
  });
});
