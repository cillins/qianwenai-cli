import { existsSync } from 'node:fs';
import { createClient } from '../api/client.js';
import { isKeychainAvailable, readFromKeychain } from '../auth/keychain.js';
import { readPendingState, writePendingState } from '../auth/login-flow.js';
import { readGlobalConfig } from '../config/manager.js';
import { getCredentialsPath } from '../config/paths.js';
import { InvocationCredentialResolver } from './invocation-credential-resolver.js';

export interface InitAuthResult {
  auth: {
    status: 'authenticated' | 'login_required' | 'pending' | 'skipped' | 'unverified' | 'error';
    server_verified?: boolean;
    verification_url?: string;
    expires_in?: number;
    error?: string;
  };
  api_key: 'configured' | 'missing';
}

function inspectKey(): InitAuthResult['api_key'] {
  try {
    new InvocationCredentialResolver({
      readEnv: (name) => process.env[name],
      readConfig: (key) => readGlobalConfig()[key],
    }).resolve();
    return 'configured';
  } catch {
    return 'missing';
  }
}

// An agent may offer to open this URL. Validate even previously saved links.
function verificationUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === 'qianwenai.com' || url.hostname.endsWith('.qianwenai.com'))
    ) {
      return url.href;
    }
  } catch {
    // Ignore malformed pending sessions.
  }
  return undefined;
}

async function inspectLogin(check: boolean): Promise<InitAuthResult['auth']> {
  if (check) {
    // Normal credential resolution can migrate legacy files. Do not decrypt,
    // refresh, or prune pending sessions during a read-only inspection.
    const present =
      existsSync(getCredentialsPath()) || (isKeychainAvailable() && readFromKeychain());
    return { status: present ? 'unverified' : 'login_required', server_verified: false };
  }

  const client = await createClient();
  const status = await client.getAuthStatus();
  if (status.authenticated) {
    return {
      status: status.server_verified ? 'authenticated' : 'unverified',
      server_verified: status.server_verified,
    };
  }

  const previous = readPendingState();
  if (previous) {
    const url = verificationUrl(previous.verification_url);
    const elapsed = (Date.now() - Date.parse(previous.created_at)) / 1000;
    const remaining = Math.ceil(previous.expires_in - elapsed);
    if (url && previous.token && elapsed >= 0 && Number.isFinite(remaining) && remaining > 0) {
      return { status: 'pending', verification_url: url, expires_in: remaining };
    }
  }

  const init = await client.loginInit({ isInteractiveTty: false });
  const url = verificationUrl(init.verification_url);
  if (!url || !init.token || !Number.isFinite(init.expires_in) || init.expires_in <= 0) {
    return { status: 'error', error: 'Invalid device authorization response.' };
  }
  writePendingState(init);
  return { status: 'pending', verification_url: url, expires_in: init.expires_in };
}

export async function inspectInitAuth(options: {
  check: boolean;
  skipAuth: boolean;
}): Promise<InitAuthResult> {
  const api_key = inspectKey();
  if (options.skipAuth) return { auth: { status: 'skipped' }, api_key };
  try {
    return { auth: await inspectLogin(options.check), api_key };
  } catch {
    // Network errors can contain the authorization URL or echoed credentials.
    return { auth: { status: 'error', error: 'Device authorization failed.' }, api_key };
  }
}
