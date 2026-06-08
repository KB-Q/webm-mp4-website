export const FREE_LIMIT = 5;
const KEY = 'webm_mp4_free_uses';

export interface Limiter {
  remaining(): number;
  consume(): void;
  isExhausted(): boolean;
}

function safeGet(storage: Storage): number {
  try {
    const raw = storage.getItem(KEY);
    const n = raw == null ? 0 : Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0; // storage unavailable (e.g. private mode) -> treat as unused
  }
}

function safeSet(storage: Storage, value: number): void {
  try {
    storage.setItem(KEY, String(value));
  } catch {
    /* storage unavailable: silently no-op so conversion still works */
  }
}

export function createLimiter(storage: Storage): Limiter {
  return {
    remaining() {
      return Math.max(0, FREE_LIMIT - safeGet(storage));
    },
    consume() {
      safeSet(storage, safeGet(storage) + 1);
    },
    isExhausted() {
      return safeGet(storage) >= FREE_LIMIT;
    },
  };
}
