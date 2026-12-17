import { stripVTControlCharacters } from 'node:util';
import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { formatTextTable, outputJSON, resolveFormatFromCommand } from '../../output/format.js';
import { callOpenApi, invalidInput } from '../../services/open-api-service.js';
import { registerCommandInterrupt } from '../../utils/command-interrupt.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { CliError, handleError } from '../../utils/errors.js';
import { formatCmd } from '../../utils/runtime-mode.js';

function parseParams(value?: string): Record<string, unknown> {
  if (value === undefined) return {};
  try {
    return JSON.parse(value);
  } catch {
    throw invalidInput('--params must be a JSON object.');
  }
}

export function registerApiCommands(program: Command): void {
  const api = program.command('api').description('Call backend-approved OpenAPIs');
  api.action(() => api.outputHelp());
  const call = api
    .command('call')
    .description(
      'Call an OpenAPI with your CLI login. May write data without further confirmation.',
    )
    .option('--product [product]', 'API product (required)')
    .option('--action [action]', 'API action (required)')
    .option('--params [json]', 'Parameters as a JSON object (default: {})')
    .option('--format <fmt>', 'Output format: auto, table, json, text');
  addExamples(call, [
    formatCmd(
      'api call --product AliyunDeliveryService --action ListModelSeries --params \'{"Language":"zh-CN"}\' --format json',
    ),
  ]);
  call.action(async function (this: Command) {
    const format = resolveFormatFromCommand(this, getEffectiveConfig());
    const controller = new AbortController();
    const abort = () =>
      controller.abort(
        new CliError({
          code: 'USER_INTERRUPT',
          exitCode: 130,
          message: 'Interrupted. A submitted request may still take effect.',
        }),
      );
    const dispose = registerCommandInterrupt(abort);
    process.once('SIGINT', abort);
    try {
      const { product, action, params } = this.opts();
      const result = await callOpenApi(product, action, parseParams(params), controller.signal);
      controller.signal.throwIfAborted();
      if (format === 'json') return outputJSON(result);
      const entries = result && typeof result === 'object' ? Object.entries(result) : [];
      if (!entries.length) entries.push(['$', result]);
      const rows = entries.map(([field, value]) => [
        stripVTControlCharacters(field),
        stripVTControlCharacters(typeof value === 'string' ? value : JSON.stringify(value)),
      ]);
      console.log(formatTextTable(['FIELD', 'VALUE'], rows));
    } catch (error) {
      handleError(error, format);
    } finally {
      dispose();
      process.off('SIGINT', abort);
    }
  });
}
