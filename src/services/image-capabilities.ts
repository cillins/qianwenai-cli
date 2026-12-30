import type { ImageCapability } from './media-capability.js';

export const DEFAULT_IMAGE_MODEL = 'qwen-image-3.5';

/** The API constrains pixel area independently of aspect ratio. */
export interface ImageProfile extends ImageCapability {
  minPixels: number;
  maxAspectRatio?: number;
}

export const IMAGE_SIZES = ['1K', '2K'] as const;
const qwen = {
  generate: true,
  edit: true,
  sizes: IMAGE_SIZES,
  minPixels: 512 ** 2,
  maxImages: 6,
};
const currentQwen = { ...qwen, maxAspectRatio: 8 };

/** Only list models with a supported CLI request shape. Keep dated releases out of listings. */
export const IMAGE_MODELS: readonly ImageProfile[] = [
  {
    id: DEFAULT_IMAGE_MODEL,
    ...currentQwen,
    notes:
      '可在 --request 的 parameters 中开启 consistent_edit（需 RGB 参考图）或 force_rgba（透明 PNG），两者互斥。不支持 negative_prompt。',
  },
  { id: 'qwen-image-3.0-pro', ...currentQwen },
  { id: 'qwen-image-3.0', ...currentQwen },
  { id: 'qwen-image-2.1-pro', ...currentQwen },
  { id: 'qwen-image-2.1-turbo', ...currentQwen },
  { id: 'qwen-image-2.0-pro', ...qwen },
  { id: 'qwen-image-2.0', ...qwen },
];

const snapshots = new Set([
  'qwen-image-2.0-pro-2026-06-22',
  'qwen-image-2.0-pro-2026-04-22',
  'qwen-image-2.0-pro-2026-03-03',
  'qwen-image-2.0-2026-03-03',
]);

export function findImageCapability(model: string): ImageProfile | undefined {
  const id = model.trim().toLowerCase();
  if (snapshots.has(id)) return { id, ...qwen };
  return IMAGE_MODELS.find((item) => item.id === id);
}
