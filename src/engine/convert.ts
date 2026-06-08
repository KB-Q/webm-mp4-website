import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import { buildFfmpegArgs, type ConvertOptions } from './args';
import { selectCore, coreAssetPaths, type CoreMode } from './coreSelection';

export interface LoadedEngine {
  ffmpeg: FFmpeg;
  mode: CoreMode;
}

async function loadCore(ffmpeg: FFmpeg, mode: CoreMode): Promise<void> {
  const paths = coreAssetPaths(mode);
  await ffmpeg.load(paths);
}

/**
 * Creates and loads an ffmpeg instance. Prefers the multi-threaded core when the
 * page is cross-origin isolated; if that load fails, falls back to single-threaded.
 */
export async function createEngine(
  isolated: boolean = globalThis.crossOriginIsolated === true,
): Promise<LoadedEngine> {
  const ffmpeg = new FFmpeg();
  let mode = selectCore(isolated);
  try {
    await loadCore(ffmpeg, mode);
  } catch (err) {
    if (mode === 'mt') {
      mode = 'st';
      await loadCore(ffmpeg, 'st');
    } else {
      throw err;
    }
  }
  return { ffmpeg, mode };
}

export interface ConversionError extends Error {
  kind: 'oom' | 'failed';
}

function classifyError(err: unknown): ConversionError {
  const message = err instanceof Error ? err.message : String(err);
  const oom = /memory|allocation|out of bounds|abort/i.test(message);
  const e = new Error(message) as ConversionError;
  e.kind = oom ? 'oom' : 'failed';
  return e;
}

/**
 * Converts a WebM File to an MP4 Blob. `onProgress` receives a 0..1 fraction.
 */
export async function convert(
  engine: LoadedEngine,
  file: File,
  opts: ConvertOptions,
  onProgress: (fraction: number) => void,
): Promise<Blob> {
  const { ffmpeg } = engine;
  const handler = ({ progress }: { progress: number }) => {
    onProgress(Math.min(1, Math.max(0, progress)));
  };
  ffmpeg.on('progress', handler);
  try {
    await ffmpeg.writeFile('input.webm', await fetchFile(file));
    await ffmpeg.exec(buildFfmpegArgs('input.webm', 'output.mp4', opts));
    const data = await ffmpeg.readFile('output.mp4');
    // data is a Uint8Array (possibly SharedArrayBuffer-backed under the mt core).
    // Copy into a fresh ArrayBuffer-backed array so it's a valid BlobPart.
    const bytes = new Uint8Array(data as Uint8Array);
    return new Blob([bytes], { type: 'video/mp4' });
  } catch (err) {
    throw classifyError(err);
  } finally {
    ffmpeg.off('progress', handler);
  }
}
