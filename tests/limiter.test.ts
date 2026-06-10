import { describe, it, expect } from 'vitest';
import { createLimiter, FREE_LIMIT } from '../src/limiter/limiter';

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => Array.from(m.keys())[i] ?? null,
    get length() { return m.size; },
  } as Storage;
}

function throwingStorage(): Storage {
  return {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
    clear: () => { throw new Error('blocked'); },
    key: () => { throw new Error('blocked'); },
    length: 0,
  } as Storage;
}

describe('limiter', () => {
  it('starts with the full free allowance', () => {
    const l = createLimiter(memStorage());
    expect(l.remaining()).toBe(FREE_LIMIT);
    expect(l.isExhausted()).toBe(false);
  });

  it('decrements on consume', () => {
    const l = createLimiter(memStorage());
    l.consume();
    expect(l.remaining()).toBe(FREE_LIMIT - 1);
  });

  it('reports exhaustion at the limit and never goes negative', () => {
    const l = createLimiter(memStorage());
    for (let i = 0; i < FREE_LIMIT + 3; i++) l.consume();
    expect(l.remaining()).toBe(0);
    expect(l.isExhausted()).toBe(true);
  });

  it('persists across instances sharing storage', () => {
    const s = memStorage();
    createLimiter(s).consume();
    expect(createLimiter(s).remaining()).toBe(FREE_LIMIT - 1);
  });

  it('degrades gracefully when storage throws (always allows)', () => {
    const l = createLimiter(throwingStorage());
    expect(l.remaining()).toBe(FREE_LIMIT);
    expect(() => l.consume()).not.toThrow();
    expect(l.isExhausted()).toBe(false);
  });
});
