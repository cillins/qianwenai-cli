// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import * as readline from 'readline';
import { homedir } from 'os';
import { createProgram } from './cli.js';
import { resolveCredentials } from './auth/credentials.js';
import { stripVTControlCharacters } from 'node:util';
import { VERSION } from './index.js';
import { flushDebugReport, clearDebugBuffer } from './api/debug-buffer.js';
import {
  SUBCOMMANDS,
  tabCompleter,
  getGhostSuffix,
  stripOptionalCliPrefix,
  unknownCommandMsg,
} from './repl/completer.js';
import {
  surfaceCommanderError,
  shouldSwallowReplError,
  shouldRestorePrompt,
} from './repl/repl-error.js';
import { setReplMode } from './utils/runtime-mode.js';
import { setActivePromptInterface, clearActivePromptInterface } from './utils/confirm.js';
import chalk from 'chalk';
import { site } from './site.js';
import { captureStdinState } from './utils/stdin-control.js';
import { theme, colors } from './ui/theme.js';
import { CliError, getErrorVerbosity } from './utils/errors.js';
import { classifyHttpError } from './utils/api-errors.js';
import { interruptActiveCommand } from './utils/command-interrupt.js';

// Brand color for prompt — resolved from site config at runtime
const brand = chalk.hex(site.uiTheme.brand);

/**
 * Display an error in the REPL respecting the current error verbosity.
 * - suppress: no output
 * - graceful: user-friendly message only
 * - verbose: full diagnostic info
 */
function replErrorDisplay(err: unknown): void {
  const verbosity = getErrorVerbosity();
  if (verbosity === 'suppress') return;

  const cliError = err instanceof CliError ? err : classifyHttpError(err);

  if (verbosity === 'verbose') {
    const detail = cliError.detail ?? '';
    const output = detail
      ? `  Error: ${cliError.message}\n  ${detail.split('\n').join('\n  ')}`
      : `  Error: ${cliError.message}`;
    console.error(output);
  } else {
    // graceful (default)
    console.error(`  ${theme.error(theme.symbols.fail)} Error: ${cliError.message}`);
  }
}

export async function startRepl(): Promise<void> {
  // Mark runtime as REPL mode so error messages use short command hints
  setReplMode();

  printWelcome();

  // Track whether we're currently executing a command (for process.exit interception)
  let executingCommand = false;
  // Set once the readline interface is closed (exit/quit/q or EOF) so that a
  // command still finishing its async teardown does not call rl.prompt() on a
  // closed interface, which throws ERR_USE_AFTER_CLOSE.
  let replClosed = false;
  const realExit = process.exit;

  // Override process.exit once — intercept only during command execution
  (process as any).exit = ((code?: number) => {
    if (executingCommand) {
      throw Object.assign(new Error('process.exit intercepted'), {
        code: 'repl.exit.intercepted',
        exitCode: code ?? 0,
      });
    }
    // Not executing a command — allow real exit
    realExit(code as any);
  }) as typeof process.exit;

  // Create readline interface with history and Tab completion
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    historySize: 100,
    prompt: getPrompt(),
    completer: tabCompleter,
  });

  // Route in-command confirmation prompts through this interface so the
  // answer is consumed by the prompt callback instead of the line handler.
  setActivePromptInterface(rl);

  // ── Ghost text (inline suggestion) ─────────────────────────────────────────
  let ghostSuffix = '';

  if (process.stdin.isTTY) {
    readline.emitKeypressEvents(process.stdin, rl);
    process.stdin.on('keypress', (_str: string | undefined, key: any) => {
      if (executingCommand) return;
      if (!key) return;
      // Right arrow / End at end-of-line → accept the ghost text
      if ((key.name === 'right' || key.name === 'end') && ghostSuffix) {
        const ghost = ghostSuffix;
        ghostSuffix = '';
        setImmediate(() => {
          const cursor: number = (rl as any).cursor ?? 0;
          const line: string = (rl as any).line ?? '';
          if (cursor >= line.length) rl.write(ghost);
        });
        return;
      }
      // Any other key → recompute ghost after readline has processed the keystroke
      setImmediate(() => {
        const line: string = (rl as any).line ?? '';
        ghostSuffix = getGhostSuffix(line);
        if (ghostSuffix) {
          if (process.stdout.hasColors?.()) {
            // Save cursor pos, write dim ghost, restore cursor pos
            process.stdout.write('\x1b7' + chalk.italic.hex(colors.ghost)(ghostSuffix) + '\x1b8');
          } else {
            // ConHost / no-color terminals lack DECSC/DECRC support: emit the
            // ghost text then walk the cursor back via CSI CUB to keep the
            // input column anchored.
            const ghostWidth = displayWidth(ghostSuffix);
            process.stdout.write(
              chalk.italic.hex(colors.ghost)(ghostSuffix) + `\x1b[${ghostWidth}D`,
            );
          }
        }
      });
    });
  }

  // Ctrl+C double-press handling
  let ctrlCCount = 0;
  let ctrlCTimer: NodeJS.Timeout | null = null;

  rl.on('SIGINT', () => {
    if (executingCommand && interruptActiveCommand()) {
      if (ctrlCTimer) clearTimeout(ctrlCTimer);
      ctrlCTimer = null;
      ctrlCCount = 0;
      return;
    }
    if (ctrlCCount === 0) {
      ctrlCCount = 1;
      console.log('\n  Press Ctrl+C again to exit.');
      ctrlCTimer = setTimeout(() => {
        ctrlCCount = 0;
      }, 2000);
      rl.prompt();
    } else {
      // Second Ctrl+C within 2 seconds
      if (ctrlCTimer) clearTimeout(ctrlCTimer);
      console.log('');
      clearActivePromptInterface();
      process.stdout.write('\x1b[0m');
      realExit(0);
    }
  });

  // Ctrl+D (EOF) - silent exit
  // Guard: Ink's render/unmount cycle may pause stdin and trigger a spurious
  // 'close' event on readline while a command is still executing. In that
  // case we must NOT exit — the command's finally block will restore stdin.
  rl.on('close', () => {
    if (executingCommand) return;
    replClosed = true;
    clearActivePromptInterface();
    process.stdout.write('\x1b[0m');
    realExit(0);
  });

  // Main input loop
  rl.on('line', async (line) => {
    ghostSuffix = ''; // clear any ghost when a line is submitted
    const input = line.trim();

    // Empty input - just reprompt
    if (!input) {
      rl.prompt();
      return;
    }

    // Accept both native REPL syntax (`billing ...`) and a complete command
    // pasted from a shell (`qianwenai billing ...`). Commander receives the
    // executable name separately below, so remove exactly one matching token.
    const args = stripOptionalCliPrefix(parseArgs(input));

    // A prefix without a command is equivalent to an empty REPL input.
    if (args.length === 0) {
      rl.prompt();
      return;
    }

    const singleCommand = args.length === 1 ? args[0].toLowerCase() : '';

    // Clear screen
    if (['clear', 'cls'].includes(singleCommand)) {
      process.stdout.write('\x1b[2J\x1b[H');
      rl.setPrompt(getPrompt());
      rl.prompt();
      return;
    }

    // Exit commands
    if (['exit', 'quit', 'q'].includes(singleCommand)) {
      console.log('  Goodbye!');
      replClosed = true;
      rl.close();
      return;
    }

    // Parse and execute command
    try {
      // Create a fresh program for each command to avoid state leakage
      const program = createProgram();

      // Handle "help" as a special REPL command
      // "help" → show top-level help
      // "help <cmd>" → show that command's help
      // "help <cmd> <sub>" → show subcommand help
      // Helper: append REPL-only built-ins after Commander's top-level help
      const printReplBuiltins = () => {
        console.log('');
        console.log(`  REPL built-ins:`);
        console.log(`  ${'clear, cls'.padEnd(24)}Clear the terminal screen`);
        console.log(`  ${'exit, quit, q'.padEnd(24)}Exit the REPL`);
        console.log('');
      };

      if (args[0] === 'help') {
        if (args.length === 1) {
          // Top-level help — capture output so we can reorder the footer
          let helpOutput = '';
          const origWrite = process.stdout.write.bind(process.stdout);
          try {
            (process.stdout as any).write = (chunk: any) => {
              helpOutput += String(chunk);
              return true;
            };
            program.outputHelp();
          } finally {
            (process.stdout as any).write = origWrite;
          }

          // Separate the footer line ("Run … --help for command-specific help.")
          const helpLines = helpOutput.split('\n');
          const footerIdx = helpLines.findIndex((l) =>
            l.includes('--help for command-specific help'),
          );
          let footerLine = '';
          if (footerIdx !== -1) {
            footerLine = helpLines[footerIdx];
            helpLines.splice(footerIdx, 1);
          }
          process.stdout.write(helpLines.join('\n'));
          printReplBuiltins();
          if (footerLine) console.log(footerLine + '\n');
        } else {
          // Find the target command and show its help
          program.exitOverride();
          program.configureOutput({
            writeErr: () => {},
            writeOut: (str) => process.stdout.write(str),
          });
          try {
            await program.parseAsync(['node', site.cliName, ...args.slice(1), '--help']);
          } catch (err: any) {
            if (err.code !== 'commander.helpDisplayed') {
              console.log(unknownCommandMsg(args.slice(1).join(' ')));
            }
          }
        }
        rl.setPrompt(getPrompt());
        rl.prompt();
        return;
      }

      // Prevent Commander from calling process.exit on errors
      program.exitOverride();

      // Detect if this is a top-level help flag (-h / --help with no subcommand)
      const isTopLevelHelpFlag =
        (args.length === 1 && (args[0] === '-h' || args[0] === '--help')) ||
        (args.length === 2 && !SUBCOMMANDS[args[0]] && (args[1] === '-h' || args[1] === '--help'));

      // Buffer to capture Commander's output when we need to reorder the footer
      let capturedOut = isTopLevelHelpFlag ? '' : null;

      // Suppress Commander's default error output in REPL
      program.configureOutput({
        writeErr: (str) => {
          // Filter out Commander's boilerplate, show useful errors
          if (!str.includes('error: unknown command')) {
            process.stderr.write(str);
          }
        },
        writeOut: (str) => {
          if (capturedOut !== null) {
            capturedOut += str;
          } else {
            process.stdout.write(str);
          }
        },
      });

      const restoreCommandStdin = captureStdinState();
      try {
        executingCommand = true;
        // Execute - prepend dummy argv[0] and argv[1] for Commander
        await program.parseAsync(['node', site.cliName, ...args]);
      } catch (err: any) {
        if (err.code === 'repl.exit.intercepted') {
          // Swallow — command tried to exit, we just continue the REPL
        } else if (err.code === 'commander.helpDisplayed') {
          if (capturedOut !== null) {
            // Reorder: main help → REPL built-ins → footer
            const helpLines = capturedOut.split('\n');
            const footerIdx = helpLines.findIndex((l) =>
              l.includes('--help for command-specific help'),
            );
            let footerLine = '';
            if (footerIdx !== -1) {
              footerLine = helpLines[footerIdx];
              helpLines.splice(footerIdx, 1);
            }
            process.stdout.write(helpLines.join('\n'));
            printReplBuiltins();
            if (footerLine) console.log(footerLine + '\n');
          }
        } else if (err.code === 'commander.version') {
          // Version was displayed, that's fine
        } else if (err.code === 'commander.unknownCommand') {
          console.log(unknownCommandMsg(args.join(' ')));
        } else if (shouldSwallowReplError(err)) {
          // HandledError: the command already printed its output; continue.
        } else if (err.exitCode !== undefined && err.exitCode !== 0) {
          // HandledError already printed via handleError(); commander.* errors
          // (validation, missingArgument, ...) are silenced by writeErr and need
          // explicit surfacing here, otherwise the REPL stays mute.
          const msg = surfaceCommanderError(err);
          if (msg) console.error(`  Error: ${msg}`);
        } else {
          // Unexpected error — format according to verbosity
          replErrorDisplay(err);
        }
      } finally {
        if (!replClosed) restoreCommandStdin();
        flushDebugReport();
        clearDebugBuffer();
      }
    } catch (err: any) {
      replErrorDisplay(err);
    }

    // Restore REPL prompt after command execution.
    //
    // Ink's render/unmount cycle writes ANSI escape sequences to stdout
    // (cursor hide/show, eraseLines) that desync readline's internal
    // cursor position tracking. As a result, rl.prompt() may write the
    // prompt string to a position readline thinks is correct but the
    // terminal disagrees — making the prompt invisible.
    //
    // Reliable fix: use setTimeout to defer prompt restoration until
    // after ALL of Ink's teardown (log-update.done, cliCursor.show,
    // reconciler cleanup) has completed and stdout has been flushed.
    // The command/session leases have restored stdin; only repaint the prompt.
    await new Promise<void>((resolve) => setTimeout(resolve, 32));
    // If the user typed exit/quit/q (or sent EOF) while this command was still
    // running, the readline interface is already closed. Calling rl.prompt()
    // or setRawMode on it now would throw ERR_USE_AFTER_CLOSE and crash the
    // process with a non-zero exit. Bail out and let the close path exit.
    if (!shouldRestorePrompt(replClosed)) {
      executingCommand = false;
      return;
    }
    rl.setPrompt(getPrompt());
    (rl as any).line = '';
    (rl as any).cursor = 0;
    rl.prompt();
    // Defer clearing executingCommand until stdin is fully restored and the
    // prompt has been redrawn, otherwise a spurious readline 'close' event
    // emitted during Ink's teardown could race rl.on('close') into realExit.
    executingCommand = false;
  });

  // Start
  rl.prompt();
}

const IS_WINDOWS = process.platform === 'win32';

/**
 * Wrap ANSI escape sequences with readline-safe markers (\x01..\x02)
 * so that readline correctly computes the visible prompt width.
 */
function wrapAnsiForReadline(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str.replace(/(\x1b\[[0-9;]*m)/g, '\x01$1\x02');
}

function getPrompt(): string {
  if (IS_WINDOWS) {
    // conhost renders \x01/\x02 as visible cells (breaks readline width → backspace overlap);
    // ▸ lacks a glyph in default Windows fonts. Use plain ASCII prompt, no readline markers.
    return brand(site.replPrompt.replace('▸', '>'));
  }
  // macOS/Linux: keep original behavior byte-for-byte.
  return wrapAnsiForReadline(brand(site.replPrompt));
}

/** Returns the terminal display width of a string (CJK chars count as 2 columns). */
function displayWidth(str: string): number {
  let w = 0;
  for (const char of str) {
    const cp = char.codePointAt(0)!;
    // Wide character ranges (CJK, fullwidth, etc.)
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0x303e) ||
      (cp >= 0x3040 && cp <= 0x33ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x2a6df) ||
      (cp >= 0x2a700 && cp <= 0x2ceaf)
    ) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

/** Truncate a path from the left so its display width ≤ maxW, prefixing with '…'. */
function truncatePathLeft(path: string, maxW: number): string {
  if (displayWidth(path) <= maxW) return path;
  const chars = [...path];
  for (let i = 1; i < chars.length; i++) {
    const candidate = '…' + chars.slice(i).join('');
    if (displayWidth(candidate) <= maxW) return candidate;
  }
  return '…';
}

function printWelcome(): void {
  // Keep startup offline, including when a saved credential lacks a display name.
  const session = resolveCredentials();
  const user = session?.credentials?.user;
  const identity = user?.email || user?.aliyunId;
  const status = session
    ? identity
      ? stripVTControlCharacters(identity)
      : '已保存登录凭证'
    : '管理账号未登录';
  const cwd = stripVTControlCharacters(process.cwd().replace(homedir(), '~'));
  console.log();
  console.log(`  ${brand.bold(site.cliDisplayName)}  ${chalk.dim('v' + VERSION)}  ·  ${status}`);
  console.log(
    '  ' + chalk.dim(truncatePathLeft(cwd, Math.max(16, (process.stdout.columns || 80) - 4))),
  );
  console.log();
  console.log('  ' + brand('docs search "API Key"') + '   搜索文档');
  console.log(
    '  ' +
      brand(session ? 'models list' : 'auth login') +
      '             ' +
      (session ? '浏览模型' : '登录管理账号'),
  );
  console.log();
  console.log(chalk.dim('  help 查看命令   ·   Tab 补全   ·   exit 退出'));
  console.log();
}

/**
 * Parse a command line string into tokens, respecting quoted strings.
 */
function parseArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuote: string | null = null;
  // A closed quote pair can be a complete argument even when its value is empty.
  let hasQuotedPart = false;

  for (let i = 0; i < input.length; i++) {
    const char = input[i];

    if (inQuote) {
      if (char === inQuote) {
        inQuote = null;
        hasQuotedPart = true;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      inQuote = char;
    } else if (char === ' ' || char === '\t') {
      if (current || hasQuotedPart) {
        args.push(current);
        current = '';
        hasQuotedPart = false;
      }
    } else {
      current += char;
    }
  }

  if (current || hasQuotedPart) {
    args.push(current);
  }

  return args;
}
