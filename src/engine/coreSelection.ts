export type CoreMode = 'mt' | 'st';

/**
 * Picks which ffmpeg core to load.
 *
 * The multi-threaded core (`@ffmpeg/core-mt`) currently hangs at frame=1 during
 * libx264 encoding (see the spec's implementation finding), so single-threaded
 * is the default. mt is only selected when a caller explicitly opts in via
 * `attemptMt` AND the page is cross-origin isolated (SharedArrayBuffer available).
 * When a fixed mt core ships, flip the default by passing `attemptMt: true`.
 */
export function selectCore(isolated: boolean, attemptMt = false): CoreMode {
  return attemptMt && isolated ? 'mt' : 'st';
}

export interface CoreAssetPaths {
  coreURL: string;
  wasmURL: string;
  workerURL?: string;
}

export function coreAssetPaths(mode: CoreMode): CoreAssetPaths {
  const base = `/ffmpeg/${mode}`;
  const paths: CoreAssetPaths = {
    coreURL: `${base}/ffmpeg-core.js`,
    wasmURL: `${base}/ffmpeg-core.wasm`,
  };
  if (mode === 'mt') paths.workerURL = `${base}/ffmpeg-core.worker.js`;
  return paths;
}
