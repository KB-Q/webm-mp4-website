import { describe, it, expect } from 'vitest';
import {
  effectiveThroughputMBs,
  preEstimateSeconds,
  liveEtaSeconds,
  buildReferenceTable,
  REFERENCE_CORES,
} from '../src/estimator/model';

describe('effectiveThroughputMBs', () => {
  it('returns the base rate at the reference core count', () => {
    expect(effectiveThroughputMBs(REFERENCE_CORES)).toBeGreaterThan(0);
  });
  it('increases with more cores but sub-linearly', () => {
    const t2 = effectiveThroughputMBs(2);
    const t8 = effectiveThroughputMBs(8);
    expect(t8).toBeGreaterThan(t2);
    expect(t8).toBeLessThan(t2 * 4); // 4x cores must not give 4x throughput
  });
  it('treats <1 core as 1', () => {
    expect(effectiveThroughputMBs(0)).toBe(effectiveThroughputMBs(1));
  });
});

describe('preEstimateSeconds', () => {
  it('returns an ordered min < max range', () => {
    const r = preEstimateSeconds(50 * 1024 * 1024, 4);
    expect(r.minSec).toBeGreaterThan(0);
    expect(r.maxSec).toBeGreaterThan(r.minSec);
  });
  it('predicts longer times for bigger files', () => {
    const small = preEstimateSeconds(10 * 1024 * 1024, 4).maxSec;
    const big = preEstimateSeconds(100 * 1024 * 1024, 4).maxSec;
    expect(big).toBeGreaterThan(small);
  });
});

describe('liveEtaSeconds', () => {
  it('returns null before any progress', () => {
    expect(liveEtaSeconds(0, 5)).toBeNull();
  });
  it('estimates remaining time from progress and elapsed', () => {
    // 25% done in 10s => ~30s remaining
    expect(liveEtaSeconds(0.25, 10)).toBeCloseTo(30, 5);
  });
  it('never returns negative', () => {
    expect(liveEtaSeconds(1, 10)).toBe(0);
  });
});

describe('buildReferenceTable', () => {
  it('produces a row per size and a cell per core count', () => {
    const t = buildReferenceTable([2, 4, 8], [25, 100]);
    expect(t.coresList).toEqual([2, 4, 8]);
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0].cells).toHaveLength(3);
    expect(t.rows[0].sizeMB).toBe(25);
  });
});
