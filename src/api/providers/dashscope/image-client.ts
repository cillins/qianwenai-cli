import type { DashScopeTransport } from './transport.js';
import { MULTIMODAL_GENERATION_PATH } from './endpoints.js';

export const IMAGE_SYNTHESIS_PATH = MULTIMODAL_GENERATION_PATH;

export interface ImageClientDeps {
  transport: DashScopeTransport;
}

export class ImageClient {
  constructor(private readonly deps: ImageClientDeps) {}

  async generate(
    body: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    return this.deps.transport.request<Record<string, unknown>>({
      path: IMAGE_SYNTHESIS_PATH,
      method: 'POST',
      body,
      ...(extraHeaders ? { headers: extraHeaders } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  }
}
