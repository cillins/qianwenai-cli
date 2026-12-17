import { describe, it, expect, vi } from 'vitest';
import type { ApiClient } from '../../src/api/api-client.js';
import { parseReport, billingReport } from '../../src/services/billing-report.js';

const now = new Date('2026-10-31T16:00:00.000Z');
function mock(...replies: unknown[]) {
  const callFlatApi = vi
    .fn()
    .mockResolvedValueOnce({ Success: true, Data: { SellerInfoDto: { Nbid: 'id' } } });
  for (const data of replies) callFlatApi.mockResolvedValueOnce(data);
  return { callFlatApi };
}

describe('Billing reports', () => {
  it('selects Shanghai day and month boundaries', () => {
    expect(parseReport('payg-breakdown', { granularity: 'day' }, now)).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-01',
    });
    expect(parseReport('overview', {}, now)).toMatchObject({ from: '2026-11', to: '2026-11' });
  });
  it.each([
    {},
    { granularity: 'day', page: '10001' },
    { granularity: 'month', workspaceId: 'id' },
    { granularity: 'month', from: '2025-11' },
    { granularity: 'day', from: '2026-10-02' },
    { granularity: 'day', apiKeyId: ['sk-secret'] },
    { listFilterValues: 'model', service: ['a'] },
  ])('rejects invalid combinations %o', (opts) => {
    expect(() => parseReport('payg-breakdown', opts, now)).toThrow();
  });
  it('aggregates different currencies separately and preserves an unknown amount', async () => {
    const client = mock({
      Data: {
        RepaymentInfoList: [
          { Currency: 'CNY', CanWriteoffAmount: '0.1' },
          { Currency: 'CNY', CanWriteoffAmount: '0.2' },
          { Currency: 'USD', CanWriteoffAmount: null },
        ],
      },
    });
    expect(await billingReport(client, parseReport('total-due', {}, now))).toEqual({
      balances: [
        { currency: 'CNY', unpaidAmount: '0.30' },
        { currency: 'USD', unpaidAmount: null },
      ],
    });
  });
  it('loads three charge scopes and respects the authoritative total', async () => {
    const data = (n: string) => ({
      Data: [{ BillingCycle: '202611', Currency: 'CNY', TotalPricePostTaxFee: n }],
    });
    const client = mock(data('101.50'), data('100'), data('1.5'));
    const result = await billingReport(client, parseReport('overview', {}, now));
    expect(result).toMatchObject({
      cycles: [
        {
          billingMonth: '2026-11',
          currency: 'CNY',
          totalAmount: '101.50',
          paygAmount: '100.00',
          subscriptionAmount: '1.50',
        },
      ],
    });
    expect(client.callFlatApi.mock.calls[1][0].params).toEqual({
      Nbid: 'id',
      StartBillingCycle: '202611',
      EndBillingCycle: '202611',
      ChargeType: '',
    });
  });
  it('resolves service names and groups monthly results before slicing', async () => {
    const client = mock(
      { Data: [{ Code: 'svc', Name: 'My Service' }] },
      {
        TotalCount: 3,
        Data: ['A', 'A', 'B'].map((BaseModel, i) => ({
          HashKey: String(i),
          CommodityCode: 'svc',
          BillingMonth: '2026-11',
          Currency: 'CNY',
          BaseModel,
          RequireAmount: '0.125',
        })),
      },
    );
    const result = await billingReport(
      client,
      parseReport(
        'payg-breakdown',
        { granularity: 'month', service: ['my service'], pageSize: '1' },
        now,
      ),
    );
    expect(result).toMatchObject({
      items: [{ model: 'A', payableAmount: '0.25' }],
      pagination: { totalCount: 2, hasMore: true },
    });
    expect(client.callFlatApi.mock.calls[2][0].params).toMatchObject({
      CommodityCodes: ['svc'],
      Granularity: 'MONTHLY',
    });
  });
  it('fails closed on incomplete bill groups', async () => {
    const client = mock({ TotalCount: 1, Data: [] }) as ApiClient;
    await expect(
      billingReport(client, parseReport('payg-breakdown', { granularity: 'month' }, now)),
    ).rejects.toThrow('Incomplete');
  });
});
