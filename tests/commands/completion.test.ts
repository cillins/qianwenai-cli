/**
 * Focused tests for `completion install --shell fish` filesystem safety:
 *   - the parent config dir (~/.config/fish) is created before the rc append
 *     so a fresh setup does not fail with ENOENT
 *   - a write failure is reported gracefully (exit 1, no stack trace)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { IMAGE_MODELS } from '../../src/services/image-capabilities.js';
import { runCommand } from '../helpers/run-command.js';

// ── Module mocks ────────────────────────────────────────────────────────

vi.mock('fs', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(() => ''),
    appendFileSync: vi.fn(),
    mkdirSync: vi.fn(),
  };
});

vi.mock('os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    homedir: vi.fn(() => '/mock-home'),
  };
});

const { existsSync, readFileSync, appendFileSync, mkdirSync } = await import('fs');
const { registerCompletionCommand } = await import('../../src/commands/completion.js');

// ── Helpers ─────────────────────────────────────────────────────────────

function setupCompletion(program: import('commander').Command) {
  registerCompletionCommand(program);
}

async function generateScript(shell: string): Promise<string> {
  const stdoutWriteSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const r = await runCommand(setupCompletion, ['completion', 'generate', '--shell', shell]);
    expect(r.exitCode).toBeUndefined();
    return stdoutWriteSpy.mock.calls.map((c) => String(c[0])).join('');
  } finally {
    stdoutWriteSpy.mockRestore();
  }
}

let originalShell: string | undefined;

beforeEach(() => {
  originalShell = process.env.SHELL;
  vi.mocked(existsSync).mockReturnValue(false);
  vi.mocked(readFileSync).mockReturnValue('');
  vi.mocked(appendFileSync).mockReset();
  vi.mocked(mkdirSync).mockClear();
});

afterEach(() => {
  if (originalShell !== undefined) {
    process.env.SHELL = originalShell;
  } else {
    delete process.env.SHELL;
  }
});

// ── Tests ───────────────────────────────────────────────────────────────

describe('completion install — fish rc filesystem safety', () => {
  it('creates the fish config directory before writing so a fresh setup does not ENOENT', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBeUndefined();
    // The production path is join(homedir(), '.config', 'fish'), whose
    // separator is platform-dependent; build the expectation the same way.
    expect(mkdirSync).toHaveBeenCalledWith(join('/mock-home', '.config', 'fish'), {
      recursive: true,
    });
    const mkdirOrder = vi.mocked(mkdirSync).mock.invocationCallOrder[0];
    const appendOrder = vi.mocked(appendFileSync).mock.invocationCallOrder[0];
    expect(mkdirOrder).toBeLessThan(appendOrder);
  });

  it('reports a graceful error (no stack trace) when the rc write fails', async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(appendFileSync).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    const r = await runCommand(setupCompletion, ['completion', 'install', '--shell', 'fish']);

    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/failed to write completion config/i);
    expect(r.stderr).not.toMatch(/\n\s+at\s/);
  });

  it('appends a completion block that ends with a newline so a later append starts on its own line', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    await runCommand(setupCompletion, ['completion', 'install', '--shell', 'zsh']);

    const written = vi.mocked(appendFileSync).mock.calls[0]?.[1] as string;
    expect(written).toMatch(/\n$/);
  });
});

describe('completion generate — Qwen Image', () => {
  it.each(['bash', 'zsh', 'fish'])('%s offers the image models and sizes', async (shell) => {
    const script = await generateScript(shell);
    const models = IMAGE_MODELS.map(({ id }) => id).join(' ');
    if (shell === 'bash') {
      expect(script).toContain(`--model) COMPREPLY=( $(compgen -W "${models}"`);
      expect(script).toContain('--size) COMPREPLY=( $(compgen -W "1K 2K"');
    } else if (shell === 'zsh') {
      expect(script).toContain(`]:id:(${models})`);
      expect(script).toContain(']:size:(1K 2K)');
    } else {
      expect(script).toContain(`-a '${models}'`);
      expect(script).toContain("-a '1K 2K'");
    }
  });
});

describe('completion generate — video references', () => {
  it.each(['bash', 'zsh', 'fish'])('%s offers video options, models and modes', async (shell) => {
    const script = await generateScript(shell);
    const models = 'happywan happywan-prime wan3.0-video wan3.0-video-prime';
    const modes = 'auto reference edit extend';
    const paths = ['first-frame', 'last-frame', 'ref-image', 'ref-video', 'ref-audio', 'ref-file'];
    if (shell === 'bash') {
      expect(script).toContain(`--model) COMPREPLY=( $(compgen -W "${models}"`);
      expect(script).toContain(`--mode) COMPREPLY=( $(compgen -W "${modes}"`);
      expect(script).toContain(paths.map((flag) => `--${flag}`).join('|') + ')');
      expect(script).toContain('--ref-image --ref-video --ref-audio --ref-file --ref-link --mode');
    } else if (shell === 'zsh') {
      expect(script).toContain(`--model[Model to use]:id:(${models})`);
      expect(script).toContain(`]:mode:(${modes})`);
      for (const flag of ['ref-image', 'ref-video', 'ref-audio']) {
        expect(script).toContain(`'*--${flag}[`);
      }
      for (const flag of ['first-frame', 'last-frame', 'ref-file', 'ref-link', 'mode']) {
        expect(script).toContain(`'--${flag}[`);
      }
    } else {
      const video = script.split('\n').filter((line) => line.includes('_seen_path video generate'));
      for (const flag of paths) {
        expect(video.some((line) => line.includes(`-l ${flag} `) && line.endsWith(' -r'))).toBe(
          true,
        );
      }
      expect(video.some((line) => line.includes('-l ref-link ') && line.endsWith(' -x'))).toBe(
        true,
      );
      expect(video.find((line) => line.includes('-l model '))).toContain(`-x -a '${models}'`);
      expect(video.find((line) => line.includes('-l mode '))).toContain(`-x -a '${modes}'`);
    }
  });
});

describe('completion generate — last-frame output', () => {
  it('uses single file options for zsh video generate and task get', async () => {
    const script = await generateScript('zsh');
    for (const command of ['video', 'task']) {
      const block = script.split(`\n    ${command})\n`)[1].split('\n      ;;')[0];
      for (const flag of ['out', 'save-last-frame']) {
        expect(block).toMatch(new RegExp(`'--${flag}\\[[^\\]]+\\]:path:_files'`));
      }
    }
  });

  it('scopes fish output paths to each command and hides used flags', async () => {
    const lines = (await generateScript('fish')).split('\n');
    for (const command of ['video generate', 'task get']) {
      for (const flag of ['out', 'save-last-frame']) {
        const line = lines.find(
          (s) => s.includes(`_seen_path ${command};`) && s.includes(`' -l ${flag} `),
        );
        expect(line).toMatch(/ -r$/);
        expect(line).toContain(`not contains -- --${flag} (commandline -opc)[1..-2]`);
      }
    }
  });

  it.skipIf(process.platform === 'win32')(
    'completes Bash file paths and keeps each output flag available until used',
    async () => {
      const script = await generateScript('bash');
      const result = execFileSync('bash', ['--norc', '--noprofile'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
        input: `${script}
        suggest() {
          COMP_WORDS=(qianwenai "$@")
          COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
          _qianwenai
          echo "\${COMPREPLY[*]}"
        }
        for cmd in "video generate scene" "task get vt-123"; do
          suggest $cmd --out clip.mp4 --save
          suggest $cmd --save-last-frame package.j
          suggest $cmd --save-last-frame end.jpg --
        done
        `,
      });
      const lines = result.trim().split('\n');
      for (const start of [0, 3]) {
        expect(lines[start]).toBe('--save-last-frame');
        expect(lines[start + 1]).toBe('package.json');
        const flags = lines[start + 2].split(' ');
        expect(flags).not.toContain('--save-last-frame');
        expect(flags).toContain('--out');
      }
    },
  );
});

describe('completion generate — video settings', () => {
  const ratios = 'adaptive 21:9 16:9 4:3 1:1 3:4 9:16 UHD DCI';
  const switches = ['audio', 'watermark', 'prompt-extend'];

  it('escapes ratio separators in zsh and excludes the opposite switch', async () => {
    const script = await generateScript('zsh');
    expect(script).toContain(`]:ratio:(${ratios.replaceAll(':', '\\:')})`);
    expect(script).toContain('--dynamic-range[Video dynamic range]:range:(sdr hdr)');
    expect(script).toContain('--output-format[Video file format]:format:(mp4 mov)');
    for (const name of switches) {
      for (const flag of [`--${name}`, `--no-${name}`]) {
        const line = script.split('\n').find((s) => s.includes(`(--${name} --no-${name})${flag}[`));
        expect(line).toMatch(/\]'\s*\\$/);
      }
    }
  });

  it('offers fish video values and treats both forms of each switch as valueless', async () => {
    const script = await generateScript('fish');
    const lines = script.split('\n').filter((s) => s.includes('_seen_path video generate'));
    const option = (name: string) => lines.find((s) => s.includes(`' -l ${name} -d `));
    expect(option('ratio')).toContain(`-x -a '${ratios}'`);
    expect(option('dynamic-range')).toContain("-x -a 'sdr hdr'");
    expect(option('output-format')).toContain("-x -a 'mp4 mov'");
    for (const name of switches) {
      for (const flag of [name, `no-${name}`]) {
        expect(option(flag)).toContain(`not __fish_seen_argument -l ${name} -l no-${name}`);
        expect(option(flag)).toMatch(/ -d '[^']+'$/);
      }
    }
  });

  it.skipIf(process.platform === 'win32')(
    'completes Bash ratios across word breaks and filters used options',
    async () => {
      const script = await generateScript('bash');
      const result = execFileSync('bash', ['--norc', '--noprofile'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
        input: `${script}
        COMP_WORDBREAKS=:
        suggest() {
          COMP_WORDS=(qianwenai video generate "$@")
          COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
          COMP_LINE="\${COMP_WORDS[*]}"
          COMP_POINT=\${#COMP_LINE}
          _qianwenai
          echo "\${COMPREPLY[*]}"
        }
        suggest --ratio ''
        suggest --ratio 16:
        suggest --dynamic-range ''
        suggest --output-format ''
        suggest --
        suggest --audio --no-watermark --prompt-extend --output-format mov --ref-audio song --
      `,
      });
      const lines = result.trim().split('\n');
      expect(lines.slice(0, 4)).toEqual([ratios, '9', 'sdr hdr', 'mp4 mov']);
      const offered = lines[4].split(' ');
      const remaining = lines[5].split(' ');
      for (const name of switches) {
        for (const flag of [`--${name}`, `--no-${name}`]) {
          expect(offered).toContain(flag);
          expect(remaining).not.toContain(flag);
        }
      }
      expect(remaining).not.toContain('--output-format');
      expect(remaining).toContain('--ref-audio');
      expect(remaining).toContain('--ratio');
    },
  );
});

describe('completion generate — recharge command definitions', () => {
  it.each(['bash', 'zsh', 'fish'])(
    '%s script includes public recharge commands and options',
    async (shell) => {
      const script = await generateScript(shell);
      const compact = script.replace(/\s+/gu, ' ');

      expect(script).toContain('recharge-history');
      if (shell === 'zsh') {
        expect(compact).toContain(
          "recharge) _arguments '--channel[Payment channel]:channel:(alipay)' '--amount[CNY amount]:amount:()'",
        );
        expect(compact).toContain(
          "recharge-history) _arguments '--range[Shanghai day range]:range:(1d 3d 7d 30d)' '--start-time[Start time]:time:()' '--end-time[End time]:time:()'",
        );
      } else if (shell === 'bash') {
        expect(compact).toContain(
          'recharge) COMPREPLY=( $(compgen -W "--channel --amount --format -h --help"',
        );
        expect(compact).toContain(
          'recharge-history) COMPREPLY=( $(compgen -W "--range --start-time --end-time --page --page-size --format -h --help"',
        );
        expect(compact).toContain('--range) COMPREPLY=( $(compgen -W "1d 3d 7d 30d"');
      } else {
        expect(compact).toContain(
          "_seen_path billing balance recharge' -l channel -d 'Payment channel' -a 'alipay'",
        );
        expect(compact).toContain(
          "_seen_path billing balance recharge-history' -l range -d 'Shanghai day range' -a '1d 3d 7d 30d'",
        );
        expect(compact).toContain(
          "_seen_path billing balance recharge-history' -l start-time -d 'Start time'",
        );
      }
      expect(script).not.toContain('--method');
      expect(script).not.toMatch(/recharge[^\n]*\bresult\b/);
    },
  );
});

describe('completion generate — hidden Token Plan agent options', () => {
  const agentOptions = [
    '--preview',
    '--confirm',
    '--coupon',
    '--no-coupon',
    '--preview-amount',
    '--balance-deduction',
  ];

  it.each(['bash', 'zsh', 'fish'])(
    '%s offers team seat options and omits Agent-only options',
    async (shell) => {
      const script = await generateScript(shell);
      for (const tier of ['standard', 'pro', 'max']) {
        expect(script).toContain(`${tier}-seat-count`);
      }
      if (shell !== 'bash') {
        expect(script).toContain('Number of Pro Seats');
        expect(script).toContain('Number of Max Seats');
      }
      for (const option of agentOptions) expect(script).not.toContain(option);
    },
  );
});

describe('completion generate — Token Plan seat spec values', () => {
  it.each(['bash', 'zsh', 'fish'])('%s offers all three seat specs', async (shell) => {
    const script = await generateScript(shell);
    if (shell === 'bash') {
      expect(script).toMatch(/--spec-type\)\s+COMPREPLY=\( \$\(compgen -W "standard pro max"/);
    } else if (shell === 'zsh') {
      expect(script).toContain('--spec-type)   compadd standard pro max;');
      expect(script).toContain('--spec-type[Seat spec]:type:(standard pro max)');
    } else {
      expect(script).toContain("-l spec-type -d 'Seat spec' -a 'standard pro max'");
    }
  });
});
