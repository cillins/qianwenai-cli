import { createApiClient } from '../api/api-client.js';
import { ensureAuthenticated } from '../auth/credentials.js';
import {
  API_PRODUCT_SEARCH,
  API_ACTION_SEARCH_ALL,
  API_PRODUCT_WEBSITE_PORTAL,
  API_ACTION_SEARCH_HUB,
  API_ACTION_GET_HUB_SKILL,
  API_ACTION_GET_HUB_SKILL_DOWNLOAD,
  API_ACTION_HUB_COLLECTION_DOWNLOAD,
} from '../types/api-routes.js';
import { CliError } from '../utils/errors.js';

export function invalidInput(message: string): CliError {
  return new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: 4 });
}

/** One call to the fixed gateway. A retry could duplicate a write. */
export async function callOpenApi(
  product: string,
  action: string,
  params: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<unknown> {
  if (typeof product !== 'string' || !product.trim()) throw invalidInput('--product is required.');
  if (typeof action !== 'string' || !action.trim()) throw invalidInput('--action is required.');
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw invalidInput('--params must be a JSON object.');
  }
  signal?.throwIfAborted();
  const authOptional =
    (product === API_PRODUCT_SEARCH && action === API_ACTION_SEARCH_ALL) ||
    (product === API_PRODUCT_WEBSITE_PORTAL &&
      [
        API_ACTION_SEARCH_HUB,
        API_ACTION_GET_HUB_SKILL,
        API_ACTION_GET_HUB_SKILL_DOWNLOAD,
        API_ACTION_HUB_COLLECTION_DOWNLOAD,
      ].includes(action));
  if (!authOptional) ensureAuthenticated();
  try {
    const result = await createApiClient().callFlatApi({
      product,
      action,
      params,
      authOptional,
      signal,
    });
    if (result === undefined) throw new Error('Missing response data.');
    return result;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    const message = error instanceof Error ? error.message : 'Request failed.';
    throw new CliError({ code: 'API_ERROR', message, exitCode: 1 });
  }
}
