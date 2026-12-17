import type { Command } from 'commander';
import { stripVTControlCharacters } from 'node:util';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { formatTextTable, outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { createApiClient } from '../../api/api-client.js';
import {
  BenefitService,
  couponStatus,
  couponType,
  type State,
} from '../../services/benefit-service.js';
import { confirmPrompt } from '../../utils/confirm.js';
import { handleError, invalidArgError } from '../../utils/errors.js';

type Kind = 'model' | 'agent' | 'status' | 'coupon' | 'set';
interface Options {
  model?: string;
  models?: string[];
  page?: string;
  pageSize?: string;
  status?: string;
  type?: string;
  all?: boolean;
  confirm?: boolean;
}
function positive(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw invalidArgError('Pagination requires a positive integer.');
  return Number(value);
}
function filters(opts: Options, kind: Kind) {
  const count =
    Number(opts.model !== undefined) + Number(opts.models !== undefined) + Number(!!opts.all);
  if (count > 1 || (kind === 'set' && count !== 1))
    throw invalidArgError('Specify exactly one of --model, --models or --all.');
  const models = [
    ...new Set(
      opts.model !== undefined ? [opts.model] : (opts.models ?? []).flatMap((s) => s.split(',')),
    ),
  ];
  if (models.some((m) => !m || /[\s,]/.test(m)))
    throw invalidArgError('Use nonempty model IDs without spaces.');
  const values =
    kind === 'coupon'
      ? Object.keys(couponStatus)
      : [
          kind === 'agent' ? 'active' : 'eligible',
          'expired',
          'exhausted',
          'expiring-soon',
          'low-balance',
        ];
  if (opts.status !== undefined && !values.includes(opts.status))
    throw invalidArgError('Unsupported --status. Expected ' + values.join(', '));
  if (opts.type !== undefined && !Object.hasOwn(couponType, opts.type))
    throw invalidArgError('Unsupported coupon type.');
  return models;
}

function run(kind: Kind) {
  return async function (this: Command, state?: State) {
    const format = resolveFormatFromCommand(this, getEffectiveConfig());
    try {
      const opts = this.opts<Options>();
      if (kind === 'set' || kind === 'status') {
        const parent = this.parent?.parent;
        if (
          parent?.options.some(
            (o) =>
              o.long !== '--format' && parent.getOptionValueSource(o.attributeName()) === 'cli',
          )
        ) {
          throw invalidArgError('Put all selection flags after free-quota-only status or set.');
        }
      }
      const models = filters(opts, kind);
      const page = positive(opts.page, 1),
        size = positive(opts.pageSize, 20);
      if (kind !== 'set' && opts.all && format !== 'json')
        throw invalidArgError('--all requires JSON output.');
      if (kind === 'set' && state !== 'on' && state !== 'off')
        throw invalidArgError('Specify on or off.');
      ensureAuthenticated();
      const service = new BenefitService(createApiClient());
      if (kind === 'set' && state) {
        const targets = opts.all ? 'all model products' : models.join(', ');
        const warning =
          state === 'off' ? ' Paid usage may continue after free quota runs out.' : '';
        if (
          !opts.confirm &&
          !(await confirmPrompt(`Set free quota only to ${state} for ${targets}?${warning} [y/N]`))
        ) {
          throw invalidArgError('No change submitted. Confirm interactively or pass --confirm.');
        }
        const result = await service.change(state, models, !!opts.all, opts.model !== undefined);
        if (format === 'json') outputJSON(result);
        else console.log(`Free quota only · ${state} · ${targets} · ${result.outcome}`);
        if (result.outcome === 'unverified')
          process.stderr.write('Check free-quota-only status before repeating this request.\n');
        return;
      }

      let items: Record<string, unknown>[], columns: string[];
      if (kind === 'coupon') {
        items = await service.coupons(
          (opts.status ?? 'active') as keyof typeof couponStatus,
          opts.type as keyof typeof couponType | undefined,
        );
        columns = ['couponNo', 'status', 'type', 'amount', 'remainAmount', 'currency', 'endTime'];
      } else {
        const quotas = await service.quotas(kind === 'agent' ? 'agent' : 'model');
        const matching = quotas.filter((q) => {
          if (models.length && (!q.modelCode || !models.includes(q.modelCode))) return false;
          if (opts.status === 'expiring-soon') return q.warningFlags.expiringSoon;
          if (opts.status === 'low-balance') return q.warningFlags.lowBalance;
          return !opts.status || q.instances.some((i) => i.status === opts.status);
        });
        if (kind === 'status') {
          items = matching.map(({ templateCode, modelCode, status, canSwitch }) => ({
            templateCode,
            modelCode,
            status,
            canSwitch,
          }));
          columns = ['modelCode', 'templateCode', 'status', 'canSwitch'];
        } else {
          items = matching.map((q) => ({ ...q, ...q.quota }));
          columns = [kind === 'model' ? 'modelCode' : 'name', 'remaining', 'total', 'unit'];
        }
      }
      const total = items.length;
      const selected = opts.all ? items : items.slice((page - 1) * size, page * size);
      if (format === 'json')
        return outputJSON({
          items: selected,
          pagination: {
            page: opts.all ? 1 : page,
            pageSize: opts.all ? total : size,
            total,
            totalPages: opts.all ? Number(total > 0) : Math.ceil(total / size),
            all: !!opts.all,
          },
        });
      console.log(
        selected.length
          ? formatTextTable(
              columns,
              selected.map((item) =>
                columns.map((k) => stripVTControlCharacters(String(item[k] ?? '—'))),
              ),
            )
          : 'No matching records.',
      );
    } catch (error) {
      handleError(error, format);
    }
  };
}

export function registerBenefitCommands(program: Command) {
  const group = program
    .command('benefit')
    .description('Free quotas, spending controls and coupons');
  const model = group.command('free-tier').description('Inspect model quotas');
  const controls = model.command('free-quota-only').description('Manage free quota only settings');
  const agent = group.command('agent-infra').description('Agent infrastructure benefits');
  for (const cmd of [group, agent, controls]) cmd.action(() => cmd.outputHelp());
  const paged = (cmd: Command) =>
    cmd
      .option('--page <n>', 'Page number')
      .option('--page-size <n>', 'Results per page')
      .option('--all', 'All results (JSON)')
      .option('--format <fmt>', 'Output format');
  const select = (cmd: Command) =>
    cmd
      .option('--model <code>', 'One model')
      .option(
        '--models <codes>',
        'Comma-separated model IDs, repeatable',
        (s: string, prev: string[] = []) => [...prev, s],
      );
  paged(select(model))
    .option('--status <status>', 'eligible, expired, exhausted, expiring-soon or low-balance')
    .action(run('model'));
  paged(controls.command('status').description('Check free quota only settings'))
    .option('--model <code>', 'One model')
    .action(run('status'));
  select(
    controls
      .command('set <state>')
      .description('Turn free quota only on or off. Turning it off may allow paid usage.'),
  )
    .option('--all', 'Target every model product')
    .option('--confirm', 'Confirm this change without prompting')
    .option('--format <fmt>', 'Output format')
    .action(run('set'));
  paged(agent.command('free-tier').description('Inspect agent infrastructure quotas'))
    .option('--status <status>', 'active, expired, exhausted, expiring-soon or low-balance')
    .action(run('agent'));
  paged(group.command('coupon').description('List account coupons'))
    .option('--status <status>', Object.keys(couponStatus).join(', '))
    .option('--type <type>', Object.keys(couponType).join(', '))
    .action(run('coupon'));
}
