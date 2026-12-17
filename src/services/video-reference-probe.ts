import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, statSync } from 'node:fs';
import { findVideoCapability } from './video-capabilities.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

interface Stream {
  codec_type: string;
  codec_name?: string;
  duration?: string;
  avg_frame_rate?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
}

interface Probe {
  streams: Stream[];
  format?: { duration?: string; tags?: { major_brand?: string } };
}

function probe(path: string, video: boolean): Probe | undefined {
  if (/^[/\\]{2}/.test(path) || (/^[a-z][\w+.-]*:/i.test(path) && !/^[a-z]:[/\\]/i.test(path))) {
    return;
  }
  let fd: number | undefined;
  try {
    if (!statSync(path).isFile()) return;
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return;
    // Only permit the inherited seekable file descriptor. No paths, network or playlists.
    const args = [
      '-protocol_whitelist',
      'fd',
      '-format_whitelist',
      video ? 'mov' : 'wav,mp3',
      '-show_entries',
      'stream=codec_type,codec_name,duration,avg_frame_rate,width,height:stream_disposition=attached_pic:format=duration:format_tags=major_brand',
      '-of',
      'json',
      '-i',
      'fd:',
    ];
    const result = spawnSync('ffprobe', args, {
      shell: false,
      windowsHide: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: [fd, 'pipe', 'ignore'],
      timeout: 2000,
      killSignal: 'SIGKILL',
      maxBuffer: 16384,
      encoding: 'utf8',
    });
    if (result.error || result.status !== 0) return;
    const data: Probe = JSON.parse(result.stdout);
    if (Array.isArray(data?.streams)) return data;
  } catch {
    // Missing ffprobe, unsupported input or unreadable metadata stays server-side.
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

export function validateLocalMediaTiming(
  model: string,
  items: readonly { type: string; url: string }[],
  outputSeconds?: number,
): void {
  const profile = findVideoCapability(model);
  if (!profile) return;
  const happy = profile.family === 'happywan';
  const min = happy ? 2 : 1;
  // ffprobe reports six decimal places. Add integer microseconds to preserve exact boundaries.
  const totals = { video: 0, audio: 0 };
  for (const { type, url } of items) {
    if (type !== 'reference_video' && type !== 'reference_audio') continue;
    const kind = type === 'reference_video' ? 'video' : 'audio';
    const max =
      kind === 'video' ? profile.references.video_seconds : profile.references.audio_seconds;
    const data = probe(url, kind === 'video');
    const stream = data?.streams.find(
      (s) => s?.codec_type === kind && !s.disposition?.attached_pic,
    );
    if (!data || !stream) continue;
    const name = kind === 'video' ? '参考视频' : '参考音频';
    const label = `${name} ${JSON.stringify(url)}`;
    const seconds = Number(stream.duration ?? data.format?.duration);
    if (Number.isFinite(seconds) && seconds > 0) {
      if (seconds < min || seconds > max) {
        invalid(`${label} 的时长须为 ${min}-${max} 秒。`);
      }
      totals[kind] += Math.round(seconds * 1_000_000);
      if (totals[kind] > max * 1_000_000) {
        invalid(`${name}总时长不能超过 ${max} 秒。`);
      }
    }
    if (kind !== 'video') continue;
    const { width: w, height: h, codec_name: codec } = stream;
    if (
      w &&
      h &&
      (Math.min(w, h) < 240 || Math.max(w, h) > 4096 || Math.max(w, h) > 8 * Math.min(w, h))
    ) {
      invalid(`${label} 的每边须为 240-4096 像素，长短边之比不能超过 8:1。`);
    }
    const [n, d = 1] = String(stream.avg_frame_rate).split('/').map(Number);
    const fps = n / d;
    if (Number.isFinite(fps) && fps > 0) {
      if (happy && (fps < 24 || fps > 60)) invalid(`${label} 的平均帧率须为 24-60 fps。`);
      if (!happy && fps < 16) invalid(`${label} 的平均帧率须至少为 16 fps。`);
    }
    if (happy) {
      if (codec && codec !== 'h264' && codec !== 'hevc') {
        invalid(`${label} 须使用 H.264 或 H.265 视频编码。`);
      }
      const audio = data.streams.find((s) => s?.codec_type === 'audio')?.codec_name;
      if (typeof audio === 'string' && audio !== 'aac' && audio !== 'mp3') {
        const brand = String(data.format?.tags?.major_brand ?? '').trim();
        if (!audio.startsWith('pcm_') || (brand && brand !== 'qt')) {
          invalid(`${label} 须使用 AAC 或 MP3 音频编码，MOV 也可使用 PCM。`);
        }
      }
    }
  }
  if (
    !happy &&
    totals.video > 0 &&
    outputSeconds !== undefined &&
    outputSeconds > 0 &&
    totals.video + outputSeconds * 1_000_000 > 30_000_000
  ) {
    invalid('万相 3.0 参考视频总时长与 --duration 之和不能超过 30 秒。');
  }
}
