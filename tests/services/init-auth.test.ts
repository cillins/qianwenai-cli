import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCredentialsCache } from '../../src/auth/credentials.js';
import { executeLoginComplete, readPendingState } from '../../src/auth/login-flow.js';
import {
  getConfigDir,
  getCredentialsPath,
  getDeviceFlowPendingPath,
  getGlobalConfigPath,
} from '../../src/config/paths.js';
import { inspectInitAuth } from '../../src/services/init-auth.js';

const init = { check: false, skipAuth: false };
const check = { check: true, skipAuth: false };
const skip = { check: false, skipAuth: true };
const link = 'https://t.qianwenai.com/activate?code=example';
const fetchMock = vi.fn();
let home: string;

function deviceResponse(verificationUrl = link) {
  return Response.json({
    Success: true,
    Data: { Token: 'private-token', VerificationUrl: verificationUrl, Interval: 5, ExpiresIn: 300 },
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'qianwenai-init-test-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('QIANWEN_KEYRING', 'plaintext');
  vi.stubGlobal('fetch', fetchMock.mockReset());
  clearCredentialsCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearCredentialsCache();
  rmSync(home, { recursive: true, force: true });
});

describe('init authorization', () => {
  it('stays offline during checks and never creates a config directory or device ID', async () => {
    expect(await inspectInitAuth(check)).toEqual({
      auth: { status: 'login_required', server_verified: false },
      api_key: 'missing',
    });
    expect(await inspectInitAuth(skip)).toEqual({
      auth: { status: 'skipped' },
      api_key: 'missing',
    });
    expect(readdirSync(home)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not migrate credentials, prune expired login state or disclose a key during checks', async () => {
    vi.stubEnv('QIANWEN_KEYRING', 'no');
    mkdirSync(getConfigDir());
    const legacy = JSON.stringify({ access_token: 'private-token', expires_at: '2099-01-01' });
    writeFileSync(getCredentialsPath(), legacy);
    writeFileSync(
      getDeviceFlowPendingPath(),
      JSON.stringify({ expires_in: 1, created_at: '2001-01-01' }),
    );
    writeFileSync(getGlobalConfigPath(), JSON.stringify({ model: { api_key: 'private-key' } }));
    expect(await inspectInitAuth(check)).toEqual({
      auth: { status: 'unverified', server_verified: false },
      api_key: 'configured',
    });
    expect(readFileSync(getCredentialsPath(), 'utf8')).toBe(legacy);
    expect(existsSync(getDeviceFlowPendingPath())).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['DASHSCOPE_API_KEY', 'QIANWEN_API_KEY'])('checks only presence of %s', async (name) => {
    vi.stubEnv(name, '  ');
    expect((await inspectInitAuth(skip)).api_key).toBe('missing');
    vi.stubEnv(name, 'private-key');
    expect(await inspectInitAuth(skip)).toEqual({
      auth: { status: 'skipped' },
      api_key: 'configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resumes one private device session and completes through the existing login flow', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(deviceResponse());
    const first = await inspectInitAuth(init);
    expect(first.auth).toEqual({ status: 'pending', verification_url: link, expires_in: 300 });
    expect(readPendingState()).toMatchObject({ token: 'private-token', auth_mode: 'device-flow' });
    if (process.platform !== 'win32')
      expect(statSync(getDeviceFlowPendingPath()).mode & 0o777).toBe(0o600);
    vi.advanceTimersByTime(30_000);
    expect((await inspectInitAuth(init)).auth).toEqual({ ...first.auth, expires_in: 270 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(
      Response.json({
        Success: true,
        Data: {
          Status: 'complete',
          Credentials: { AccessToken: 'private-access-token', ExpireTime: '2099-01-01' },
        },
      }),
    );
    const complete = executeLoginComplete({
      onSuccess: vi.fn(),
      onCodeReceived: vi.fn(),
      onPolling: vi.fn(),
      onError: vi.fn(),
      onExpired: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await complete).toBe(true);
    expect(readPendingState()).toBeNull();
    fetchMock.mockResolvedValueOnce(Response.json({ data: { email: 'private@example.org' } }));
    expect((await inspectInitAuth(init)).auth).toEqual({
      status: 'authenticated',
      server_verified: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not replace a local login on verification failure or echo a server warning', async () => {
    mkdirSync(getConfigDir());
    writeFileSync(
      getCredentialsPath(),
      JSON.stringify({ access_token: 'private-token', expires_at: '2099-01-01' }),
    );
    fetchMock.mockRejectedValueOnce(new Error('warning containing private-token'));
    expect((await inspectInitAuth(init)).auth).toEqual({
      status: 'unverified',
      server_verified: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readPendingState()).toBeNull();
  });

  it('replaces invalid saved links without disclosing them or retaining loose permissions', async () => {
    mkdirSync(getConfigDir());
    writeFileSync(
      getDeviceFlowPendingPath(),
      JSON.stringify({
        token: 'private-token',
        verification_url: 'https://qianwenai.com.example.org/login',
        created_at: new Date().toISOString(),
        expires_in: 600,
        interval: 5,
      }),
      { mode: 0o644 },
    );
    fetchMock.mockResolvedValueOnce(deviceResponse());
    expect((await inspectInitAuth(init)).auth).toEqual({
      status: 'pending',
      verification_url: link,
      expires_in: 300,
    });
    if (process.platform !== 'win32')
      expect(statSync(getDeviceFlowPendingPath()).mode & 0o777).toBe(0o600);
  });

  it.each([
    'http://t.qianwenai.com/device',
    'https://username@t.qianwenai.com/',
    'https://example.org/',
    'invalid',
  ])('never advertises or persists an untrusted URL (%s)', async (url) => {
    fetchMock.mockResolvedValueOnce(deviceResponse(url));
    const { auth } = await inspectInitAuth(init);
    expect(auth.status).toBe('error');
    expect(JSON.stringify(auth)).not.toContain(url);
    expect(readPendingState()).toBeNull();
  });

  it('never forwards a potentially sensitive device API error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('sensitive URL and private-token'));
    expect((await inspectInitAuth(init)).auth).toEqual({
      status: 'error',
      error: 'Device authorization failed.',
    });
  });
});
