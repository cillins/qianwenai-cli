// HTTP methods and path templates from the published Agent Studio OpenAPI operations.
// Exercise the CLI parser and real transport, intercepting fetch before any network I/O.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { managedOperations } from '../../src/managed-agent.js';
import { runCommand } from '../integration/helpers.js';

const endpoints = readFileSync(new URL('../../scripts/agent-coverage.txt', import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((row) => {
    const words = row.split(' ');
    return { name: words.slice(0, -2).join(' '), method: words.at(-2), path: words.at(-1)! };
  });
const inputs: Record<string, string> = {
  'agent create': '--name demo --model model',
  'agent update': '--name demo --model model --version 1 --yes',
  'agent env create': '--name sandbox',
  'agent env update': '--name new',
  'agent session create': '--agent-id a --env-id e',
  'agent session update': '--title example',
  'agent session send': '--message test',
  'agent session resource create': '--file-id f --mount-path /uploads/demo.csv',
  'agent deployment create': '--name daily --agent-id a --env-id e --message test',
  'agent deployment update': '--description example',
  'agent skill create': '--file-id f',
  'agent skill upload-version': '--file-id f',
  'agent vault create': '--name example',
  'agent vault update': '--name example',
  'agent credential update': '--name example',
  'agent webhook create': '--url https://example.com/hook --event session.updated',
  'agent webhook update': '--event session.updated',
  'agent usage summary': '--session-id s',
  'agent usage trend': '--from 2026-12-01T00:00:00Z --to 2026-12-02T00:00:00Z',
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Managed Agent REST routes', () => {
  it('maps each published operation to exactly one CLI command', () => {
    expect(new Set(endpoints.map((r) => r.method + ' ' + r.path)).size).toBe(72);
    expect(managedOperations.map((op) => op.name).sort()).toEqual(
      endpoints.map((r) => r.name).sort(),
    );
  });
  it.for(endpoints)('$name', async ({ name, path, method }, { onTestFinished }) => {
    const flags: string[] = [];
    const resolved = path.replace(/\{(\w+)\}/g, (_, id: string) => {
      const aliases: Record<string, string> = {
        environment_id: 'env-id',
        deployment_run_id: 'run-id',
        id: 'webhook-id',
      };
      const value = id === 'version' ? '1.0' : 'sample_' + id;
      flags.push('--' + (aliases[id] ?? id.replaceAll('_', '-')), value);
      return value;
    });
    if (inputs[name]) flags.push(...inputs[name].split(' '));
    if (/ (archive|delete|pause|unpause|run|enable|disable|reset-secret|test)$/.test(name))
      flags.push('--yes');
    const http = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', http);
    vi.stubEnv('QIANWEN_API_KEY', 'offline-route-key');
    const json: Record<string, unknown> = { id: 'example', data: [] };
    if (name === 'agent session stream') {
      http.mockResolvedValueOnce(
        new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
      );
    }
    if (
      [
        'agent file upload',
        'agent file download',
        'agent skill download',
        'agent credential create',
        'agent webhook create',
        'agent webhook reset-secret',
      ].includes(name)
    ) {
      const dir = mkdtempSync(join(tmpdir(), 'agent-routes-'));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const file = join(dir, 'sample.json');
      if (name === 'agent credential create' || name === 'agent file upload') {
        writeFileSync(
          file,
          JSON.stringify({
            auth: { type: 'environment_variable', secret_name: 'DEMO', secret_value: 'demo' },
          }),
        );
        if (name === 'agent file upload') flags.push('--file', file);
        else flags.push('--body', '@' + file);
      } else if (name.endsWith(' download')) {
        flags.push('--output', file);
        if (name === 'agent skill download')
          http.mockResolvedValueOnce(
            Response.json({ file_url: 'https://test.oss-cn-beijing.aliyuncs.com/example.zip' }),
          );
        http.mockResolvedValueOnce(new Response(new Uint8Array([1, 2])));
      } else {
        flags.push('--secret-out', file);
        json.signing_secret = 'offline';
      }
    }
    http.mockResolvedValueOnce(Response.json(json));
    const result = await runCommand([...name.split(' '), ...flags, '--format', 'json']);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(http).toHaveBeenCalledTimes(name === 'agent skill download' ? 2 : 1);
    expect(String(http.mock.calls[0][0])).toBe(
      'https://cn-beijing.maas.qianwenaiapi.com/api/v1/agentstudio' + resolved,
    );
    expect(http.mock.calls[0][1]?.method).toBe(method);
    expect(http.mock.calls[0][1]?.redirect).toBe('error');
  });
});
