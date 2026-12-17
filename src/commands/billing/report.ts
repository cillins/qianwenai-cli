import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { createServices } from '../../services/index.js';
import { billingReport, parseReport, type Report } from '../../services/billing-report.js';
import { ensureAuthenticated } from '../../auth/credentials.js';
import { handleError } from '../../utils/errors.js';
import { formatTextTable, outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { withSpinner } from '../../ui/spinner.js';

export function registerBillingReports(parent: Command) {
  function register(report: Report, description: string) {
    const cmd = parent
      .command(report)
      .description(description)
      .option('--format <fmt>', 'Output format: auto, table, json or text');
    return cmd.action(async (opts) => {
      const format = resolveFormatFromCommand(cmd, getEffectiveConfig());
      try {
        const query = parseReport(report, opts);
        ensureAuthenticated();
        const result = await withSpinner(
          'Fetching billing report',
          () => billingReport(createServices().apiClient, query),
          format,
        );
        if (format === 'json') return outputJSON(result);
        const items: Record<string, unknown>[] =
          ('cycles' in result
            ? result.cycles
            : 'balances' in result
              ? result.balances
              : result.items) ?? [];
        const columns =
          'cycles' in result
            ? [
                'billingMonth',
                'currency',
                ...(!opts.chargeType || opts.chargeType === 'all'
                  ? ['paygAmount', 'subscriptionAmount', 'totalAmount']
                  : [opts.chargeType + 'Amount']),
              ]
            : 'balances' in result
              ? ['currency', 'unpaidAmount']
              : opts.listFilterValues
                ? ['code', 'name']
                : [
                    opts.granularity === 'day' ? 'billDate' : 'billingMonth',
                    'serviceName',
                    'model',
                    'payableAmount',
                    'currency',
                  ];
        if (items.length)
          console.log(
            formatTextTable(
              columns,
              items.map((row) => columns.map((key) => String(row[key] ?? '—'))),
            ),
          );
        else console.log('No matching records.');
        if ('pagination' in result)
          console.log(
            'Page ' + result.pagination.page + ' · ' + result.pagination.totalCount + ' records',
          );
        if ('diagnostics' in result && result.diagnostics)
          console.error(result.diagnostics.join('\n'));
      } catch (error) {
        handleError(error, format);
      }
    });
  }
  register('overview', 'Settled charges by month and currency')
    .option('--from <yyyy-mm>', 'Start billing month')
    .option('--to <yyyy-mm>', 'End billing month')
    .option('--charge-type <kind>', 'all, payg or subscription');
  register('total-due', 'Show current unpaid bills grouped by currency');
  const append = (value: string, previous: string[] = []) => [...previous, value];
  register('payg-breakdown', 'View monthly PAYG totals or daily bill items')
    .option('--granularity <period>', 'month or day')
    .option('--from <date>', 'First date or month')
    .option('--to <date>', 'Last date or month')
    .option('--service <name>', 'Service name or code (repeatable)', append)
    .option('--model <name>', 'Base model')
    .option('--api-key-id <id>', 'API key ID, daily only (repeatable)', append)
    .option('--workspace-id <id>', 'Workspace ID, daily only')
    .option('--production-step <value>', 'Daily production step (repeatable)', append)
    .option('--fee-type <value>', 'Daily fee type (repeatable)', append)
    .option('--page <n>', 'Page number (1–10000)')
    .option('--page-size <n>', 'Items per page (1–100)')
    .option(
      '--list-filter-values <dimension>',
      'List service, model, api-key, production-step or fee-type choices',
    );
}
