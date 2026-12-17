/** Offline metadata for CLI shortcuts. This is independent of account access. */
export interface ImageCapability {
  id: string;
  generate: boolean;
  edit: boolean;
  /** Named presets accepted by --size, in addition to explicit dimensions. */
  sizes: readonly string[];
  maxImages: number;
  notes?: string;
}

export interface VideoCapability {
  id: string;
  textToVideo: boolean;
  imageToVideo: boolean;
  resolutions: readonly string[];
  /** Seconds, including an optional automatic duration (-1). */
  duration?: { min: number; max: number; auto?: boolean } | readonly number[];
  notes?: string;
}
