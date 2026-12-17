import type { ApiClient } from '../api/api-client.js';
import { API_TOKENPLAN_SOLO_ADDONS } from '../types/api-routes.js';
import { site } from '../site.js';
import { CliError } from '../utils/errors.js';

type Options = {
  edition?: string;
  status?: string;
  page?: string;
  pageSize?: string;
  addonId?: string;
};
type Row = Record<string, unknown>;
const statusCodes = new Map([
  ['active', ['NORMAL', 'LIMIT']],
  ['expired', ['RELEASE', 'STOP']],
  ['refunded', ['REFUNDED']],
]);
const soloCode = 'sfm_tokenplansoloaddon_public_cn';
export function parseAddonQuery(opts: Options) {
  const { edition, addonId, status = 'active' } = opts;
  const page = Number(opts.page ?? 1),
    pageSize = Number(opts.pageSize ?? 10);
  if (
    (edition !== 'individual' && edition !== 'team') ||
    (status !== 'all' &&
      (!statusCodes.has(status) || (edition === 'individual' && status !== 'active'))) ||
    (addonId !== undefined && (!addonId.trim() || addonId !== addonId.trim())) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 10000 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  ) {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message:
        'Specify --edition individual|team and valid add-on filters. Individual plans only support active or all.',
      exitCode: 4,
    });
  }
  return { edition, status, addonId, page, pageSize };
}

function malformed(): never {
  throw new CliError({
    code: 'PROTOCOL_ERROR',
    message: 'Could not verify the Token Plan add-on list.',
    exitCode: 4,
  });
}

export function isoTime(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
  const date = new Date(Number(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseAddon(row: Row, solo: boolean, code: string) {
  if (
    !row ||
    typeof row !== 'object' ||
    [row.ProductCode, row.CommodityCode, row.commodityCode].some((v) => v != null && v !== code)
  )
    malformed();
  const addonId = solo ? row.orderId : row.InstanceCode;
  if (typeof addonId !== 'string' || !addonId.trim()) malformed();
  const equity = Array.isArray(row.EquityList)
    ? row.EquityList.find((item) => item?.EquityType === 'CREDITS')
    : undefined;
  const status = solo
    ? row.status === 'ACTIVE'
      ? 'active'
      : 'unknown'
    : row.Status === 'CREATING'
      ? 'active'
      : ([...statusCodes].find(([, codes]) => codes.includes(String(row.Status)))?.[0] ??
        'unknown');
  function credits(value: unknown) {
    return /^\d+(\.\d+)?$/.test(String(value)) ? String(value) : null;
  }
  const totalCredits = credits(solo ? row.totalCredits : equity?.CycleTotalValue);
  const remainingCredits = credits(solo ? row.remainingCredits : equity?.CycleSurplusValue);
  const remainingPct =
    Number(totalCredits) > 0 && remainingCredits !== null
      ? (Number(remainingCredits) / Number(totalCredits)) * 100
      : null;
  return {
    addonId,
    status,
    startAt: isoTime(solo ? row.startTime : equity?.CycleStartTime),
    endAt: isoTime(solo ? row.endTime : equity?.CycleEndTime),
    totalCredits,
    remainingCredits,
    remainingPct,
  };
}

export async function listAddons(api: ApiClient, query: ReturnType<typeof parseAddonQuery>) {
  const { edition, status, page, pageSize, addonId } = query;
  const solo = edition === 'individual';
  const commodityCode = solo ? soloCode : site.features.tokenPlanCommodityCodes.addon;
  const signal = AbortSignal.timeout(30000);
  const seen = new Set<string>();
  const matched: ReturnType<typeof parseAddon>[] = [];
  let expected: number | undefined;
  // Apply exact short-ID matching before slicing pages, including for the personal endpoint.
  for (let p = 1; p <= 100; p++) {
    const size = 100;
    const result = solo
      ? await api.callCsDataApi({
          api: API_TOKENPLAN_SOLO_ADDONS,
          signal,
          data: { commodityCode, status: ['ACTIVE'], pageNum: p, pageSize: size },
          parse: (raw) => {
            const body = raw as {
              success: boolean;
              code: string;
              data: { items: Row[]; total: number; pageNum: number };
            };
            if (!body?.success || body.code !== 'SUCCESS' || body.data?.pageNum !== p) malformed();
            return { items: body.data.items, total: body.data.total };
          },
        })
      : await api
          .callFlatApi<{ Success: boolean; Data: { Items: Row[]; Total: number; PageNo: number } }>(
            {
              product: 'ModelStudio',
              action: 'PageQuerySubscriptionPackDetail',
              signal,
              params: {
                PageNo: p,
                PageSize: size,
                SortType: 'GMT_MODIFIED_DESC',
                ...(status === 'all'
                  ? {}
                  : { statusListStr: JSON.stringify(statusCodes.get(status)) }),
              },
            },
          )
          .then((raw) => {
            if (raw?.Success !== true || raw.Data?.PageNo !== p) malformed();
            return { items: raw.Data.Items, total: raw.Data.Total };
          });
    if (
      !Array.isArray(result.items) ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0 ||
      result.items.length > size ||
      (expected !== undefined && expected !== result.total)
    )
      malformed();
    expected = result.total;
    for (const row of result.items) {
      const item = parseAddon(row, solo, commodityCode);
      if (seen.has(item.addonId)) malformed();
      seen.add(item.addonId);
      if (
        (!addonId || item.addonId === addonId || item.addonId === commodityCode + '-' + addonId) &&
        (status === 'all' || status === item.status)
      )
        matched.push(item);
    }
    if (seen.size === expected) break;
    if (result.items.length === 0 || seen.size > expected) malformed();
  }
  if (seen.size !== expected) malformed();
  return {
    edition,
    status,
    items: matched.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      pageSize,
      totalCount: matched.length,
      hasMore: page * pageSize < matched.length,
    },
  };
}
