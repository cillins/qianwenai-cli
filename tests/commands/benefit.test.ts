import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';
import { BenefitService } from '../../src/services/benefit-service.js';
import { createApiClient } from '../../src/api/api-client.js';

vi.mock('../../src/auth/credentials.js', async (load) => ({
  ...(await load<typeof import('../../src/auth/credentials.js')>()),
  ensureAuthenticated: vi.fn(),
  resolveCredentials: () => ({ access_token: 'placeholder' }),
}));
const invoke = (...args: string[]) => runCommand(['benefit', ...args, '--format', 'json']);
const templates = (state: string) => ({
  Success: true,
  Data: [{ TemplateCode: 'example', Safemode: state, SupportSafe: true }],
});
const instance = {
  Template: { Code: 'example', Name: 'example-model' },
  Status: 'valid',
  InitCapacity: { BaseValue: '100', BaseUnit: 'tokens' },
  CurrCapacity: { BaseValue: '5.2', BaseUnit: 'tokens' },
};
const quotas = { CurrentPage: 1, TotalCount: 1, Data: [instance] };
function mockResponses(...responses: unknown[]) {
  const fetch = vi.fn();
  for (const data of responses) fetch.mockResolvedValueOnce(Response.json({ code: '200', data }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());
describe('benefit', () => {
  it('aggregates decimal capacities and filters by low balance', async () => {
    mockResponses(templates('on'), quotas);
    const result = await invoke('free-tier', '--status', 'low-balance');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      items: [
        { modelCode: 'example-model', quota: { remaining: '5.2', used: '94.8', unit: 'tokens' } },
      ],
    });
  });
  it('uses a separate scope for agent quotas', async () => {
    const fetch = mockResponses(templates('off'), quotas);
    const result = await invoke('agent-infra', 'free-tier', '--status', 'active');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(fetch.mock.calls[0][1].body).params.CommodityList).toContain('agent_memory');
  });
  it('maps coupon filters and pagination', async () => {
    const fetch = mockResponses({
      Data: [{ CouponNo: 'coupon', Status: 'AVAILABLE', CouponType: 'VOUCHER' }],
      CurrentPage: 1,
      TotalCount: 1,
    });
    const result = await invoke('coupon', '--type', 'voucher');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(fetch.mock.calls[0][1].body).params).toMatchObject({
      Status: 'AVAILABLE',
      CouponType: 'VOUCHER',
      CurrentPage: '1',
    });
    expect(JSON.parse(result.stdout).items[0].type).toBe('voucher');
  });
  it('does not submit writes with ambiguous targets, missing confirmation, or invalid states', async () => {
    const fetch = mockResponses();
    for (const args of [
      ['on', '--all', '--model', 'x', '--confirm'],
      ['bad', '--confirm', '--all'],
      ['off', '--all'],
      ['on', '--confirm'],
    ]) {
      const result = await invoke('free-tier', 'free-quota-only', 'set', ...args);
      expect(result.exitCode).toBe(1);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('writes exactly the selected template once and verifies the result', async () => {
    const fetch = mockResponses(
      templates('off'),
      quotas,
      { Success: true, Data: true },
      templates('on'),
      quotas,
    );
    const result = await invoke(
      'free-tier',
      'free-quota-only',
      'set',
      'on',
      '--model',
      'example-model',
      '--confirm',
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).outcome).toBe('verified');
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({
      action: 'SwitchSafemode',
      params: { templateCode: 'example', safemode: 'on' },
    });
  });
  it('rejects a missing model instead of widening the write scope', async () => {
    const fetch = mockResponses(templates('off'), quotas);
    await expect(
      new BenefitService(createApiClient()).change('on', ['unknown'], false, true),
    ).rejects.toThrow(/No changes/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('rejects a repeated page', async () => {
    mockResponses(
      { Data: [instance], CurrentPage: 1, TotalCount: 2 },
      { Data: [instance], CurrentPage: 2, TotalCount: 2 },
    );
    const result = await invoke('coupon');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Repeated');
  });
});
