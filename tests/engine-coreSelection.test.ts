import { describe, it, expect } from 'vitest';
import { selectCore, coreAssetPaths } from '../src/engine/coreSelection';

describe('selectCore', () => {
  // The mt core currently hangs at frame=1 (see spec implementation finding),
  // so st is the default. mt is only chosen when explicitly attempted AND the
  // page is cross-origin isolated.
  it('defaults to single-threaded (mt not attempted)', () => {
    expect(selectCore(true)).toBe('st');
    expect(selectCore(false)).toBe('st');
  });
  it('chooses multi-threaded only when attempted and isolated', () => {
    expect(selectCore(true, true)).toBe('mt');
  });
  it('stays single-threaded when mt attempted but not isolated', () => {
    expect(selectCore(false, true)).toBe('st');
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
