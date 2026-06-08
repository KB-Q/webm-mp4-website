import { describe, it, expect } from 'vitest';
import { selectCore, coreAssetPaths } from '../src/engine/coreSelection';

describe('selectCore', () => {
  it('chooses multi-threaded when cross-origin isolated', () => {
    expect(selectCore(true)).toBe('mt');
  });
  it('falls back to single-threaded when not isolated', () => {
    expect(selectCore(false)).toBe('st');
  });
});

describe('coreAssetPaths', () => {
  it('includes a worker URL for the mt core', () => {
    const p = coreAssetPaths('mt');
    expect(p.coreURL).toBe('/ffmpeg/mt/ffmpeg-core.js');
    expect(p.wasmURL).toBe('/ffmpeg/mt/ffmpeg-core.wasm');
    expect(p.workerURL).toBe('/ffmpeg/mt/ffmpeg-core.worker.js');
  });
  it('omits the worker URL for the st core', () => {
    const p = coreAssetPaths('st');
    expect(p.coreURL).toBe('/ffmpeg/st/ffmpeg-core.js');
    expect(p.wasmURL).toBe('/ffmpeg/st/ffmpeg-core.wasm');
    expect(p.workerURL).toBeUndefined();
  });
});
