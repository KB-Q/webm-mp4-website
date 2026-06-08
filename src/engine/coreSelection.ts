export type CoreMode = 'mt' | 'st';

export function selectCore(isolated: boolean): CoreMode {
  return isolated ? 'mt' : 'st';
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
