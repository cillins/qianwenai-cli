/** Video profiles shared by CLI argument validation, completion and offline discovery. */
import type { VideoCapability } from './media-capability.js';

export const DEFAULT_VIDEO_MODEL = 'happywan';
export const DOCUMENT_MODEL = 'wan3.0-video';
export const VIDEO_MODES = ['auto', 'reference', 'edit', 'extend'] as const;
const standard = ['480P', '720P', '1080P'] as const;
export const VIDEO_RESOLUTIONS: readonly string[] = [...standard, '4K'];
const standardRatios = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const;
export const VIDEO_RATIOS: readonly string[] = [...standardRatios, 'UHD', 'DCI'];
export const VIDEO_DYNAMIC_RANGES: readonly string[] = ['sdr', 'hdr'];
export const VIDEO_OUTPUT_FORMATS: readonly string[] = ['mp4', 'mov'];

export const videoSwitchOptions = [
  ['audio', 'audio', 'Generate a soundtrack (API default)', 'Generate a silent video'],
  ['watermark', 'watermark', 'Add a watermark', 'Disable the watermark (API default)'],
  [
    'promptExtend',
    'prompt-extend',
    'Expand the prompt (Wan 3.0 only, API default)',
    'Disable prompt expansion (Wan 3.0, except documents and links)',
  ],
] as const;

export const videoReferenceOptions = [
  [
    'firstFrame',
    '--first-frame',
    'First frame. Local files use OSS or inline Base64 on supported Token Plan models',
  ],
  ['lastFrame', '--last-frame', 'Last frame. Only HappyWan can use a last frame alone'],
  ['refImage', '--ref-image', 'Reference image, repeat for multiple images'],
  ['refVideo', '--ref-video', 'Reference or source video, repeat for multiple clips'],
  ['refAudio', '--ref-audio', 'Reference audio, repeat for multiple tracks'],
  ['refFile', '--ref-file', 'Wan 3.0 document (mutually exclusive with --ref-link)'],
  ['refLink', '--ref-link', 'Wan 3.0 public webpage URL'],
  ['mode', '--mode', 'auto, reference, edit or extend'],
] as const;

export interface VideoProfile extends VideoCapability {
  family: 'happywan' | 'wan3';
  ratios: readonly string[];
  promptExtend: boolean;
  saveLastFrame: boolean;
  dynamicRanges?: readonly string[];
  outputFormats?: readonly string[];
  duration: { min: number; max: number; auto: true };
  references: {
    last_frame_only: boolean;
    document_or_link: boolean;
    max_images: number;
    max_videos: number;
    max_audios: number;
    max_total: number;
    video_seconds: number;
    audio_seconds: number;
    image_mb: number;
    video_mb: number;
    audio_mb: number;
  };
}

function profile(id: string, family: VideoProfile['family']): VideoProfile {
  const happy = family === 'happywan';
  const supports4K = id === 'happywan-prime';
  return {
    id,
    family,
    textToVideo: true,
    imageToVideo: true,
    resolutions: supports4K ? VIDEO_RESOLUTIONS : standard,
    ratios: supports4K ? VIDEO_RATIOS : standardRatios,
    promptExtend: !happy,
    saveLastFrame: happy,
    ...(happy
      ? {
          dynamicRanges: supports4K ? VIDEO_DYNAMIC_RANGES : ['sdr'],
          outputFormats: VIDEO_OUTPUT_FORMATS,
        }
      : {}),
    duration: { min: 2, max: happy ? 45 : 30, auto: true },
    references: {
      last_frame_only: happy,
      document_or_link: !happy,
      max_images: happy ? 50 : 10,
      max_videos: happy ? 10 : 5,
      max_audios: happy ? 10 : 5,
      max_total: happy ? 70 : 20,
      video_seconds: happy ? 45 : 15,
      audio_seconds: happy ? 45 : 15,
      image_mb: happy ? 30 : 20,
      video_mb: happy ? 200 : 100,
      audio_mb: 15,
    },
    notes: happy
      ? '编辑要求自动时长和自适应画幅。延长仅接受参考视频。'
      : '文档和网页二选一。参考视频输入与输出时长合计不超过 30 秒。',
  };
}

export const VIDEO_MODELS: readonly VideoProfile[] = [
  profile(DEFAULT_VIDEO_MODEL, 'happywan'),
  profile('happywan-prime', 'happywan'),
  profile(DOCUMENT_MODEL, 'wan3'),
  profile('wan3.0-video-prime', 'wan3'),
];

export function findVideoCapability(id: string): VideoProfile | undefined {
  const key = id.trim().toLowerCase();
  return VIDEO_MODELS.find((entry) => entry.id === key);
}
