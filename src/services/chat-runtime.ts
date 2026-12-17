// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** Composition seam for the chat modality: builds a fully wired ChatService. */

import { readFileSync } from 'fs';
import { site, sourceUserAgent } from '../site.js';
import { getConfigValueWithSource } from '../config/manager.js';
import { DashScopeTransport } from '../api/providers/dashscope/transport.js';
import { ChatClient } from '../api/providers/dashscope/chat-client.js';
import { MappingRegistry } from '../api/providers/mapping-registry.js';
import { RequestPayloadParser } from './request-payload-parser.js';
import { LayerConflictDetector } from './layer-conflict-detector.js';
import { InvocationEnvelope } from './invocation-envelope.js';
import { DefaultModelResolver } from './default-model-resolver.js';
import { createImageAssetPolicy } from './image-asset-policy.js';
import {
  InvocationCredentialResolver,
  API_KEY_ENV_NAME,
} from './invocation-credential-resolver.js';
import { EndpointResolver } from './endpoint-resolver.js';
import { ChatService, registerChatMappings } from './chat-service.js';
import { createModelDeprecationGuard } from './model-deprecation-guard.js';

const DEFAULT_CHAT_MODEL = 'qwen3.8-max';

export interface ChatRuntimeOptions {
  apiKey?: string;
  endpoint?: string;
  silentGuard?: boolean;
}

export function createChatService(options: ChatRuntimeOptions = {}): ChatService {
  const credentialResolver = new InvocationCredentialResolver({
    readEnv: (name) => process.env[name],
    readConfig: () => {
      const entry = getConfigValueWithSource('model.api_key');
      return entry.source === 'global' ? entry.value : undefined;
    },
  });

  const endpointResolver = new EndpointResolver({
    readEnv: (name) => process.env[name],
    readConfig: () => {
      const entry = getConfigValueWithSource('model.endpoint');
      return entry.source === 'global' ? entry.value : undefined;
    },
  });

  const token = credentialResolver.resolve(options.apiKey).token;
  const baseUrl = endpointResolver.resolve(options.endpoint, token);
  const transport = new DashScopeTransport({
    baseUrl,
    token,
    channel: site.sourceChannel,
    commandType: 'chat-create',
    userAgent: sourceUserAgent(),
  });
  const client = new ChatClient({ transport });

  const parser = new RequestPayloadParser({
    readFile: (path) => readFileSync(path, 'utf-8'),
    readStdin: () => readFileSync(0, 'utf-8'),
  });

  const registry = new MappingRegistry();
  registerChatMappings(registry);

  const modelResolver = new DefaultModelResolver({
    fetchMapping: async () => ({ [`chat create:chat`]: DEFAULT_CHAT_MODEL }),
    readCache: () => null,
    writeCache: () => {},
  });

  const assetPolicy = createImageAssetPolicy(token, 'chat');

  return new ChatService({
    parser,
    conflictDetector: new LayerConflictDetector(),
    modelResolver,
    registry,
    assetPolicy,
    envelope: new InvocationEnvelope(),
    client,
    context: () => ({ site: site.key, account: API_KEY_ENV_NAME }),
    deprecationGuard: createModelDeprecationGuard({ silent: options.silentGuard }),
  });
}
