import type { ApiClient } from '../api/api-client.js';
import { sumAmountStrings, toDecimalString } from '../utils/amount.js';
import { CliError } from '../utils/errors.js';

type Row = Record<string, unknown>;
export type Report = 'overview' | 'total-due' | 'payg-breakdown';
type Options = {
  from?: string;
  to?: string;
  chargeType?: string;
  granularity?: string;
  service?: string[];
  model?: string;
  apiKeyId?: string[];
  workspaceId?: string;
  feeType?: string[];
  productionStep?: string[];
  page?: string;
  pageSize?: string;
  listFilterValues?: string;
};

const dimensions = new Map([
  ['service', 'COMMODITY_CODE'],
  ['model', 'BASE_MODEL'],
  ['api-key', 'API_KEY_ID'],
  ['production-step', 'MAAS_TYPE'],
  ['fee-type', 'LINE_ITEM_CATEGORY'],
]);

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
}

function malformed(message = 'Invalid or incomplete billing data.'): never {
  throw new CliError({ code: 'BILLING_RESPONSE_INVALID', message, exitCode: 1 });
}

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) malformed();
  return value as Row;
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) malformed();
  return value.map(record);
}

function label(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// Keep decimal amounts exact. Missing and malformed values must never become zero.
function money(value: unknown) {
  const decimal =
    typeof value === 'number' && Number.isFinite(value) ? toDecimalString(value) : label(value);
  if (!decimal || !/^-?\d+(\.\d{1,12})?$/.test(decimal)) return null;
  const [whole, fraction = ''] = sumAmountStrings([decimal]).split('.');
  return whole + '.' + fraction.padEnd(2, '0');
}

function total(amounts: (string | null)[]) {
  return amounts.includes(null) ? null : money(sumAmountStrings(amounts as string[]));
}

function integer(raw: string, max: number, option: string) {
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max)
    invalid(option + ' must be an integer between 1 and ' + max);
  return Number(raw);
}

function monthAfter(month: string, offset: number) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function parseReport(report: Report, opts: Options, now = new Date()) {
  if (report === 'total-due') return { mode: 'due' } as const;
  if (opts.listFilterValues !== undefined) {
    const field = dimensions.get(opts.listFilterValues);
    if (!field || Object.keys(opts).some((k) => !['listFilterValues', 'format'].includes(k))) {
      invalid(
        'Use --list-filter-values alone with service, model, api-key, production-step or fee-type.',
      );
    }
    return { mode: 'filter', field } as const;
  }
  const today = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const earliestDay = new Date(Date.parse(today) - 29 * 86400_000).toISOString().slice(0, 10);
  const day = opts.granularity === 'day';
  const from = opts.from ?? (day ? (opts.to === undefined ? month + '-01' : earliestDay) : month);
  const to = opts.to ?? (day ? today : month);
  const earliest =
    report === 'overview'
      ? '2025-04'
      : day
        ? [month + '-01', earliestDay].sort()[0]
        : monthAfter(month, -11);
  const latest = day ? today : month;
  for (const date of [from, to]) {
    const ymd = day ? date : date + '-01';
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(ymd) ||
      !Number.isFinite(Date.parse(ymd)) ||
      new Date(ymd).toISOString().slice(0, 10) !== ymd ||
      date < earliest ||
      date > latest
    ) {
      invalid('Use dates from ' + earliest + ' to ' + latest + ' (Asia/Shanghai).');
    }
  }
  if (from > to) invalid('--from must not be later than --to.');
  if (report === 'overview') {
    const chargeType = opts.chargeType ?? 'all';
    if (!['all', 'payg', 'subscription'].includes(chargeType)) invalid('Invalid --charge-type.');
    return { mode: 'overview', from, to, chargeType } as const;
  }
  if (!day && opts.granularity !== 'month') invalid('--granularity must be month or day.');
  if (
    !day &&
    [opts.apiKeyId, opts.workspaceId, opts.productionStep, opts.feeType].some(
      (v) => v !== undefined,
    )
  )
    invalid(
      '--api-key-id, --workspace-id, --production-step and --fee-type require --granularity day.',
    );
  if (opts.apiKeyId?.some((id) => /^sk-/i.test(id.trim())))
    invalid('Pass the API key ID instead of its secret.');
  const values = [
    opts.model,
    opts.workspaceId,
    ...(opts.service ?? []),
    ...(opts.apiKeyId ?? []),
    ...(opts.productionStep ?? []),
    ...(opts.feeType ?? []),
  ];
  if (values.some((v) => v !== undefined && (!v || v.trim() !== v)))
    invalid('Filters must be non-empty without surrounding whitespace.');
  return {
    mode: 'payg',
    from,
    to,
    day,
    opts,
    page: integer(opts.page ?? '1', 10000, '--page'),
    pageSize: integer(opts.pageSize ?? '20', 100, '--page-size'),
  } as const;
}

type Query = ReturnType<typeof parseReport>;
type Request = (action: string, params?: Row) => Promise<Row>;

async function overview(call: Request, query: Extract<Query, { mode: 'overview' }>) {
  const { from, to, chargeType } = query;
  const scopes = [
    ['all', '', 'totalAmount'],
    ['payg', 'postpaid', 'paygAmount'],
    ['subscription', 'prepaid', 'subscriptionAmount'],
  ].filter(([name]) => chargeType === 'all' || chargeType === name);
  const results = await Promise.allSettled(
    scopes.map(async ([, ChargeType]) => {
      const result = await call('ListSettleBillTotalSummary', {
        StartBillingCycle: from.replace('-', ''),
        EndBillingCycle: to.replace('-', ''),
        ChargeType,
      });
      return rows(result.Data);
    }),
  );
  if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
  const diagnostics: string[] = [];
  const cycles = new Map<
    string,
    { billingMonth: string; currency: string } & Record<string, string | null>
  >();
  results.forEach((result, index) => {
    const field = scopes[index][2];
    if (result.status === 'rejected') {
      diagnostics.push(field + ' unavailable');
      return;
    }
    const seen = new Set<string>();
    for (const row of result.value) {
      const billingMonth = String(row.BillingCycle).replace(/^(\d{4})(\d{2})$/, '$1-$2');
      const currency = label(row.Currency);
      if (
        !currency ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(billingMonth) ||
        billingMonth < from ||
        billingMonth > to
      )
        malformed();
      const key = billingMonth + '/' + currency;
      const item: { billingMonth: string; currency: string } & Record<string, string | null> =
        cycles.get(key) ?? {
          billingMonth,
          currency,
          paygAmount: null,
          subscriptionAmount: null,
          totalAmount: null,
        };
      const amount = money(row.TotalPricePostTaxFee);
      item[field] = seen.has(key) && item[field] !== amount ? null : amount;
      if (item[field] === null) diagnostics.push(key + ' ' + field + ' unavailable');
      cycles.set(key, item);
      seen.add(key);
    }
  });
  return {
    period: { from, to },
    cycles: [...cycles.values()].sort(
      (a, b) =>
        b.billingMonth.localeCompare(a.billingMonth) || a.currency.localeCompare(b.currency),
    ),
    ...(diagnostics.length ? { diagnostics } : {}),
  };
}

async function filterValues(call: Request, field: string) {
  const result = await call('MaasConsumeSummaryDimensionValues', {
    DimField: field,
    ChargeTypes: ['postpaid'],
  });
  return rows(result.Data)
    .map((r) => {
      const code = label(r.Value ?? r.Code) ?? malformed();
      return {
        code: field === 'LINE_ITEM_CATEGORY' && code === 'Usage_UsageView' ? 'Usage' : code,
        name: label(r.Name) ?? code,
        raw: code,
      };
    })
    .filter((v) => v.code !== 'DIMENSION_FILTER_NULL_VALUE');
}

// A batch can return up to five pages of keys. Verify the full set before summing.
async function collect(call: Request, params: Row) {
  const found = new Map<string, Row>();
  const tokens = new Set<string>();
  let token: string | null = null;
  let count: number | undefined;
  async function page(CurrentPage: number, keys?: string[]) {
    const result = await call('MaasListConsumeSummary', {
      ...params,
      CurrentPage,
      MaxResults: 100,
      ...(token ? { NextBatchToken: token } : {}),
      ...(keys ? { PrimaryKeys: keys } : {}),
    });
    if (
      typeof result.TotalCount !== 'number' ||
      !Number.isSafeInteger(result.TotalCount) ||
      result.TotalCount < 0 ||
      result.TotalCount > 100000 ||
      (count !== undefined && count !== result.TotalCount)
    )
      malformed('Unstable or excessive bill size. Narrow the filters and retry.');
    count = result.TotalCount;
    const data = rows(result.Data);
    if (data.length > 100 || (keys && keys.length !== data.length)) malformed();
    for (const item of data) {
      const key =
        label(item.HashKey) ?? label(item.OtsKey) ?? malformed('Missing bill item identity.');
      if (found.has(key)) malformed('Duplicate bill item.');
      found.set(key, item);
    }
    return result;
  }
  for (let first = 1; ; first += 5) {
    const batch = await page(first);
    const keys = batch.PrimaryKeys ?? [];
    if (!Array.isArray(keys) || keys.length > 500 || keys.some((k) => !label(k))) malformed();
    for (let i = 100; i < keys.length; i += 100)
      await page(first + i / 100, keys.slice(i, i + 100));
    token = label(batch.NextBatchToken);
    if (!token) break;
    if (tokens.has(token) || !keys.length || found.size >= (count ?? 0)) malformed();
    tokens.add(token);
  }
  if (found.size !== count) malformed('Incomplete bill data. Narrow the filters and retry.');
  return [...found.values()];
}

async function payg(call: Request, query: Extract<Query, { mode: 'payg' }>) {
  const { day, opts, from, to, page, pageSize } = query;
  const params: Row = { ChargeTypes: ['postpaid'], Console: true };
  for (const [field, values, key] of [
    ['COMMODITY_CODE', opts.service, 'CommodityCodes'],
    ['BASE_MODEL', opts.model ? [opts.model] : undefined, 'BaseModels'],
    ['LINE_ITEM_CATEGORY', opts.feeType, 'LineItemCategories'],
    ['MAAS_TYPE', opts.productionStep, 'MaasTypes'],
  ] as const) {
    if (!values) continue;
    const available = await filterValues(call, field);
    const resolved = values.map((value) => {
      const exact = available.find((v) => v.raw === value || v.code === value);
      if (exact) return exact.raw;
      const matches =
        field === 'COMMODITY_CODE'
          ? available.filter((v) => v.name.toLowerCase() === value.toLowerCase())
          : [];
      if (matches.length !== 1)
        invalid('Unavailable or ambiguous filter. Check --list-filter-values.');
      return matches[0].raw;
    });
    params[key] = [...new Set(resolved)];
  }
  if (opts.service) params.CommodityCodeFilter = 'IN';
  if (opts.apiKeyId) params.ApiKeyIds = opts.apiKeyId;
  if (opts.workspaceId) params.WorkSpaceIds = [opts.workspaceId];
  const items: Row[] = [];
  if (day) {
    const daily = await collect(call, {
      ...params,
      Granularity: 'DAILY',
      StartBillingDate: from,
      EndBillingDate: to,
      SortName: 'BillingDate',
      SortOrder: 'DESC',
    });
    for (const r of daily) {
      if (!label(r.BillingDate) || String(r.BillingDate) < from || String(r.BillingDate) > to)
        malformed();
      items.push({
        billItemId: r.HashKey ?? r.OtsKey,
        billingMonth: r.BillingMonth,
        billDate: r.BillingDate,
        serviceName: r.CommodityName ?? r.ProductName ?? r.CommodityCode,
        model: r.ModelName ?? r.BaseModel,
        tokenType: r.MaasTokenType,
        usageQuantity: r.BillQuantity,
        usageUnit: r.StepQuantityUnit,
        workspaceName: r.WorkSpaceName,
        workspaceId: r.WorkSpaceId,
        apiKeyId: r.ApiKeyId,
        apiKeyDescription: r.ApiKeyDescription,
        feeType: r.LineItemCategory,
        feeTypeName: r.LineItemCategoryName,
        contextLength: r.MaasContextLength,
        thinkingEnable: r.MaasThinkingMode,
        inferenceType: r.MaasInferenceType,
        productionSteps: r.MaasTypeName,
        productionStepCode: r.MaasType,
        region: r.RegionName,
        currency: r.Currency,
        usageType: r.BillingItemName ?? r.BillingItemCode,
        taskOrLibraryId: r.JobId,
        taskOrLibraryName: r.JobName,
        duration: r.ChargeDuration,
        durationUnit: r.ChargeDurationUnit,
        listPrice: money(r.ListPrice),
        subscriptionDeduction: money(r.SavingPlanDeductListPrice),
        discountAmount: money(r.PromotionAmount),
        couponAmount: money(r.CouponAmount),
        payableAmount: money(r.RequireAmount),
      });
    }
  } else {
    for (let month = to; month >= from; month = monthAfter(month, -1)) {
      const groups = new Map<string, { info: Row; amounts: (string | null)[] }>();
      const monthly = await collect(call, {
        ...params,
        Granularity: 'MONTHLY',
        BillingMonth: month,
      });
      for (const r of monthly) {
        const code = label(r.CommodityCode) ?? label(r.ProductCode);
        const currency = label(r.Currency);
        if (!code || !currency || r.BillingMonth !== month) malformed();
        const model = label(r.BaseModel);
        const key = JSON.stringify([code, currency, model]);
        const serviceName = label(r.CommodityName) ?? label(r.ProductName) ?? code;
        const group = groups.get(key) ?? {
          info: {
            billingMonth: month,
            serviceName,
            serviceDisplayName: serviceName,
            model,
            currency,
          },
          amounts: [] as (string | null)[],
        };
        group.amounts.push(money(r.RequireAmount));
        groups.set(key, group);
      }
      for (const group of groups.values())
        items.push({ ...group.info, payableAmount: total(group.amounts) });
    }
  }
  return {
    period: { from, to },
    items: items.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      pageSize,
      totalCount: items.length,
      hasMore: page * pageSize < items.length,
    },
    collectionCompleteness: 'complete',
  };
}

export async function billingReport(client: Pick<ApiClient, 'callFlatApi'>, query: Query) {
  const signal = AbortSignal.timeout(60000);
  const identity = await client.callFlatApi<{
    Success: boolean;
    Data?: { SellerInfoDto?: { Nbid?: unknown } };
  }>({ product: 'ea-service', action: 'LoadHumanInfo', params: {}, signal });
  const id = identity?.Data?.SellerInfoDto?.Nbid;
  if (
    !identity?.Success ||
    !(label(id) || (typeof id === 'number' && Number.isSafeInteger(id) && id > 0))
  )
    malformed('Billing identity unavailable.');
  const call: Request = async (action, params = {}) => {
    const response = record(
      await client.callFlatApi({
        product: 'BssOpenAPI-V3',
        action,
        params: { ...params, Nbid: String(id).trim() },
        signal,
      }),
    );
    if (response.Code === 'OPENAPI_NO_DATA')
      return {
        Data: action === 'QueryRepaymentInfo' ? { RepaymentInfoList: [] } : [],
        TotalCount: 0,
      };
    if (
      response.Success === false ||
      response.success === false ||
      (response.Code != null && String(response.Code) !== '200')
    )
      malformed();
    return response;
  };
  if (query.mode === 'overview') return overview(call, query);
  if (query.mode === 'filter')
    return {
      items: (await filterValues(call, query.field)).map(({ code, name }) => ({ code, name })),
    };
  if (query.mode === 'payg') return payg(call, query);
  const result = await call('QueryRepaymentInfo');
  const groups = new Map<string, (string | null)[]>();
  for (const r of rows(record(result.Data).RepaymentInfoList)) {
    const currency = label(r.Currency) ?? malformed('Unpaid amount has no currency.');
    const amounts = groups.get(currency) ?? [];
    amounts.push(money(r.CanWriteoffAmount));
    groups.set(currency, amounts);
  }
  return {
    balances: [...groups].map(([currency, amounts]) => ({
      currency,
      unpaidAmount: total(amounts),
    })),
  };
}
