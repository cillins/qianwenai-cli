import type { ApiClient } from '../api/api-client.js';
import { CliError } from '../utils/errors.js';
import { DecimalAmount } from '../utils/decimal-amount.js';

const scope = {
  model: [
    'sfm_inference_public_cn',
    'sfm_inferenceOmni_public_cn',
    'sfm_inferenceQwenAudio_public_cn',
    'sfm_inferenceFunAudio_public_cn',
    'sfm_inferenceWan_public_cn',
    'sfm_inferenceDomain_public_cn',
    'sfm_inferenceVector_public_cn',
    'sfm_inferenceThirdParty_public_cn',
    'sfm_inferenceHH_public_cn',
  ],
  agent: [
    'agent_managedagent_public_cn',
    'sfm_ragserviceinstance_public_cn',
    'agent_memory_public_cn',
    'agent_automodel_public_cn',
    'sfm_plugin_public_cn',
  ],
};

export const couponStatus = {
  active: 'AVAILABLE',
  'fully-redeemed': 'EXHAUSTED',
  expired: 'EXPIRED',
  voided: 'ABANDONED',
};
export const couponType = { voucher: 'VOUCHER', 'full-reduction': 'CERTAIN', discount: 'DISCOUNT' };
export type State = 'on' | 'off';
type Row = Record<string, unknown>;

function failure(message: string): never {
  throw new CliError({ code: 'BENEFIT_ERROR', message, exitCode: 1 });
}
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    failure('Invalid benefit response.');
  return value as Row;
}
function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function capacity(input: unknown) {
  if (!input) return null;
  const raw = row(input);
  try {
    return { value: DecimalAmount.fromApi(raw.BaseValue), unit: str(raw.BaseUnit) };
  } catch {
    return null;
  }
}
function instance(item: Row, kind: keyof typeof scope) {
  const template = row(item.Template);
  const status =
    item.Status === 'valid'
      ? kind === 'model'
        ? 'eligible'
        : 'active'
      : item.Status === 'expire'
        ? 'expired'
        : item.Status === 'exhaust'
          ? 'exhausted'
          : null;
  return {
    instanceName: str(item.InstanceName),
    templateCode: str(template.Code),
    modelCode: str(template.Name),
    rawStatus: item.Status,
    status,
    startTime: item.StartTime,
    endTime: item.EndTime,
    initCapacity: item.InitCapacity,
    currCapacity: item.CurrCapacity,
  };
}
type Instance = ReturnType<typeof instance>;

function summarize(instances: Instance[]) {
  let total = DecimalAmount.parse('0'),
    remaining = DecimalAmount.parse('0');
  let unit: string | null = null,
    compatible = instances.length > 0,
    lowBalance = compatible;
  let lastExpiry = 0;
  for (const item of instances) {
    const initial = capacity(item.initCapacity),
      current = capacity(item.currCapacity);
    if (item.rawStatus === 'valid' && item.endTime) {
      const ms = new Date(item.endTime as string | number).getTime();
      if (Number.isFinite(ms)) lastExpiry = Math.max(ms, lastExpiry);
    }
    if (
      !initial ||
      !current ||
      initial.value.compare(current.value) < 0 ||
      !initial.unit ||
      initial.unit !== current.unit ||
      (unit && initial.unit !== unit)
    ) {
      compatible = false;
      lowBalance = false;
      continue;
    }
    unit = initial.unit;
    total = total.add(initial.value);
    remaining = remaining.add(current.value);
    const v = current.value;
    if (v.toCanonicalString() === '0' || v.add(v).add(v).add(v).add(v).compare(initial.value) > 0)
      lowBalance = false;
  }
  const days = Math.ceil((lastExpiry - Date.now()) / 86400000);
  return {
    quota: compatible
      ? {
          total: total.toCanonicalString(),
          remaining: remaining.toCanonicalString(),
          used: total.subtract(remaining).toCanonicalString(),
          unit,
        }
      : null,
    warningFlags: { expiringSoon: days >= 0 && days <= 7, lowBalance },
  };
}

export class BenefitService {
  constructor(private api: ApiClient) {}
  private async request(product: string, action: string, params: Row) {
    const data = row(await this.api.callFlatApi({ product, action, params }));
    if ((data.Success ?? data.success) === false || data.Code === 'USER_FREETIER_PENDING') {
      failure(str(data.Message ?? data.message) ?? `${action} rejected.`);
    }
    return data;
  }

  /** Stop on an inconsistent page, especially before preparing a settings change. */
  private async pages(action: 'DescribeCoupon' | 'DescribeFqInstance', params: Row) {
    const coupons = action === 'DescribeCoupon';
    const size = coupons ? 10 : 80;
    const records: Row[] = [];
    let total: number | undefined;
    const seen = new Set<string>();
    for (let page = 1; page <= 1000; page++) {
      const result = await this.request('BssOpenAPI-V3', action, {
        ...params,
        PageSize: size,
        [coupons ? 'CurrentPage' : 'PageNum']: page,
      });
      const data = result.Data ?? [];
      if (
        !Array.isArray(data) ||
        Number(result.CurrentPage) !== page ||
        !Number.isSafeInteger(result.TotalCount) ||
        Number(result.TotalCount) < 0 ||
        (total !== undefined && result.TotalCount !== total)
      )
        failure(`Invalid ${action} page ${page}.`);
      total = Number(result.TotalCount);
      const fingerprint = JSON.stringify(data);
      if (seen.has(fingerprint)) failure('Repeated benefit page.');
      seen.add(fingerprint);
      records.push(...data.map(row));
      if (records.length === total) return records;
      if (records.length > total || !data.length) break;
    }
    return failure('Incomplete benefit collection. Try again later.');
  }

  async coupons(status: keyof typeof couponStatus, type?: keyof typeof couponType) {
    const records = await this.pages('DescribeCoupon', {
      ProductCode: 'sfm',
      IncludeShare: false,
      Status: couponStatus[status],
      ...(type ? { CouponType: couponType[type] } : {}),
    });
    return records.map((c) => ({
      couponId: c.CouponId == null ? null : String(c.CouponId),
      couponNo: c.CouponNo,
      status:
        Object.keys(couponStatus).find(
          (k) => couponStatus[k as keyof typeof couponStatus] === c.Status,
        ) ?? null,
      type:
        Object.keys(couponType).find(
          (k) => couponType[k as keyof typeof couponType] === c.CouponType,
        ) ?? null,
      amount: c.Amount,
      remainAmount: c.RemainAmount,
      currency: c.Currency,
      startTime: c.StartTime,
      endTime: c.EndTime,
    }));
  }

  async quotas(kind: keyof typeof scope) {
    const result = await this.request('freetier', 'ListBailianFreetier', {
      CommodityList: scope[kind],
    });
    const templates = result.Data ?? result.data;
    if ((result.Success ?? result.success) !== true || !Array.isArray(templates))
      failure('Invalid template list.');
    const groups = new Map<string, { template: Row; instances: Instance[] }>();
    for (const raw of templates) {
      const template = row(raw);
      const code = str(template.TemplateCode);
      if (!code || groups.has(code)) failure('Invalid or duplicate quota template.');
      groups.set(code, { template, instances: [] });
    }
    const codes = [...groups.keys()];
    for (let i = 0; i < codes.length; i += 40) {
      const batch = codes.slice(i, i + 40);
      const rows = await this.pages('DescribeFqInstance', { TemplateCodes: batch });
      for (const raw of rows) {
        const item = instance(raw, kind);
        if (!item.templateCode || !batch.includes(item.templateCode))
          failure('Unexpected quota template.');
        groups.get(item.templateCode)!.instances.push(item);
      }
    }
    return [...groups]
      .filter(([, g]) => g.instances.length)
      .map(([templateCode, { template, instances }]) => {
        const names = new Set(instances.map((v) => v.modelCode));
        const modelCode = names.size === 1 ? instances[0].modelCode : null;
        const status =
          template.Safemode === 'on' || template.Safemode === 'off' ? template.Safemode : null;
        return {
          templateCode,
          modelCode,
          name: str(template.TemplateName) ?? modelCode,
          status,
          canSwitch:
            template.SupportSafe === true &&
            !!status &&
            (status === 'on' || instances.some((i) => i.rawStatus === 'valid')),
          ...summarize(instances),
          instances,
        };
      });
  }

  /** Only write the scope that the user explicitly selected. Never retry a mutation. */
  async change(state: State, models: string[], all: boolean, single: boolean) {
    if (!all && !models.length) failure('Empty target list.');
    const before = await this.quotas('model');
    const selected = before.filter((q) => all || (q.modelCode && models.includes(q.modelCode)));
    if (!all && models.some((m) => !selected.some((q) => q.modelCode === m)))
      failure('Unknown model or no identifiable quota. No changes submitted.');
    const pending = selected.filter((q) => q.status !== state);
    if (!all && pending.some((q) => !q.canSwitch))
      failure('Some models cannot switch. No changes submitted.');
    if (!all && !pending.length) return { outcome: 'unchanged', state, models };
    const codes = pending.map((q) => q.templateCode);
    const batch = all || !single || codes.length > 1;
    const result = await this.request(
      'freetier',
      batch ? 'BatchSwitchSafemode' : 'SwitchSafemode',
      batch
        ? {
            Safemode: state,
            ...(all ? { CommodityCodeList: scope.model } : { TemplateCodeList: codes }),
          }
        : { templateCode: codes[0], safemode: state },
    );
    const data = result.Data ?? result.data;
    if (
      data === false ||
      ((result.Success ?? result.success) !== true && data !== true && !Array.isArray(data))
    ) {
      failure('Change not confirmed. Check status before trying again.');
    }
    const after = await this.quotas('model');
    const observed = selected.map((q) => ({
      model: q.modelCode,
      templateCode: q.templateCode,
      before: q.status,
      after: after.find((r) => r.templateCode === q.templateCode)?.status ?? null,
    }));
    const verified = observed.length > 0 && observed.every((i) => i.after === state);
    return {
      outcome: verified && !all ? 'verified' : 'unverified',
      state,
      all,
      models,
      items: observed,
      serverResult: data,
    };
  }
}
