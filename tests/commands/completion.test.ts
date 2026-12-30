/**
 * Focused tests for `completion install --shell fish` filesystem safety:
 *   - the parent config dir (~/.config/fish) is created before the rc append
 *     so a fresh setup does not fail with ENOENT
 *   - a write failure is reported gracefully (exit 1, no stack trace)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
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

describe('completion generate — project setup', () => {
  it.skipIf(process.platform === 'win32')('completes Bash targets and directories', async () => {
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
      suggest ini
      suggest init --skip
      suggest init --agent cla
      suggest init --dir package.j
      suggest init --dir sr
      suggest plugin init --n
      `,
    });
    expect(result.trim().split('\n')).toEqual([
      'init',
      '--skip-auth',
      'claude',
      '',
      'src',
      '--name',
    ]);
  });

  it('scopes target and directory values to init in Zsh and Fish', async () => {
    const zsh = await generateScript('zsh');
    expect(zsh).toMatch(/== init .*--agent\) compadd -- .*codex .*--dir\) _files -\//);
    const fish = await generateScript('fish');
    expect(fish).toMatch(/_seen_path init' -l agent -x -a '.*cursor/);
    expect(fish).toContain("_seen_path init' -l dir -x -a '(__fish_complete_directories)'");
    expect(fish).toContain("_seen_path init' -l skip-auth");
  });
});

describe('completion generate — managed agents', () => {
  it.each(['bash', 'zsh', 'fish'])('omits callback commands and flags in %s', async (shell) => {
    expect(await generateScript(shell)).not.toMatch(/\b(?:webhook|secret-out)\b/);
  });

  it.skipIf(process.platform === 'win32')(
    'dispatches nested Bash commands without falling back to model or billing options',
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
        suggest ag
        suggest agent session res
        suggest agent session resource g
        suggest agent session resource get --r
        suggest agent session list --status ""
        suggest agent deployment list --status ""
        suggest agent session events --type ""
        suggest agent session stream --delta rea
        suggest agent session events --us
        suggest agent session events --usage --ver
        suggest agent session stream --verbose --ra
        suggest agent session stream --raw --fo
        suggest agent session send --ra
        suggest agent file upload --file package.j
        suggest agent skill download --output package.j
        suggest agent session send --body @package.j
        suggest agent session send --message ""
        suggest agent deployment run --yes --f
        suggest models list --output ""
        `,
      });
      expect(result.trim().split('\n')).toEqual([
        'agent',
        'resource',
        'get',
        '--resource-id',
        'idle running terminated',
        'active paused',
        '',
        'reasoning',
        '--usage',
        '--verbose',
        '--raw',
        '--format',
        '',
        'package.json',
        'package.json',
        '@package.json',
        '',
        '--format',
        'text image audio video',
      ]);
    },
  );

  it('offers agent-specific values, files and deep commands in Zsh', async () => {
    const script = await generateScript('zsh');
    expect(script).toMatch(/== agent .*== session .*== resource .*== get .*--resource-id/);
    expect(script).toMatch(/== agent .*== deployment .*== list .*compadd -- active paused/);
    expect(script).toMatch(/== agent .*== session .*== events .*--usage --verbose --raw/);
    expect(script).toMatch(/== agent .*== session .*== stream .*--usage --verbose --raw/);
    expect(script).toContain('--file|--output) _files');
    expect(script).toContain("--body) compset -P '@' && _files");
  });

  it('scopes Fish flags, paths and values to the corresponding agent operation', async () => {
    const script = await generateScript('fish');
    expect(script).toContain("_seen_path agent session resource delete' -l yes\n");
    expect(script).toContain("_seen_path agent session resource get' -l resource-id -x");
    expect(script).toContain(
      "_seen_path agent session list' -l status -x -a 'idle running terminated'",
    );
    expect(script).toContain("_seen_path agent file download' -l output -r");
    expect(script).toContain("_seen_path agent create' -l body -x -a '(__qianwenai_agent_body)'");
    expect(script).toContain("_seen_path agent usage trend' -l granularity -x -a 'hour day month'");
    for (const command of ['events', 'stream']) {
      for (const flag of ['usage', 'verbose', 'raw']) {
        expect(script).toContain(`_seen_path agent session ${command}' -l ${flag}\n`);
      }
    }
    expect(script).not.toContain("-n '__fish_seen_subcommand_from usage;");
  });
});

describe('completion generate — memory', () => {
  it.skipIf(process.platform === 'win32')(
    'completes Bash memory options, including repeatable IDs and tags and distinct plans',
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
        suggest mem
        suggest memory profile g
        suggest memory profile get --u
        suggest memory schema get --
        suggest memory schema delete --y
        suggest memory add --project-id p --pr
        suggest memory add --skill-tag t --skill-t
        suggest memory add --ti
        suggest memory profile get --d
        suggest memory list --lib
        suggest memory search --project-id p --pr
        suggest memory search --mes
        suggest memory search --memory-type ""
        suggest memory search --memory-type observation --memory-type sk
        suggest memory search --no-
        suggest memory search --plan ""
        suggest memory schema create --plan P
        suggest memory schema update --plan L
        suggest subscription status --plan ""
        `,
      });
      expect(result.trim().split('\n')).toEqual([
        'memory',
        'get',
        '--user-id',
        '--schema-id --api-key --format --help',
        '--yes',
        '--project-id',
        '--skill-tag',
        '--timestamp',
        '--detail',
        '--library-id',
        '--project-id',
        '--messages',
        'observation skill',
        'skill',
        '--no-rewrite --no-rerank',
        'Pro Lite',
        'Pro',
        'Lite',
        'token',
      ]);
    },
  );

  it('offers memory plans and nested commands in Zsh', async () => {
    const script = await generateScript('zsh');
    expect(script).toMatch(/== memory \]\]; then\s+compadd Pro Lite\s+else\s+compadd token/);
    expect(script).toMatch(/== memory .*== profile .*== get .*--user-id --schema-id/);
    expect(script).toMatch(/== memory && .*== search \]\]; then\s+compadd observation skill/);
    expect(script).toMatch(/== memory .*== schema .*== create .*--attributes --plan/);
  });

  it('scopes Fish plans, flags and values to the matching command paths', async () => {
    const script = await generateScript('fish');
    for (const path of ['memory search', 'memory schema create', 'memory schema update']) {
      expect(script).toContain(`_seen_path ${path}' -l plan -x -a 'Pro Lite'`);
    }
    expect(script).toContain("_seen_path memory profile get' -l user-id -x");
    expect(script).toContain("_seen_path memory profile get' -l detail\n");
    expect(script).toContain("_seen_path memory add' -l timestamp -x");
    expect(script).toContain("_seen_path memory search' -l memory-type -x -a 'observation skill'");
    expect(script).toContain("_seen_path memory event' -l wait\n");
    expect(script).toContain("_seen_path memory list' -l format -x -a 'table json text'");
    expect(script).toContain("_seen_path memory schema delete' -l yes\n");
    expect(script).not.toMatch(/-n '__fish_seen_subcommand_from (?:list|search|support list)'/);
    expect(script).toMatch(/_seen_path models list'\s+-l input/);
    expect(script).toMatch(/_seen_path models search'\s+-l per-page/);
  });
});

describe('completion generate — command-specific values', () => {
  for (const shell of ['bash', 'zsh'] as const) {
    const unavailable =
      process.platform === 'win32' || spawnSync(shell, ['--version']).status !== 0;
    it.skipIf(unavailable)(
      `scopes knowledge and account options before overlapping ${shell} defaults`,
      async () => {
        // Run the generated function: a correct option list can be masked by an earlier case.
        const script = await generateScript(shell);
        const bash = shell === 'bash';
        const harness = bash
          ? `suggest() {
             COMP_WORDS=(qianwenai "$@" "")
             COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
             _qianwenai
             echo "\${COMPREPLY[*]}"
           }`
          : `compadd() { [[ "$1" != -- ]] || shift; answer="$*"; }
           suggest() {
             words=(qianwenai "$@" "")
             CURRENT=\${#words[@]}
             answer=""
             _qianwenai
             print -r -- "$answer"
           }`;
        const result = execFileSync(shell, bash ? ['--norc', '--noprofile'] : ['-f'], {
          encoding: 'utf8',
          env: { PATH: process.env.PATH },
          input: `compdef() { :; }
        ${script}
        ${harness}
        suggest rag create --name demo --type
        suggest rag create --scene
        suggest rag create --sink-type
        suggest rag doc add --index-id kb --chunk-mode
        suggest rag retrieve --rerank-model
        suggest rag create --category-id
        suggest rag chunk update --content
        suggest agent session events --type
        suggest subscription orders --type
        suggest rag monitor --period
        suggest usage summary --period
        suggest usage breakdown --granularity
        suggest usage payg --sort-field
        suggest usage payg --sort-order
        suggest usage payg --page-size
        suggest usage logs --status
        suggest benefit coupon --type
        suggest benefit free-tier --status
        suggest subscription tokenplan seats --seat-type
        suggest subscription tokenplan seats --status
        suggest subscription tokenplan seats --assignment
        `,
        });
        expect(result.trim().split('\n')).toEqual([
          'document table image multimedia',
          'basic_document_qa visual_perception_qa lite_document_qa basic_table_qa image_qa basic_multimedia_qa',
          'DEFAULT BUILT_IN',
          'h1 h2 h3 h4 h5 length page regex',
          'qwen3-rerank qwen3-rerank-hybrid',
          '',
          '',
          '',
          'purchase renew upgrade',
          '1h 6h 24h 7d 30d',
          'today yesterday week month last-month quarter year 1h 3h 6h 24h',
          'minute hour day month quarter',
          'callCount callSuccessCount',
          'asc desc none',
          '10 20 50',
          '0 2xx 4xx 5xx',
          'voucher full-reduction discount',
          'eligible exhausted expired low-balance expiring-soon',
          'standard pro max',
          'active expired refunded all',
          'assigned unassigned',
        ]);
      },
    );
  }

  it.skipIf(process.platform === 'win32')('offers workspace and seat flags in Bash', async () => {
    const script = await generateScript('bash');
    const result = execFileSync('bash', ['--norc', '--noprofile'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      input: `${script}
        suggest() {
          COMP_WORDS=(qianwenai "$@" --)
          COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
          _qianwenai
          echo "\${COMPREPLY[*]}"
        }
        suggest usage summary
        suggest usage breakdown
        suggest usage payg
        suggest usage logs
        suggest usage free-tier
        suggest subscription tokenplan seats
      `,
    });
    const rows = result
      .trim()
      .split('\n')
      .map((row) => row.split(' '));
    for (const row of rows.slice(0, 4)) expect(row).toContain('--workspace');
    expect(rows[2]).toEqual(
      expect.arrayContaining(['--model', '--page', '--page-size', '--sort-field', '--sort-order']),
    );
    expect(rows[4]).not.toContain('--workspace');
    expect(rows[5]).toEqual(
      expect.arrayContaining(['--seat-type', '--status', '--assignment', '--member-id']),
    );
  });

  it('offers workspace and seat flags in Zsh and Fish', async () => {
    const zsh = await generateScript('zsh');
    expect(zsh).toContain('--workspace[');
    expect(zsh).toContain('--sort-field[');
    expect(zsh).toContain('--seat-type[');
    const fish = await generateScript('fish');
    for (const sub of ['summary', 'breakdown', 'payg', 'logs']) {
      expect(fish).toContain(`_seen_path usage ${sub}' -l workspace`);
    }
    expect(fish).not.toContain("_seen_path usage free-tier' -l workspace");
    expect(fish).toMatch(/_seen_path usage payg' -l sort-field .*callCount callSuccessCount/);
    expect(fish).toMatch(/_seen_path benefit coupon' -l type .*voucher full-reduction discount/);
    expect(fish).toMatch(
      /_seen_path subscription tokenplan seats' -l seat-type .*standard pro max/,
    );
  });
});

describe('completion generate — RAG', () => {
  it.skipIf(process.platform === 'win32')(
    'dispatches Bash completions to the right RAG command and repeats file options',
    async () => {
      const script = await generateScript('bash');
      const result = execFileSync('bash', ['--norc', '--noprofile'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
        input: `${script}
        suggest() {
          COMP_WORDS=(qianwenai rag "$@")
          COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
          _qianwenai
          echo "\${COMPREPLY[*]}"
        }
        suggest create --type im
        suggest doc det
        suggest chunk l
        suggest chunk add --request @package.j
        suggest chunk update --no
        suggest chunk delete --chunk-id first --ch
        suggest doc add --enable-headers --ch
        suggest doc st
        suggest doc status --j
        suggest service l
        suggest service list --p
        suggest doc delete --y
        suggest monitor --index-id kb --period ""
        suggest monitor --d
        suggest storage --
        for cmd in "create" "doc add"; do
          suggest $cmd --file a.md --file-id abc --fi
          suggest $cmd --file a.md --file package.j
        done
        `,
      });
      expect(result.trim().split('\n')).toEqual([
        'image',
        'details',
        'list',
        '@package.json',
        '--no-displayed',
        '--chunk-id',
        '--chunk-mode --chunk-size',
        'status',
        '--job-id',
        'list',
        '--page --page-size',
        '--yes',
        '1h 6h 24h 7d 30d',
        '--details',
        '--index-id --api-key --format --help',
        '--file --file-id',
        'package.json',
        '--file --file-id',
        'package.json',
      ]);
    },
  );

  it('offers RAG monitoring periods in Zsh and Fish', async () => {
    const zsh = await generateScript('zsh');
    expect(zsh).toMatch(/== rag .* == monitor .*compadd -- 1h 6h 24h 7d 30d/);
    const fish = await generateScript('fish');
    expect(fish).toContain("_seen_path rag monitor' -l period -x -a '1h 6h 24h 7d 30d'");
    expect(fish).toContain("_seen_path rag storage' -l index-id");
  });

  it('limits Zsh file completion to RAG create and document add', async () => {
    const lines = (await generateScript('zsh')).split('\n').filter((s) => s.includes('== rag ]]'));
    const files = lines.filter((s) => s.includes('--file) _files'));
    expect(files).toHaveLength(2);
    expect(files.some((s) => s.includes('== create ]]'))).toBe(true);
    expect(files.some((s) => s.includes('== doc ]]') && s.includes('== add ]]'))).toBe(true);
    expect(lines.find((s) => s.includes('== status ]]'))).toContain('--job-id --wait');
  });

  it('distinguishes Fish file paths from IDs on both upload commands', async () => {
    const script = await generateScript('fish');
    for (const command of ['rag create', 'rag doc add']) {
      expect(script).toContain(`_seen_path ${command}' -l file -r`);
      expect(script).toContain(`_seen_path ${command}' -l file-id -x`);
      expect(script).toContain(`_seen_path ${command}' -l category-id -x`);
    }
    expect(script).toContain(
      "_seen_path rag create' -l type -x -a 'document table image multimedia'",
    );
    expect(script).toContain("_seen_path rag create' -l scene -x -a 'basic_document_qa ");
    expect(script).toContain("_seen_path rag create' -l sink-type -x -a 'DEFAULT BUILT_IN'");
    expect(script).toContain(
      "_seen_path rag doc add' -l chunk-mode -x -a 'h1 h2 h3 h4 h5 length page regex'",
    );
    expect(script).toContain(
      "_seen_path rag chunk add' -l request -x -a '(__qianwenai_agent_body)'",
    );
    expect(script).toContain("_seen_path rag chunk update' -l no-displayed\n");
    expect(script).toContain("_seen_path rag doc delete' -l yes");
    expect(script).toContain("_seen_path rag service list' -l page-size");
  });

  it('keeps subscription and docs flags out of Fish RAG status and search', async () => {
    const script = await generateScript('fish');
    expect(script).toContain("_seen_path subscription status' -l plan");
    expect(script).toContain("_seen_path docs search' -l language");
    expect(script).not.toContain("__fish_seen_subcommand_from subscription status'");
    expect(script).not.toContain("__fish_seen_subcommand_from docs search'");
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

describe('completion generate — HappyShrimp', () => {
  it('offers Zsh reference files, model and format choices, and paired switches', async () => {
    const script = await generateScript('zsh');
    const music = script.split('\n    music)\n')[1].split('\n      ;;')[0];
    expect(music).toContain(']:id:(happyshrimp-2.0 fun-music-v1)');
    expect(music).toContain(']:format:(mp3 wav)');
    expect(music).toMatch(/'\*--ref-audio\[[^\]]+\]:path:_files'/);
    expect(music).toContain(':lyrics:{compset -P @ && _files}');
    expect(music).toContain('--title[');
    for (const name of ['watermark', 'wait']) {
      expect(music).toContain(`(--${name} --no-${name})--${name}[`);
      expect(music).toContain(`(--${name} --no-${name})--no-${name}[`);
    }
  });

  it('scopes Fish values and repeatable references to music generation', async () => {
    const lines = (await generateScript('fish'))
      .split('\n')
      .filter((s) => s.includes('_seen_path music generate'));
    const option = (name: string) => lines.find((s) => s.includes(`' -l ${name} `));
    expect(option('model')).toContain("-x -a 'happyshrimp-2.0 fun-music-v1'");
    expect(option('audio-format')).toContain("-x -a 'mp3 wav'");
    expect(option('ref-audio')).toMatch(/_seen_path music generate' -l ref-audio .* -r$/);
    expect(option('lyrics')).toContain(" -x -a '(__qianwenai_agent_body)'");
    expect(option('title')).toMatch(/ -x$/);
    for (const name of ['watermark', 'wait']) {
      expect(option(name)).toContain(`not __fish_seen_argument -l ${name} -l no-${name}`);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'completes Bash values, files and unused music flags',
    async () => {
      const script = await generateScript('bash');
      const lines = execFileSync('bash', ['--norc', '--noprofile'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
        input: `${script}
        suggest() {
          COMP_WORDS=(qianwenai music generate "$@")
          COMP_CWORD=$((\${#COMP_WORDS[@]}-1))
          _qianwenai
          echo "\${COMPREPLY[*]}"
        }
        suggest --model ''
        suggest --audio-format ''
        suggest --lyrics @package.j
        suggest --ref-audio package.j
        suggest --no-wait --watermark --ref-audio demo.wav --title demo --
      `,
      })
        .trim()
        .split('\n');
      expect(lines.slice(0, 4)).toEqual([
        'happyshrimp-2.0 fun-music-v1',
        'mp3 wav',
        '@package.json',
        'package.json',
      ]);
      const flags = lines[4].split(' ');
      expect(flags).toContain('--ref-audio');
      expect(flags).toContain('--lyrics');
      for (const flag of ['--title', '--watermark', '--no-watermark', '--wait', '--no-wait']) {
        expect(flags).not.toContain(flag);
      }
    },
  );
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
