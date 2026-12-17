import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';
import { authRequiredError } from '../../src/utils/errors.js';
import { ensureAuthenticated } from '../../src/auth/credentials.js';

vi.mock('../../src/auth/credentials.js', async (load) => ({
  ...(await load<typeof import('../../src/auth/credentials.js')>()),
  ensureAuthenticated: vi.fn(),
  resolveCredentials: () => ({ access_token: 'test-token' }),
}));

const call = (...args: string[]) => runCommand(['api', 'call', '--format', 'json', ...args]);
const action = ['--product', 'AliyunDeliveryService', '--action', 'ListModelSeries'];
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api call', () => {
  it.each(
    [
      [],
      ['--action', 'test'],
      ['--product', 'abc'],
      [...action, '--params', 'null'],
      [...action, '--params', '[]'],
      [...action, '--params', 'bad'],
      [...action, '--params'],
    ].map((args) => ({ args })),
  )('validates $args before login', async ({ args }) => {
    const result = await call(...args);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(ensureAuthenticated).not.toHaveBeenCalled();
  });
  it('requires login for arbitrary operations, including unknown public product actions', async () => {
    vi.mocked(ensureAuthenticated).mockImplementationOnce(() => {
      throw authRequiredError();
    });
    const result = await call('--product', 'aliyun-search-maas', '--action', 'Other');
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr).error.code).toBe('AUTH_REQUIRED');
  });
  it('passes flattened parameters to the fixed host and outputs only business data', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ code: '200', data: { items: ['foo'] } }));
    vi.stubGlobal('fetch', fetch);
    const result = await call(
      ...action,
      '--params',
      '{"n":3,"nested":[1],"url":"https://example.org"}',
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ items: ['foo'] });
    const [url, req] = fetch.mock.calls[0];
    expect(url).toBe('https://cli.qianwenai.com/data/v2/api.json');
    expect(req.headers.Authorization).toBe('Bearer test-token');
    expect(JSON.parse(req.body)).toMatchObject({
      product: action[1],
      action: action[3],
      params: { n: '3', nested: '[1]', url: 'https://example.org' },
    });
  });
  it('never retries an unsuccessful call', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ code: '403', message: 'Denied' }));
    vi.stubGlobal('fetch', fetch);
    const result = await call(...action);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr).error.code).toBe('API_ERROR');
  });
});
