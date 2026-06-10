import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { buildFfmpegArgs, type ConvertOptions } from './args';
import { selectCore, coreAssetPaths, type CoreMode } from './coreSelection';

export interface LoadedEngine {
  ffmpeg: FFmpeg;
  mode: CoreMode;
}

async function loadCore(ffmpeg: FFmpeg, mode: CoreMode): Promise<void> {
  const paths = coreAssetPaths(mode);
  // Fetch core assets as blob URLs. The ffmpeg worker dynamically import()s the
  // core script; pointing it at a /public path makes Vite's dev server try to
  // transform a static file (which errors). Blob URLs come from a plain fetch,
  // so they bypass that path in dev and work identically in production.
  const config: { coreURL: string; wasmURL: string; workerURL?: string } = {
    coreURL: await toBlobURL(paths.coreURL, 'text/javascript'),
    wasmURL: await toBlobURL(paths.wasmURL, 'application/wasm'),
  };
  if (paths.workerURL) {
    config.workerURL = await toBlobURL(paths.workerURL, 'text/javascript');
  }
  await ffmpeg.load(config);
}

/** Max time the mt verification probe encode may take before we give up on mt. */
const MT_PROBE_TIMEOUT_MS = 8000;

/**
 * Verifies the multi-threaded core can actually *encode*, not just load. The mt
 * core can load successfully yet hang at frame=1 during libx264 encoding (the
 * known pthread defect). We run a tiny timed test encode; if it doesn't finish,
 * mt is considered broken. Any error or timeout resolves to false (→ use st).
 */
async function mtEncodeWorks(ffmpeg: FFmpeg): Promise<boolean> {
  const probe = ffmpeg
    .exec(
      // Generate 2 frames of test video and encode them with libx264.
      ['-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=2:duration=1',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-frames:v', '2', '-y', 'probe.mp4'],
      MT_PROBE_TIMEOUT_MS,
    )
    .then((code) => code === 0)
    .catch(() => false);
  // Defense-in-depth: never block longer than the probe timeout, even if exec's
  // own timeout fails to fire.
  const guard = new Promise<boolean>((resolve) =>
    setTimeout(() => resolve(false), MT_PROBE_TIMEOUT_MS + 2000),
  );
  return Promise.race([probe, guard]);
}

/**
 * Creates and loads an ffmpeg instance.
 *
 * Single-threaded is the default because the multi-threaded core currently hangs
 * during encoding (see spec implementation finding). The mt path is retained but
 * gated: pass `attemptMt: true` to try it. Even then, mt is only used if it loads
 * AND passes a real timed encode probe; otherwise we silently fall back to st.
 * When a fixed mt core ships, flip the call site to `attemptMt: true`.
 */
export async function createEngine(
  isolated: boolean = globalThis.crossOriginIsolated === true,
  attemptMt = false,
): Promise<LoadedEngine> {
  if (selectCore(isolated, attemptMt) === 'mt') {
    const mt = new FFmpeg();
    try {
      await loadCore(mt, 'mt');
      if (await mtEncodeWorks(mt)) {
        return { ffmpeg: mt, mode: 'mt' };
      }
    } catch {
      /* mt load failed — fall through to single-threaded */
    }
    try {
      mt.terminate(); // kill the (possibly stuck) mt worker before retrying st
    } catch {
      /* ignore */
    }
  }

  const ffmpeg = new FFmpeg();
  await loadCore(ffmpeg, 'st');
  return { ffmpeg, mode: 'st' };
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
