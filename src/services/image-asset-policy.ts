import { existsSync, readFileSync, statSync } from 'node:fs';
import { AssetPolicy } from './asset-policy.js';
import { isTokenPlanToken } from './endpoint-resolver.js';
import { assertLocalUploadSupported, OssUploader } from './oss-uploader.js';
import { tokenPlanImageDataUrl, type ImageUse } from './token-plan-image.js';

/** Select delivery once from the resolved credential. Never retry under a different key. */
export function createImageAssetPolicy(token: string, use: ImageUse): AssetPolicy {
  const uploader = new OssUploader();
  return new AssetPolicy({
    fileExists: (path) => existsSync(path) && statSync(path).isFile(),
    imageDataUrl: isTokenPlanToken(token)
      ? (path, model) => tokenPlanImageDataUrl(use, model, path)
      : undefined,
    readFileBytes: (path) => {
      // Reject other kinds of input (e.g. chat --video) before reading them for OSS.
      assertLocalUploadSupported(token);
      return readFileSync(path);
    },
    uploadTemp: async ({ path, model }) =>
      (await uploader.upload(path, { model, apiKey: token })).ossUrl,
    readCache: () => null,
    writeCache: () => {},
  });
}
