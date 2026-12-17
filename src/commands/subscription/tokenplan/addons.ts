import type { Command } from 'commander';
import { getEffectiveConfig } from '../../../config/manager.js';
import { createServices } from '../../../services/index.js';
import { listAddons, parseAddonQuery } from '../../../services/tokenplan-addons.js';
import { ensureAuthenticated } from '../../../auth/credentials.js';
import { handleError } from '../../../utils/errors.js';
import { formatTextTable, outputJSON, resolveFormatFromCommand } from '../../../output/format.js';
import { withSpinner } from '../../../ui/spinner.js';

export function registerAddons(parent: Command) {
  const cmd = parent
    .command('addons')
    .description('Token Plan add-ons')
    .command('list')
    .description('List individual or team credit add-ons')
    .option('--edition <edition>', 'Required: individual or team')
    .option('--addon-id <id>', 'Full or short add-on ID')
    .option('--status <state>', 'active, expired, refunded or all')
    .option('--page <n>', 'Page number (default 1)')
    .option('--page-size <n>', 'Page size (1–100, default 10)')
    .option('--format <fmt>', 'Output format: auto, table, json or text');
  cmd.action(async (opts) => {
    const format = resolveFormatFromCommand(cmd, getEffectiveConfig());
    try {
      const query = parseAddonQuery(opts);
      ensureAuthenticated();
      const result = await withSpinner(
        'Fetching add-ons',
        () => listAddons(createServices().apiClient, query),
        format,
      );
      if (format === 'json') return outputJSON(result);
      if (result.items.length === 0) console.log('No matching add-ons.');
      else
        console.log(
          formatTextTable(
            ['Add-on ID', 'Status', 'Remaining', 'Total', 'End'],
            result.items.map((item) => [
              item.addonId,
              item.status,
              item.remainingCredits ?? '—',
              item.totalCredits ?? '—',
              item.endAt ?? '—',
            ]),
          ),
        );
      console.log('Page ' + query.page + ' · ' + result.pagination.totalCount + ' records');
    } catch (error) {
      handleError(error, format);
    }
  });
}
