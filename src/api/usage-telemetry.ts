import { isSuccessRet } from './adapters/gateway-adapter.js';
import { GatewayBusinessError, GatewayShapeError } from './request-adapter.js';

export const usagePrefix = 'zeldaEasy.bailian-telemetry.platform-model.';
const actions = [
  'listModelLogs',
  'getModelStatistic',
  'listModelStatisticData',
  'getModelMonitorDataWithOss',
];
const endpoints = new Set(actions.map((name) => usagePrefix + name));

function checked(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GatewayShapeError('Invalid usage telemetry response');
  }
  const record = value as Record<string, unknown>;
  if (record.success === false) {
    throw new GatewayBusinessError(
      String(record.code ?? 'QueryFailed'),
      String(record.message ?? 'Usage query failed.'),
    );
  }
  return record;
}

// Telemetry can omit the DataV2 wrapper and the inner data field. Do not
// apply these relaxed shape rules to unrelated gateway calls.
export function unwrapUsageTelemetry(raw: unknown, api: string): unknown {
  if (!endpoints.has(api)) throw new GatewayShapeError('Unsupported usage telemetry API');
  const envelope = checked(raw);
  if (envelope.successResponse !== true && envelope.code !== '200') {
    throw new GatewayBusinessError(String(envelope.code ?? ''), 'Usage gateway query failed.');
  }
  const data = checked(envelope.data);
  const inner = data.DataV2 === undefined ? data : checked(data.DataV2);
  if (inner.api !== undefined && inner.api !== api) {
    throw new GatewayShapeError('Unexpected usage telemetry response API');
  }
  if (Array.isArray(inner.ret) && inner.ret.some((item) => !isSuccessRet(item))) {
    throw new GatewayBusinessError('QueryFailed', 'Usage gateway rejected this query.');
  }
  const business = checked(inner.data);
  return business.data === undefined ? business : checked(business.data);
}
