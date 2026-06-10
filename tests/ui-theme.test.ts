import { describe, it, expect } from 'vitest';
import { nextTheme, type Theme } from '../src/ui/theme';

describe('nextTheme', () => {
  it('toggles light to dark', () => {
    expect(nextTheme('light')).toBe<Theme>('dark');
  });
  it('toggles dark to light', () => {
    expect(nextTheme('dark')).toBe<Theme>('light');
  });
});
