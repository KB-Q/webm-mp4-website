// Heuristic conversion-speed model for ffmpeg.wasm (libx264 veryfast).
// Constants are intentionally conservative starting points — tune against real
// measurements collected from the live-ETA path over time.

export const REFERENCE_CORES = 4;
/** MB of input processed per second at REFERENCE_CORES (multi-threaded core). */
export const BASE_THROUGHPUT_MB_PER_SEC = 2.0;
/** Diminishing-returns factor for each thread beyond the first. */
export const CORE_SCALING = 0.6;
/** Range width applied to the midpoint pre-estimate. */
export const RANGE_LOW = 0.6;
export const RANGE_HIGH = 1.8;

export function effectiveThroughputMBs(cores: number): number {
  const c = Math.max(1, Math.floor(cores) || 1);
  const factor = (n: number) => 1 + (n - 1) * CORE_SCALING;
  return BASE_THROUGHPUT_MB_PER_SEC * (factor(c) / factor(REFERENCE_CORES));
}

export interface EstimateRange {
  minSec: number;
  maxSec: number;
}

export function preEstimateSeconds(fileSizeBytes: number, cores: number): EstimateRange {
  const mb = fileSizeBytes / (1024 * 1024);
  const mid = mb / effectiveThroughputMBs(cores);
  return { minSec: mid * RANGE_LOW, maxSec: mid * RANGE_HIGH };
}

export function liveEtaSeconds(progressFraction: number, elapsedSec: number): number | null {
  if (progressFraction <= 0) return null;
  const total = elapsedSec / progressFraction;
  return Math.max(0, total - elapsedSec);
}

export interface ReferenceTable {
  coresList: number[];
  rows: { sizeMB: number; cells: EstimateRange[] }[];
}

export function buildReferenceTable(coresList: number[], sizesMB: number[]): ReferenceTable {
  return {
    coresList,
    rows: sizesMB.map((sizeMB) => ({
      sizeMB,
      cells: coresList.map((cores) => preEstimateSeconds(sizeMB * 1024 * 1024, cores)),
    })),
  };
}
