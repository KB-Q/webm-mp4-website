export type ResolutionScale = 'keep' | '1080p' | '720p' | '480p';

export interface ConvertOptions {
  /** Constant Rate Factor; lower = higher quality. */
  crf: number;
  /** x264 speed/size preset. */
  preset: string;
  resolutionScale: ResolutionScale;
  /** Output framerate, or 'keep' to leave unchanged. */
  fps: number | 'keep';
  /** Audio bitrate in kbps, or 'strip' to drop audio. */
  audio: number | 'strip';
}

export const DEFAULT_OPTIONS: ConvertOptions = {
  crf: 23,
  preset: 'veryfast',
  resolutionScale: 'keep',
  fps: 'keep',
  audio: 128,
};

const SCALE_HEIGHT: Record<Exclude<ResolutionScale, 'keep'>, number> = {
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

export function buildFfmpegArgs(input: string, output: string, opts: ConvertOptions): string[] {
  const args: string[] = ['-i', input];

  // Video
  args.push('-c:v', 'libx264', '-crf', String(opts.crf), '-preset', opts.preset);
  if (opts.resolutionScale !== 'keep') {
    // -2 keeps aspect ratio and guarantees an even width (required by libx264).
    args.push('-vf', `scale=-2:${SCALE_HEIGHT[opts.resolutionScale]}`);
  }
  if (opts.fps !== 'keep') {
    args.push('-r', String(opts.fps));
  }

  // Audio
  if (opts.audio === 'strip') {
    args.push('-an');
  } else {
    args.push('-c:a', 'aac', '-b:a', `${opts.audio}k`);
  }

  // Faststart so the MP4 plays immediately in the preview <video>.
  args.push('-movflags', '+faststart');

  args.push(output);
  return args;
}
