import { describe, it, expect } from 'vitest';
import { buildFfmpegArgs, DEFAULT_OPTIONS, type ConvertOptions } from '../src/engine/args';

const find = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('buildFfmpegArgs', () => {
  it('uses H.264 + AAC with documented defaults', () => {
    const a = buildFfmpegArgs('input.webm', 'output.mp4', DEFAULT_OPTIONS);
    expect(a[0]).toBe('-i');
    expect(a[1]).toBe('input.webm');
    expect(find(a, '-c:v')).toBe('libx264');
    expect(find(a, '-c:a')).toBe('aac');
    expect(find(a, '-crf')).toBe('23');
    expect(find(a, '-preset')).toBe('veryfast');
    expect(find(a, '-b:a')).toBe('128k');
    expect(a[a.length - 1]).toBe('output.mp4');
    expect(a).not.toContain('-vf');
    expect(a).not.toContain('-r');
    expect(a).not.toContain('-an');
  });

  it('adds a scale filter for a resolution target', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, resolutionScale: '720p' });
    expect(find(a, '-vf')).toBe('scale=-2:720');
  });

  it('sets framerate when not "keep"', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, fps: 30 });
    expect(find(a, '-r')).toBe('30');
  });

  it('strips audio when requested (no -c:a / -b:a)', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, audio: 'strip' });
    expect(a).toContain('-an');
    expect(a).not.toContain('-c:a');
    expect(a).not.toContain('-b:a');
  });

  it('honors a custom CRF, preset and audio bitrate', () => {
    const opts: ConvertOptions = { crf: 18, preset: 'slow', resolutionScale: 'keep', fps: 'keep', audio: 192 };
    const a = buildFfmpegArgs('in.webm', 'out.mp4', opts);
    expect(find(a, '-crf')).toBe('18');
    expect(find(a, '-preset')).toBe('slow');
    expect(find(a, '-b:a')).toBe('192k');
  });
});
