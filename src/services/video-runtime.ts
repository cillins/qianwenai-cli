// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** Composition seam for the video modality: builds a fully wired VideoService. */

import { setTimeout as sleepFor } from 'timers/promises';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { site, sourceUserAgent } from '../site.js';
import { getConfigValueWithSource } from '../config/manager.js';
import { DashScopeTransport } from '../api/providers/dashscope/transport.js';
import { VideoClient } from '../api/providers/dashscope/video-client.js';
import { TaskClient } from '../api/providers/dashscope/task-client.js';
import { RequestPayloadParser } from './request-payload-parser.js';
import { LayerConflictDetector } from './layer-conflict-detector.js';
import { InvocationEnvelope } from './invocation-envelope.js';
import { createVideoReferenceAssets } from './video-reference-assets.js';
import { ImageDownloader } from './image-downloader.js';
import { AsyncWaiter } from './async-waiter.js';
import { TaskService } from './task-service.js';
import { InvocationCredentialResolver } from './invocation-credential-resolver.js';
import { EndpointResolver } from './endpoint-resolver.js';
import { VideoService } from './video-service.js';
import { createModelDeprecationGuard } from './model-deprecation-guard.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

export interface VideoRuntimeOptions {
  apiKey?: string;
  endpoint?: string;
  silentGuard?: boolean;
}

function createVideoSession(options: VideoRuntimeOptions) {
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
    commandType: 'video-generate',
    userAgent: sourceUserAgent(),
  });
  const taskService = new TaskService({
    client: new TaskClient({ transport }),
    waiter: new AsyncWaiter({ sleep: (ms) => sleepFor(ms), now: () => Date.now() }),
    envelope: new InvocationEnvelope(),
  });

  return {
    client: new VideoClient({ transport }),
    taskService,
    referenceAssets: createVideoReferenceAssets(token),
    deprecationGuard: createModelDeprecationGuard({ silent: options.silentGuard }),
  };
}

export function createVideoService(options: VideoRuntimeOptions = {}): VideoService {
  // Report invalid parameter combinations before requesting API credentials.
  let session: ReturnType<typeof createVideoSession> | undefined;
  const getSession = () => (session ??= createVideoSession(options));

  const parser = new RequestPayloadParser({
    readFile: (path) => readFileSync(path, 'utf-8'),
    readStdin: () => readFileSync(0, 'utf-8'),
  });

  const downloader = new ImageDownloader({
    fetchBytes: async (url) => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new CliError({
          code: 'NETWORK_ERROR',
          message: `Failed to download video (${response.status}): ${url}`,
          exitCode: EXIT_CODES.NETWORK_ERROR,
        });
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    writeFile: (path, bytes) => writeFileSync(path, bytes),
    ensureDir: (dir) => mkdirSync(dir, { recursive: true }),
    fileExists: (path) => existsSync(path),
    isDirectory: (path) => existsSync(path) && statSync(path).isDirectory(),
  });

  return new VideoService({
    parser,
    conflictDetector: new LayerConflictDetector(),
    downloader,
    referenceAssets: {
      resolve: (...args) => getSession().referenceAssets.resolve(...args),
    },
    get taskService() {
      return getSession().taskService;
    },
    get client() {
      return getSession().client;
    },
    get deprecationGuard() {
      return getSession().deprecationGuard;
    },
  });
}
