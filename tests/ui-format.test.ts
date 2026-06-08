import { describe, it, expect } from 'vitest';
import { formatDuration, formatBytes } from '../src/ui/format';

describe('formatDuration', () => {
  it('formats sub-minute durations', () => {
    expect(formatDuration(5)).toBe('5s');
    expect(formatDuration(45)).toBe('45s');
  });
  it('formats minutes and seconds', () => {
    expect(formatDuration(90)).toBe('1m 30s');
    expect(formatDuration(125)).toBe('2m 5s');
  });
  it('rounds fractional seconds', () => {
    expect(formatDuration(5.7)).toBe('6s');
  });
});

describe('formatBytes', () => {
  it('formats KB and MB', () => {
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(5.5 * 1024 * 1024)).toBe('5.5 MB');
  });
  it('formats GB', () => {
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.0 GB');
  });
});
