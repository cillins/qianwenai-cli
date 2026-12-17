import { ensureAuthenticated } from '../../auth/credentials.js';
import { outputJSON } from '../../output/format.js';
import { createServices } from '../../services/index.js';
import type { ResolvedFormat } from '../../types/config.js';
import { invalidArgError } from '../../utils/errors.js';
import { resolveDateRange } from '../../utils/date.js';
import { getWorkspaceUsage, type WorkspaceUsageQuery } from '../../services/usage-telemetry.js';

type Action = WorkspaceUsageQuery['action'];
type Options = Record<string, unknown>;
const HOUR = 3_600_000;
const DAY = HOUR * 24;

// Keep the existing billing-backed output for all original date-based commands.
export function useWorkspaceUsage(action: Action, opts: Options): boolean {
  return (
    opts.workspace !== undefined ||
    /^\d+h$/.test(String(opts.period)) ||
    [opts.from, opts.to].some((value) => typeof value === 'string' && value.includes('T')) ||
    ['minute', 'hour'].includes(String(opts.granularity)) ||
    (action === 'payg' &&
      ['model', 'sortField', 'sortOrder', 'page', 'pageSize'].some(
        (key) => opts[key] !== undefined,
      ))
  );
}

function parseBoundary(value: string, end: boolean): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(value + 'T00:00:00');
    if (end) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return Date.parse(value);
}

function range(opts: Options) {
  let endTime = Date.now();
  let startTime: number;
  const period = String(opts.period ?? 'week');
  if (
    Number(opts.from !== undefined || opts.to !== undefined) +
      Number(opts.period !== undefined) +
      Number(opts.days !== undefined) >
    1
  ) {
    throw invalidArgError('Choose one of --period, --days, or --from with --to.');
  }
  if (opts.from !== undefined || opts.to !== undefined) {
    if (!opts.from || !opts.to)
      throw invalidArgError('Workspace usage requires both --from and --to.');
    startTime = parseBoundary(String(opts.from), false);
    endTime = parseBoundary(String(opts.to), true);
  } else if (/^(1|3|6|24)h$/.test(period)) {
    startTime = endTime - Number(period.slice(0, -1)) * HOUR;
  } else {
    const days = opts.days === undefined ? undefined : Number(opts.days);
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 14))
      throw invalidArgError('--days must be an integer from 1 to 14.');
    if (!['today', 'yesterday', 'week'].includes(period)) {
      throw invalidArgError('Workspace presets are 1h, 3h, 6h, 24h, today, yesterday and week.');
    }
    const dates = resolveDateRange({ period, days });
    startTime = parseBoundary(dates.from, false);
    endTime = Math.min(endTime, parseBoundary(dates.to, true));
  }
  const span = endTime - startTime;
  if (!Number.isFinite(span) || span <= 0 || span > 14 * DAY) {
    throw invalidArgError('Workspace usage requires an ordered range of up to 14 days.');
  }
  return { startTime, endTime };
}

export function workspaceQuery(action: Action, options: Options): WorkspaceUsageQuery {
  const { startTime, endTime } = range(options);
  const span = endTime - startTime;
  const page = Number(options.page ?? 1);
  const pageSize = Number(options.pageSize ?? 20);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    ![10, 20, 50].includes(pageSize) ||
    !Number.isSafeInteger(page * pageSize)
  ) {
    throw invalidArgError('Use a positive --page and a --page-size of 10, 20 or 50.');
  }
  const sortField = String(options.sortField ?? 'callCount');
  const sortOrder = String(options.sortOrder ?? 'desc');
  if (
    !['callCount', 'callSuccessCount'].includes(sortField) ||
    !['asc', 'desc', 'none'].includes(sortOrder)
  ) {
    throw invalidArgError(
      'Use --sort-field callCount|callSuccessCount and --sort-order asc|desc|none.',
    );
  }
  const ids = Array.isArray(options.model)
    ? options.model
    : options.model === undefined
      ? []
      : [options.model];
  const models = [...new Set(ids.map((id) => String(id).trim()))];
  if (models.includes('')) throw invalidArgError('Specify a non-empty model ID.');
  const granularity = String(
    options.granularity ?? (span < 6 * HOUR ? 'minute' : span <= DAY ? 'hour' : 'day'),
  );
  if (action === 'breakdown') {
    const allowed =
      span <= HOUR
        ? ['minute']
        : span <= DAY
          ? ['minute', 'hour']
          : span <= 7 * DAY
            ? ['hour', 'day']
            : ['day'];
    if (!allowed.includes(granularity))
      throw invalidArgError('Allowed workspace granularity for this range: ' + allowed.join(', '));
  }
  const workspace = typeof options.workspace === 'string' ? options.workspace : undefined;
  return {
    action,
    workspace,
    startTime,
    endTime,
    models,
    page,
    pageSize,
    sortField,
    sortOrder,
    granularity,
  };
}

export async function showWorkspaceUsage(action: Action, options: Options, format: ResolvedFormat) {
  const query = workspaceQuery(action, options);
  await ensureAuthenticated();
  const result = await getWorkspaceUsage(createServices(), query);
  if (format === 'json') return outputJSON(result);
  console.log(
    'Workspace ' + result.scope.id + '  ' + result.period.from + ' → ' + result.period.to,
  );
  const rows = result.rows ?? result.models ?? [];
  for (const row of rows) {
    const label = 'model_id' in row ? row.model_id : row.period.from;
    console.log(
      label +
        '  ' +
        row.usage
          .map((item) => item.metric + '=' + item.value + ' ' + (item.unit ?? ''))
          .join('  '),
    );
  }
  if (result.total) {
    console.log('Total requests  ' + (result.total.request_count ?? '—'));
    for (const item of result.total.usage)
      console.log(item.metric + '  ' + item.value + ' ' + (item.unit ?? ''));
  }
  if (result.token_plan)
    console.log('Token Plan (account snapshot)  ' + JSON.stringify(result.token_plan));
}
