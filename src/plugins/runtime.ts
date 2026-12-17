import type { Command } from 'commander';
import { pathToFileURL } from 'node:url';
import { getEffectiveConfig } from '../config/manager.js';
import { ensureAuthenticated } from '../auth/credentials.js';
import { callOpenApi } from '../services/open-api-service.js';
import { resolveFormatFromCommand } from '../output/format.js';
import { site } from '../site.js';
import { registerCommandInterrupt } from '../utils/command-interrupt.js';
import { isReplMode } from '../utils/runtime-mode.js';
import { captureStdinState } from '../utils/stdin-control.js';
import { classifyHttpError } from '../utils/api-errors.js';
import { CliError, type CliErrorOptions, handleError } from '../utils/errors.js';
import { installed, packageDir, verifyFolder, type Installation } from './store.js';
import {
  PLUGIN_API_VERSION,
  SKILLS_PACKAGE,
  type Handler,
  pluginOwners,
  readPlugin,
  packageFile,
} from './manifest.js';

async function invoke(dir: string, entry: string, handler: Handler, args: unknown[]) {
  const { command, key, timeoutMs, auth } = handler;
  const config = getEffectiveConfig();
  const format = resolveFormatFromCommand(command, config);
  const controller = new AbortController();
  const abort = controller.signal;
  const interrupt = () =>
    controller.abort(
      new CliError({ code: 'USER_INTERRUPT', message: 'Plugin interrupted.', exitCode: 130 }),
    );
  const cancel = registerCommandInterrupt(interrupt);
  process.once('SIGINT', interrupt);
  const timer = setTimeout(
    () =>
      controller.abort(
        new CliError({
          code: 'PLUGIN_TIMEOUT',
          message: `Plugin command exceeded ${timeoutMs} ms.`,
          exitCode: 1,
        }),
      ),
    timeoutMs,
  );
  const context = {
    directory: process.cwd(),
    abort,
    format,
    config: Object.freeze({ ...config, 'model.api_key': '' }),
    runtime: Object.freeze({
      cliVersion: PLUGIN_API_VERSION,
      isRepl: isReplMode(),
      language: site.defaults.language,
    }),
    errors: {
      create: (opts: CliErrorOptions) => new CliError(opts),
      normalize: (err: unknown) => (err instanceof CliError ? err : classifyHttpError(err)),
    },
    terminal: {
      async withInput<T>(fn: () => Promise<T>) {
        abort.throwIfAborted();
        const restore = captureStdinState();
        try {
          return await fn();
        } finally {
          restore();
        }
      },
    },
    callOpenApi: (product: string, action: string, params?: Record<string, unknown>) =>
      callOpenApi(product, action, params, abort),
  };
  async function run() {
    if (auth === 'required') ensureAuthenticated();
    const mod = await import(pathToFileURL(packageFile(dir, entry)).href);
    abort.throwIfAborted();
    const handlers = mod.handlers ?? mod.default?.handlers;
    if (!handlers || !Object.hasOwn(handlers, key) || typeof handlers[key] !== 'function') {
      throw new CliError({
        code: 'PLUGIN_LOAD_FAILED',
        message: `Handler ${key} not found.`,
        exitCode: 1,
      });
    }
    await handlers[key](context, command.optsWithGlobals(), args);
  }
  try {
    const cancelled = new Promise<never>((_, reject) => {
      abort.addEventListener('abort', () => reject(abort.reason), { once: true });
    });
    await Promise.race([run(), cancelled]);
  } catch (error) {
    handleError(error, format);
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', interrupt);
    cancel();
  }
}

function register(program: Command, item: Installation) {
  const dir = packageDir(item);
  verifyFolder(item);
  const { pkg, root, manifest, handlers } = readPlugin(program, dir, item.source === 'npm');
  if (item.name !== pkg.name || item.version !== pkg.version || item.command !== root.name()) {
    throw new Error('Manifest does not match installed version.');
  }
  pluginOwners.set(root, item.name);
  for (const handler of handlers) {
    handler.command.action((...args: unknown[]) =>
      invoke(dir, manifest.entry, handler, args.slice(0, -2)),
    );
  }
  // Explicit installation of the official plugin takes precedence over the offline skills implementation.
  if (item.source === 'npm' && item.name === SKILLS_PACKAGE && root.name() === 'skills') {
    const index = program.commands.findIndex((cmd) => cmd.name() === 'skills');
    // Commander exposes no removeCommand method. Only replace this known built-in during registration.
    if (index >= 0) (program.commands as Command[]).splice(index, 1);
  }
  program.addCommand(root);
}

export function registerInstalledPlugins(program: Command) {
  try {
    for (const item of installed()) {
      try {
        register(program, item);
      } catch (error) {
        process.stderr.write(
          `Skipping plugin ${item.name}: ${error instanceof Error ? error.message : 'invalid manifest'}\n`,
        );
      }
    }
  } catch {
    process.stderr.write('Cannot read installed plugins.\n');
  }
}
