import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';

const http = vi.fn<typeof fetch>();
const now = 1772375696; // 2026-03-01 22:34:56 in Beijing
const day = 86_400;
const index = ['--index-id', 'kb-1'];
const run = (...args: string[]) => runCommand(['rag', ...args, '--format', 'json']);
const windows = [
  {
    windowRange: now - 60,
    windowRangeEnd: now,
    peakQpsInWindowRange: 4,
    totalRequests: 20,
    successData: { totalRequests: 17 },
    limitData: { totalRequests: 2 },
    failData: { totalRequests: 1 },
  },
];
const metrics = {
  pipelineCommercialType: 'standard',
  storageMonitorData: { indexStorageUsage: 1.25, indexStorageLimit: 10 },
  qpsMonitorData: {
    peakQps: 9,
    totalRequests: 123,
    avgQpsOfActiveSeconds: 2.5,
    monitorData: windows,
  },
};
const summary = {
  index_id: 'kb-1',
  edition: 'standard',
  storage: { used_gb: 1.25, limit_gb: 10, remaining_gb: 8.75, usage_percent: 12.5 },
  request_id: 'monitor-id-42',
};
const reply = (data: unknown = metrics) =>
  http.mockResolvedValueOnce(
    Response.json({ code: 'Success', status_code: 200, data, request_id: 'monitor-id-42' }),
  );

function expectRequest(from: number, to: number, key = 'offline-key') {
  expect(http).toHaveBeenCalledTimes(1);
  const [url, init] = http.mock.calls[0];
  expect(String(url)).toBe('https://maas.qianwenaiapi.com/api/v1/indices/rag/index/monitor');
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + key);
  expect(JSON.parse(String(init?.body))).toEqual({
    indexId: 'kb-1',
    startTimestamp: String(from),
    endTimestamp: String(to),
  });
}

beforeEach(() => {
  vi.stubEnv('QIANWEN_API_KEY', 'offline-key');
  vi.stubGlobal('fetch', http);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now * 1000 + 987);
});
afterEach(() => {
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('rag monitor and storage', () => {
  it('summarizes the last 24 hours without exposing individual windows by default', async () => {
    reply();
    const result = await run('monitor', ...index, '--api-key', 'override');
    expect(result.exitCode).toBe(0);
    expectRequest(now - day, now, 'override');
    const data = JSON.parse(result.stdout);
    expect(data).toMatchObject({
      ...summary,
      qps: { peak_qps: 9, total_requests: 123, avg_qps_of_active_seconds: 2.5 },
    });
    expect(Date.parse(data.from)).toBe((now - day) * 1000);
    expect(Date.parse(data.to)).toBe(now * 1000);
    expect(data.from).toMatch(/\+08:00$/);
    expect(data.to).toMatch(/\+08:00$/);
    expect(data).not.toHaveProperty('windows');
    expect(result.stdout).not.toContain('monitorData');
  });

  it('returns only the storage summary from a single 24-hour query', async () => {
    reply();
    const result = await run('storage', ...index);
    expect(result.exitCode).toBe(0);
    expectRequest(now - day, now);
    expect(JSON.parse(result.stdout)).toEqual(summary);
  });

  it.each([
    ['1h', 3600],
    ['36h', 36 * 3600],
    ['7d', 7 * day],
    ['30d', 30 * day],
  ] as const)(
    'requests a rolling %s and preserves raw windows with --details',
    async (period, seconds) => {
      reply();
      const result = await run('monitor', ...index, '--period', period, '--details');
      expect(result.exitCode).toBe(0);
      expectRequest(now - seconds, now);
      expect(JSON.parse(result.stdout).windows).toEqual(windows);
    },
  );

  it.each([
    ['2026-02-28', '2026-02-28', 1772208000, 1772294399],
    ['2026-03-01', '2026-03-01', 1772294400, now],
    ['2026-03-01T12:34:56Z', '2026-03-01T22:34:56+08:00', 1772368496, now],
    [String(now - 30 * day), String(now), now - 30 * day, now],
  ] as const)('converts %s to %s into precise Unix seconds', async (from, to, start, end) => {
    reply();
    const result = await run('monitor', ...index, '--from', from, '--to', to);
    expect(result.exitCode).toBe(0);
    expectRequest(start, end);
  });

  it('treats empty arrays as absent measurements', async () => {
    reply({ storageMonitorData: [], qpsMonitorData: [] });
    const result = await run('monitor', ...index, '--details');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ storage: null, qps: null, windows: [] });
  });

  it('preserves storage when the QPS group is missing', async () => {
    reply({ storageMonitorData: metrics.storageMonitorData });
    const result = await run('monitor', ...index);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ storage: summary.storage, qps: null });
  });

  it.each([{}, { qpsMonitorData: { monitorData: [null] } }])(
    'rejects malformed responses with the request ID',
    async (data) => {
      reply(data);
      const result = await run('monitor', ...index, '--details');
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'RAG_RESPONSE_ERROR',
        message: expect.stringContaining('monitor-id-42'),
      });
    },
  );

  it('preserves measured zeroes and avoids dividing by a zero quota', async () => {
    reply({
      storageMonitorData: { indexStorageUsage: 0, indexStorageLimit: 0 },
      qpsMonitorData: { peakQps: 0, totalRequests: 0, avgQpsOfActiveSeconds: 0 },
    });
    const result = await run('monitor', ...index);
    expect(JSON.parse(result.stdout)).toMatchObject({
      storage: { used_gb: 0, limit_gb: 0, usage_percent: null },
      qps: { peak_qps: 0, total_requests: 0, avg_qps_of_active_seconds: 0 },
    });
  });

  it.each(['monitor', 'storage'])('shows storage in GB in rag %s text output', async (command) => {
    reply();
    const result = await runCommand(['rag', command, ...index, '--format', 'text']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('1.25');
    expect(result.stdout).toMatch(/GB/i);
    if (command === 'monitor') expect(result.stdout).toMatch(/QPS/i);
    else expect(result.stdout).not.toMatch(/QPS/i);
  });

  it('shows per-window success, throttle and failure counts in detailed text', async () => {
    reply();
    const result = await runCommand(['rag', 'monitor', ...index, '--details', '--format', 'text']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/22:33:56.*22:34:56.*\b17\s+2\s+1\b/);
  });

  it('reports a service failure with its request ID and redacts the key', async () => {
    http.mockResolvedValueOnce(
      Response.json({ code: 'AccessDenied', message: 'denied offline-key', request_id: 'req-403' }),
    );
    const result = await run('storage', ...index);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('offline-key');
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'AccessDenied',
      message: expect.stringContaining('req-403'),
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it.each(
    [
      ['storage'],
      ['monitor', '--index-id', ' '],
      ...['0h', '1.5d', '15m', '31d', '721h'].map((period) => [
        'monitor',
        ...index,
        '--period',
        period,
      ]),
      ['monitor', ...index, '--from', '2026-02-27'],
      ['monitor', ...index, '--to', '2026-02-28'],
      ['monitor', ...index, '--period', '1d', '--from', '2026-02-27', '--to', '2026-02-28'],
      ['monitor', ...index, '--from', '2026-02-29', '--to', '2026-03-01'],
      ['monitor', ...index, '--from', '2026-02-27T24:00:00Z', '--to', '2026-02-28'],
      ['monitor', ...index, '--from', '1772294400000', '--to', '1772294401000'],
      ['monitor', ...index, '--from', String(now), '--to', String(now)],
      ['monitor', ...index, '--from', '2026-02-28', '--to', '2026-02-27'],
      ['monitor', ...index, '--from', String(now - day), '--to', String(now + 1)],
      ['monitor', ...index, '--from', String(now - 30 * day - 1), '--to', String(now)],
    ].map((args) => ({ args })),
  )('rejects invalid input locally ($args)', async ({ args }) => {
    const result = await run(...args);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(result.stdout).toBe('');
    expect(http).not.toHaveBeenCalled();
  });
});
