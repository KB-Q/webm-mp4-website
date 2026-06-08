# WebM → MP4 Converter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a client-side WebM→MP4 converter web app (no backend) with multi-threaded ffmpeg.wasm, conversion-time estimates, a simple/advanced options split, inline preview+download, light/dark theme, AdSense slots, and a soft 5-conversion free limit.

**Architecture:** A static Vite + TypeScript single-page app. All transcoding runs in the browser via `@ffmpeg/ffmpeg` (which executes ffmpeg in its own internal Web Worker, keeping the UI responsive). The page is cross-origin isolated with `COOP: same-origin` + `COEP: credentialless` so the multi-threaded core's `SharedArrayBuffer` works while ad scripts still load. Pure logic (estimator, limiter, ffmpeg-arg builder, formatting, theme) is framework-free and unit-tested with Vitest; a Playwright headless-Chromium test exercises a real end-to-end conversion.

**Tech Stack:** TypeScript, Vite 5, Vitest 2 (node env), `@ffmpeg/ffmpeg` 0.12 + `@ffmpeg/core-mt` + `@ffmpeg/core` (single-threaded fallback) + `@ffmpeg/util`, plain CSS custom properties, Playwright for e2e, Google AdSense.

**Branch:** All work happens on `claude-dev` (already checked out). Never push/merge to `main`.

---

## File Structure

```
webm_mp4/
  index.html                      App shell + ad slots
  package.json
  tsconfig.json
  vite.config.ts                  Dev/preview COOP/COEP headers; ffmpeg dep handling
  vitest.config.ts                Node test env
  playwright.config.ts            e2e against dev server
  scripts/
    copy-ffmpeg-assets.mjs        Vendor core files into public/ffmpeg/{mt,st}
  public/
    _headers                      Cloudflare/Netlify COOP/COEP
    ffmpeg/                        (generated, gitignored) core assets
  src/
    main.ts                       Entry: wires UI + engine + estimator + limiter
    estimator/
      model.ts                    Pure time-prediction math + reference table
    limiter/
      limiter.ts                  Free-tier counter over injectable storage
    engine/
      args.ts                     Pure ffmpeg argument builder + ConvertOptions type
      coreSelection.ts            mt vs st selection
      convert.ts                  Real ffmpeg integration (load + run)
    ui/
      format.ts                   formatDuration / formatBytes (pure)
      theme.ts                    nextTheme (pure) + applyTheme (DOM)
      app.ts                      DOM construction + event wiring
    styles/
      theme.css                   CSS custom properties (light/dark)
      app.css                     Layout
  tests/
    estimator.test.ts
    limiter.test.ts
    engine-args.test.ts
    engine-coreSelection.test.ts
    ui-format.test.ts
    ui-theme.test.ts
  e2e/
    convert.spec.ts               Headless-Chromium real conversion
  vercel.json                     Vercel COOP/COEP
  README.md
```

---

### Task 1: Project scaffold + build tooling

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `scripts/copy-ffmpeg-assets.mjs`, `index.html`, `src/main.ts`, `src/styles/theme.css`, `src/styles/app.css`
- Modify: `.gitignore`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "webm-mp4-converter",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "copy-ffmpeg": "node scripts/copy-ffmpeg-assets.mjs",
    "predev": "npm run copy-ffmpeg",
    "dev": "vite",
    "prebuild": "npm run copy-ffmpeg",
    "build": "vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "playwright test"
  },
  "dependencies": {
    "@ffmpeg/ffmpeg": "^0.12.10",
    "@ffmpeg/util": "^0.12.1"
  },
  "devDependencies": {
    "@ffmpeg/core": "^0.12.6",
    "@ffmpeg/core-mt": "^0.12.6",
    "@playwright/test": "^1.49.0",
    "typescript": "^5.6.0",
    "vite": "^5.4.0",
    "vitest": "^2.1.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable", "WebWorker"],
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": false,
    "types": ["vite/client"]
  },
  "include": ["src", "tests", "e2e", "vite.config.ts", "vitest.config.ts", "playwright.config.ts"]
}
```

- [ ] **Step 3: Create `vite.config.ts`** (sets isolation headers in dev AND preview)

```ts
import { defineConfig } from 'vite';

const isolationHeaders = (
  _req: unknown,
  res: { setHeader: (k: string, v: string) => void },
  next: () => void,
) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  next();
};

export default defineConfig({
  plugins: [
    {
      name: 'cross-origin-isolation',
      configureServer(server) {
        server.middlewares.use(isolationHeaders as never);
      },
      configurePreviewServer(server) {
        server.middlewares.use(isolationHeaders as never);
      },
    },
  ],
  // @ffmpeg packages ship their own workers/wasm; don't pre-bundle.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  build: { target: 'es2022' },
});
```

- [ ] **Step 4: Create `vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
```

- [ ] **Step 5: Create `scripts/copy-ffmpeg-assets.mjs`** (vendor cores same-origin)

```js
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function distDir(pkg) {
  return join(dirname(require.resolve(`${pkg}/package.json`)), 'dist', 'umd');
}

function copyCore(pkg, subdir, files) {
  const out = join(root, 'public', 'ffmpeg', subdir);
  mkdirSync(out, { recursive: true });
  const base = distDir(pkg);
  for (const f of files) {
    const src = join(base, f);
    if (!existsSync(src)) throw new Error(`Missing ffmpeg asset: ${src}`);
    copyFileSync(src, join(out, f));
  }
  console.log(`Copied ${files.length} file(s) from ${pkg} -> public/ffmpeg/${subdir}`);
}

copyCore('@ffmpeg/core-mt', 'mt', ['ffmpeg-core.js', 'ffmpeg-core.wasm', 'ffmpeg-core.worker.js']);
copyCore('@ffmpeg/core', 'st', ['ffmpeg-core.js', 'ffmpeg-core.wasm']);
```

- [ ] **Step 6: Create `index.html`** (shell + ad slots; AdSense client id is a config placeholder, intentionally inert until set)

```html
<!doctype html>
<html lang="en" data-theme="light">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>WebM to MP4 Converter — free, private, in your browser</title>
    <meta name="description" content="Convert WebM to MP4 entirely in your browser. Files never leave your device." />
    <link rel="stylesheet" href="/src/styles/theme.css" />
    <link rel="stylesheet" href="/src/styles/app.css" />
  </head>
  <body>
    <div id="app"></div>
    <!-- Ad slots are populated lazily by app.ts after first paint.
         Set VITE_ADSENSE_CLIENT to a real ca-pub-XXXX id to activate. -->
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

- [ ] **Step 7: Create minimal `src/main.ts` placeholder**

```ts
const app = document.getElementById('app');
if (app) app.textContent = 'WebM → MP4 Converter (scaffold)';
```

- [ ] **Step 8: Create `src/styles/theme.css`**

```css
:root {
  --bg: #ffffff;
  --fg: #1a1a2e;
  --muted: #6b7280;
  --accent: #4f46e5;
  --accent-fg: #ffffff;
  --surface: #f5f5fa;
  --border: #e3e3ee;
  --danger: #dc2626;
}
[data-theme="dark"] {
  --bg: #15151f;
  --fg: #ececf1;
  --muted: #9a9ab0;
  --accent: #7c6cff;
  --accent-fg: #ffffff;
  --surface: #20202e;
  --border: #2f2f42;
  --danger: #f87171;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
```

- [ ] **Step 9: Create `src/styles/app.css`**

```css
.wrap { max-width: 720px; margin: 0 auto; padding: 24px 16px 64px; }
.topbar { display: flex; justify-content: space-between; align-items: center; }
.dropzone { border: 2px dashed var(--border); border-radius: 14px; padding: 48px 16px;
  text-align: center; background: var(--surface); cursor: pointer; transition: border-color .15s; }
.dropzone.drag { border-color: var(--accent); }
.btn { background: var(--accent); color: var(--accent-fg); border: 0; border-radius: 10px;
  padding: 12px 20px; font-size: 16px; cursor: pointer; }
.btn[disabled] { opacity: .5; cursor: not-allowed; }
.progress { height: 10px; background: var(--surface); border-radius: 999px; overflow: hidden; }
.progress > i { display: block; height: 100%; width: 0; background: var(--accent); transition: width .2s; }
.muted { color: var(--muted); font-size: 14px; }
.error { color: var(--danger); }
.advanced summary { cursor: pointer; padding: 8px 0; color: var(--accent); }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ad-slot { margin: 16px 0; min-height: 90px; display: flex; align-items: center;
  justify-content: center; color: var(--muted); border: 1px dashed var(--border); border-radius: 10px; }
table.ref { width: 100%; border-collapse: collapse; font-size: 13px; }
table.ref th, table.ref td { border: 1px solid var(--border); padding: 6px 8px; text-align: center; }
video.preview { width: 100%; border-radius: 12px; margin-top: 12px; background: #000; }
```

- [ ] **Step 10: Update `.gitignore`** to ignore generated assets

Append these lines to `.gitignore`:

```
public/ffmpeg/
/test-results/
/playwright-report/
```

- [ ] **Step 11: Install dependencies and verify build**

Run: `cd "/Users/kbmsvj/Desktop/MIGRATED FOLDERS/Desktop/webm_mp4" && npm install && npm run copy-ffmpeg && npm run build`
Expected: `npm install` completes; `copy-ffmpeg` prints "Copied 3 file(s)..." and "Copied 2 file(s)..."; `vite build` finishes with "✓ built in ..." and creates `dist/`.

- [ ] **Step 12: Commit**

```bash
cd "/Users/kbmsvj/Desktop/MIGRATED FOLDERS/Desktop/webm_mp4"
git add package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts scripts index.html src .gitignore
git commit -m "chore: scaffold Vite + TS project with ffmpeg asset vendoring"
```

---

### Task 2: Estimator model (pure time prediction)

**Files:**
- Create: `src/estimator/model.ts`
- Test: `tests/estimator.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/estimator.test.ts`
Expected: FAIL — cannot resolve `../src/estimator/model`.

- [ ] **Step 3: Write `src/estimator/model.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/estimator.test.ts`
Expected: PASS — all assertions green.

- [ ] **Step 5: Commit**

```bash
git add src/estimator/model.ts tests/estimator.test.ts
git commit -m "feat: add conversion-time estimator model"
```

---

### Task 3: Free-tier limiter

**Files:**
- Create: `src/limiter/limiter.ts`
- Test: `tests/limiter.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/limiter.test.ts`
Expected: FAIL — cannot resolve `../src/limiter/limiter`.

- [ ] **Step 3: Write `src/limiter/limiter.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/limiter.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/limiter/limiter.ts tests/limiter.test.ts
git commit -m "feat: add client-side free-tier limiter"
```

---

### Task 4: FFmpeg argument builder (pure)

**Files:**
- Create: `src/engine/args.ts`
- Test: `tests/engine-args.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest';
import { buildFfmpegArgs, DEFAULT_OPTIONS, type ConvertOptions } from '../src/engine/args';

const find = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('buildFfmpegArgs', () => {
  it('uses H.264 + AAC with documented defaults', () => {
    const a = buildFfmpegArgs('input.webm', 'output.mp4', DEFAULT_OPTIONS);
    expect(a[0]).toBe('-i');
    expect(a[1]).toBe('input.webm');
    expect(find(a, '-c:v')).toBe('libx264');
    expect(find(a, '-c:a')).toBe('aac');
    expect(find(a, '-crf')).toBe('23');
    expect(find(a, '-preset')).toBe('veryfast');
    expect(find(a, '-b:a')).toBe('128k');
    expect(a[a.length - 1]).toBe('output.mp4');
    expect(a).not.toContain('-vf');
    expect(a).not.toContain('-r');
    expect(a).not.toContain('-an');
  });

  it('adds a scale filter for a resolution target', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, resolutionScale: '720p' });
    expect(find(a, '-vf')).toBe('scale=-2:720');
  });

  it('sets framerate when not "keep"', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, fps: 30 });
    expect(find(a, '-r')).toBe('30');
  });

  it('strips audio when requested (no -c:a / -b:a)', () => {
    const a = buildFfmpegArgs('in.webm', 'out.mp4', { ...DEFAULT_OPTIONS, audio: 'strip' });
    expect(a).toContain('-an');
    expect(a).not.toContain('-c:a');
    expect(a).not.toContain('-b:a');
  });

  it('honors a custom CRF, preset and audio bitrate', () => {
    const opts: ConvertOptions = { crf: 18, preset: 'slow', resolutionScale: 'keep', fps: 'keep', audio: 192 };
    const a = buildFfmpegArgs('in.webm', 'out.mp4', opts);
    expect(find(a, '-crf')).toBe('18');
    expect(find(a, '-preset')).toBe('slow');
    expect(find(a, '-b:a')).toBe('192k');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/engine-args.test.ts`
Expected: FAIL — cannot resolve `../src/engine/args`.

- [ ] **Step 3: Write `src/engine/args.ts`**

```ts
export type ResolutionScale = 'keep' | '1080p' | '720p' | '480p';

export interface ConvertOptions {
  /** Constant Rate Factor; lower = higher quality. */
  crf: number;
  /** x264 speed/size preset. */
  preset: string;
  resolutionScale: ResolutionScale;
  /** Output framerate, or 'keep' to leave unchanged. */
  fps: number | 'keep';
  /** Audio bitrate in kbps, or 'strip' to drop audio. */
  audio: number | 'strip';
}

export const DEFAULT_OPTIONS: ConvertOptions = {
  crf: 23,
  preset: 'veryfast',
  resolutionScale: 'keep',
  fps: 'keep',
  audio: 128,
};

const SCALE_HEIGHT: Record<Exclude<ResolutionScale, 'keep'>, number> = {
  '1080p': 1080,
  '720p': 720,
  '480p': 480,
};

export function buildFfmpegArgs(input: string, output: string, opts: ConvertOptions): string[] {
  const args: string[] = ['-i', input];

  // Video
  args.push('-c:v', 'libx264', '-crf', String(opts.crf), '-preset', opts.preset);
  if (opts.resolutionScale !== 'keep') {
    // -2 keeps aspect ratio and guarantees an even width (required by libx264).
    args.push('-vf', `scale=-2:${SCALE_HEIGHT[opts.resolutionScale]}`);
  }
  if (opts.fps !== 'keep') {
    args.push('-r', String(opts.fps));
  }

  // Audio
  if (opts.audio === 'strip') {
    args.push('-an');
  } else {
    args.push('-c:a', 'aac', '-b:a', `${opts.audio}k`);
  }

  // Faststart so the MP4 plays immediately in the preview <video>.
  args.push('-movflags', '+faststart');

  args.push(output);
  return args;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/engine-args.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/engine/args.ts tests/engine-args.test.ts
git commit -m "feat: add ffmpeg argument builder with simple/advanced options"
```

---

### Task 5: Core selection (mt vs st)

**Files:**
- Create: `src/engine/coreSelection.ts`
- Test: `tests/engine-coreSelection.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/engine-coreSelection.test.ts`
Expected: FAIL — cannot resolve `../src/engine/coreSelection`.

- [ ] **Step 3: Write `src/engine/coreSelection.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/engine-coreSelection.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/engine/coreSelection.ts tests/engine-coreSelection.test.ts
git commit -m "feat: add ffmpeg core selection (mt/st) with asset paths"
```

---

### Task 6: UI formatting helpers (pure)

**Files:**
- Create: `src/ui/format.ts`
- Test: `tests/ui-format.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/ui-format.test.ts`
Expected: FAIL — cannot resolve `../src/ui/format`.

- [ ] **Step 3: Write `src/ui/format.ts`**

```ts
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

export function formatBytes(bytes: number): string {
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / KB).toFixed(1)} KB`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/ui-format.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/format.ts tests/ui-format.test.ts
git commit -m "feat: add duration/bytes formatting helpers"
```

---

### Task 7: Theme helper (pure logic)

**Files:**
- Create: `src/ui/theme.ts`
- Test: `tests/ui-theme.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/ui-theme.test.ts`
Expected: FAIL — cannot resolve `../src/ui/theme`.

- [ ] **Step 3: Write `src/ui/theme.ts`**

```ts
export type Theme = 'light' | 'dark';
const KEY = 'webm_mp4_theme';

export function nextTheme(current: Theme): Theme {
  return current === 'light' ? 'dark' : 'light';
}

/** DOM/storage side-effects kept separate from the pure toggle above. */
export function loadTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* ignore storage errors */
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/ui-theme.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/theme.ts tests/ui-theme.test.ts
git commit -m "feat: add light/dark theme helper"
```

---

### Task 8: FFmpeg conversion integration

**Files:**
- Create: `src/engine/convert.ts`

This module wires the real `@ffmpeg/ffmpeg` library. The library runs ffmpeg in its own internal worker, so the main thread stays responsive — that satisfies the spec's "run inside a Web Worker" requirement without a hand-rolled worker. No unit test here (it needs a real browser + WASM); Task 11's Playwright test exercises it end-to-end. Verification for this task is typecheck + build.

- [ ] **Step 1: Write `src/engine/convert.ts`**

```ts
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import { buildFfmpegArgs, type ConvertOptions } from './args';
import { selectCore, coreAssetPaths, type CoreMode } from './coreSelection';

export interface LoadedEngine {
  ffmpeg: FFmpeg;
  mode: CoreMode;
}

async function loadCore(ffmpeg: FFmpeg, mode: CoreMode): Promise<void> {
  const paths = coreAssetPaths(mode);
  await ffmpeg.load(paths);
}

/**
 * Creates and loads an ffmpeg instance. Prefers the multi-threaded core when the
 * page is cross-origin isolated; if that load fails, falls back to single-threaded.
 */
export async function createEngine(
  isolated: boolean = globalThis.crossOriginIsolated === true,
): Promise<LoadedEngine> {
  const ffmpeg = new FFmpeg();
  let mode = selectCore(isolated);
  try {
    await loadCore(ffmpeg, mode);
  } catch (err) {
    if (mode === 'mt') {
      mode = 'st';
      await loadCore(ffmpeg, 'st');
    } else {
      throw err;
    }
  }
  return { ffmpeg, mode };
}

export interface ConversionError extends Error {
  kind: 'oom' | 'failed';
}

function classifyError(err: unknown): ConversionError {
  const message = err instanceof Error ? err.message : String(err);
  const oom = /memory|allocation|out of bounds|abort/i.test(message);
  const e = new Error(message) as ConversionError;
  e.kind = oom ? 'oom' : 'failed';
  return e;
}

/**
 * Converts a WebM File to an MP4 Blob. `onProgress` receives a 0..1 fraction.
 */
export async function convert(
  engine: LoadedEngine,
  file: File,
  opts: ConvertOptions,
  onProgress: (fraction: number) => void,
): Promise<Blob> {
  const { ffmpeg } = engine;
  const handler = ({ progress }: { progress: number }) => {
    onProgress(Math.min(1, Math.max(0, progress)));
  };
  ffmpeg.on('progress', handler);
  try {
    await ffmpeg.writeFile('input.webm', await fetchFile(file));
    await ffmpeg.exec(buildFfmpegArgs('input.webm', 'output.mp4', opts));
    const data = await ffmpeg.readFile('output.mp4');
    // data is a Uint8Array; wrap in a Blob for download/preview.
    return new Blob([data as Uint8Array], { type: 'video/mp4' });
  } catch (err) {
    throw classifyError(err);
  } finally {
    ffmpeg.off('progress', handler);
  }
}
```

- [ ] **Step 2: Verify it typechecks and builds**

Run: `npm run typecheck && npm run build`
Expected: `tsc --noEmit` reports no errors; `vite build` succeeds.

- [ ] **Step 3: Commit**

```bash
git add src/engine/convert.ts
git commit -m "feat: add ffmpeg conversion integration with st fallback"
```

---

### Task 9: UI assembly and wiring

**Files:**
- Create: `src/ui/app.ts`
- Modify: `src/main.ts`

This builds the DOM and wires everything. Verification is typecheck + build here; behavior is verified by the Playwright test in Task 11.

- [ ] **Step 1: Write `src/ui/app.ts`**

```ts
import { createEngine, convert, type LoadedEngine, type ConversionError } from '../engine/convert';
import { DEFAULT_OPTIONS, type ConvertOptions, type ResolutionScale } from '../engine/args';
import { createLimiter, FREE_LIMIT } from '../limiter/limiter';
import { preEstimateSeconds, liveEtaSeconds, buildReferenceTable } from '../estimator/model';
import { formatBytes, formatDuration } from './format';
import { loadTheme, applyTheme, nextTheme, type Theme } from './theme';

const ADSENSE_CLIENT = import.meta.env.VITE_ADSENSE_CLIENT as string | undefined;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(c));
  return node;
}

function cores(): number {
  return navigator.hardwareConcurrency || 4;
}

function readAdvancedOptions(root: HTMLElement): ConvertOptions {
  const val = (sel: string) => (root.querySelector(sel) as HTMLSelectElement | HTMLInputElement | null)?.value;
  const crf = Number(val('#opt-crf') ?? DEFAULT_OPTIONS.crf);
  const preset = String(val('#opt-preset') ?? DEFAULT_OPTIONS.preset);
  const resolutionScale = (val('#opt-res') ?? 'keep') as ResolutionScale;
  const fpsRaw = val('#opt-fps') ?? 'keep';
  const audioRaw = val('#opt-audio') ?? '128';
  return {
    crf: Number.isFinite(crf) ? crf : DEFAULT_OPTIONS.crf,
    preset,
    resolutionScale,
    fps: fpsRaw === 'keep' ? 'keep' : Number(fpsRaw),
    audio: audioRaw === 'strip' ? 'strip' : Number(audioRaw),
  };
}

export function mountApp(root: HTMLElement): void {
  const limiter = createLimiter(safeLocalStorage());
  let theme: Theme = loadTheme();
  applyTheme(theme);

  let selectedFile: File | null = null;
  let engine: LoadedEngine | null = null;
  let converting = false;

  // ---- Elements ----
  const themeBtn = el('button', { className: 'btn', id: 'theme-toggle', textContent: 'Theme' });
  const fileInput = el('input', { type: 'file', accept: 'video/webm,.webm', id: 'file-input', hidden: true });
  const dropzone = el('div', { className: 'dropzone', id: 'dropzone', tabIndex: 0 }, [
    'Drop a .webm file here, or click to choose',
  ]);
  const fileInfo = el('p', { className: 'muted', id: 'file-info' });
  const estimate = el('p', { className: 'muted', id: 'estimate' });
  const convertBtn = el('button', { className: 'btn', id: 'convert-btn', textContent: 'Convert', disabled: true });
  const progressBar = el('span');
  const progress = el('div', { className: 'progress', hidden: true }, [progressBar]);
  const status = el('p', { className: 'muted', id: 'status' });
  const errorBox = el('p', { className: 'error', id: 'error' });
  const result = el('div', { id: 'result' });
  const usage = el('p', { className: 'muted', id: 'usage' });

  const advanced = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Advanced options' }),
    advancedPanel(),
  ]);

  const refTable = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Expected conversion times' }),
    referenceTableEl(cores()),
  ]);

  // ---- Layout ----
  const wrap = el('div', { className: 'wrap' }, [
    el('div', { className: 'topbar' }, [
      el('h1', { textContent: 'WebM → MP4' }),
      themeBtn,
    ]),
    el('p', { className: 'muted', textContent: 'Converts in your browser. Your file never leaves your device.' }),
    adSlot('ad-top'),
    dropzone,
    fileInput,
    fileInfo,
    advanced,
    refTable,
    estimate,
    convertBtn,
    progress,
    status,
    errorBox,
    result,
    usage,
    adSlot('ad-bottom'),
  ]);
  root.replaceChildren(wrap);
  refreshUsage();

  // ---- Behavior ----
  themeBtn.addEventListener('click', () => {
    theme = nextTheme(theme);
    applyTheme(theme);
  });

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) selectFile(f);
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) selectFile(f);
  });
  convertBtn.addEventListener('click', () => void runConversion());

  function selectFile(file: File): void {
    selectedFile = file;
    errorBox.textContent = '';
    result.replaceChildren();
    const isWebm = /\.webm$/i.test(file.name) || file.type === 'video/webm';
    fileInfo.textContent = `${file.name} — ${formatBytes(file.size)}`;
    if (!isWebm) {
      fileInfo.textContent += ' (not a .webm — conversion may fail)';
    }
    const r = preEstimateSeconds(file.size, cores());
    estimate.textContent = `Estimated: ${formatDuration(r.minSec)}–${formatDuration(r.maxSec)} on your ${cores()}-core CPU`;
    convertBtn.disabled = false;
  }

  async function runConversion(): Promise<void> {
    if (!selectedFile || converting) return;
    converting = true;
    convertBtn.disabled = true;
    errorBox.textContent = '';
    result.replaceChildren();
    progress.hidden = false;
    progressBar.style.width = '0%';

    const startedAt = performance.now();
    try {
      status.textContent = 'Loading converter…';
      if (!engine) engine = await createEngine();
      if (engine.mode === 'st') {
        status.textContent = 'Running in compatibility mode (slower)…';
      } else {
        status.textContent = 'Converting…';
      }

      const opts = readAdvancedOptions(root);
      const blob = await convert(engine, selectedFile, opts, (fraction) => {
        progressBar.style.width = `${Math.round(fraction * 100)}%`;
        const elapsed = (performance.now() - startedAt) / 1000;
        const eta = liveEtaSeconds(fraction, elapsed);
        status.textContent = eta == null ? 'Converting…' : `Converting… ~${formatDuration(eta)} left`;
      });

      progressBar.style.width = '100%';
      status.textContent = 'Done!';
      showResult(blob, selectedFile.name);
      limiter.consume();
      refreshUsage();
    } catch (err) {
      const ce = err as ConversionError;
      errorBox.textContent =
        ce.kind === 'oom'
          ? 'This file was too large for your device’s memory. Try a smaller file or lower the resolution in Advanced options.'
          : `Conversion failed: ${ce.message}`;
      status.textContent = '';
    } finally {
      progress.hidden = true;
      converting = false;
      convertBtn.disabled = false;
    }
  }

  function showResult(blob: Blob, sourceName: string): void {
    const url = URL.createObjectURL(blob);
    const outName = sourceName.replace(/\.webm$/i, '') + '.mp4';
    const video = el('video', { className: 'preview', controls: true, src: url });
    (video as HTMLVideoElement).setAttribute('data-testid', 'preview');
    const download = el('a', { className: 'btn', href: url, download: outName, textContent: 'Download MP4' });
    download.setAttribute('data-testid', 'download');
    result.replaceChildren(video, el('div', {}, [download]));
  }

  function refreshUsage(): void {
    const left = limiter.remaining();
    if (limiter.isExhausted()) {
      usage.textContent = 'You’ve used your free conversions. Keep converting with ads — an ad-free option is coming soon.';
    } else {
      usage.textContent = `${left} of ${FREE_LIMIT} free conversions left.`;
    }
  }

  lazyLoadAds();
}

function advancedPanel(): HTMLElement {
  const select = (id: string, options: [string, string][], selected: string) =>
    el(
      'select',
      { id },
      options.map(([v, label]) =>
        el('option', { value: v, textContent: label, selected: v === selected } as Partial<HTMLOptionElement>),
      ),
    );
  return el('div', { className: 'grid' }, [
    el('label', {}, ['Quality (CRF) ', el('input', { id: 'opt-crf', type: 'number', min: '0', max: '51', value: '23' })]),
    el('label', {}, ['Speed preset ', select('opt-preset', [
      ['ultrafast', 'ultrafast'], ['veryfast', 'veryfast'], ['medium', 'medium'], ['slow', 'slow'],
    ], 'veryfast')]),
    el('label', {}, ['Resolution ', select('opt-res', [
      ['keep', 'Keep original'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'],
    ], 'keep')]),
    el('label', {}, ['Framerate ', select('opt-fps', [
      ['keep', 'Keep original'], ['60', '60'], ['30', '30'], ['24', '24'],
    ], 'keep')]),
    el('label', {}, ['Audio ', select('opt-audio', [
      ['128', '128 kbps'], ['192', '192 kbps'], ['96', '96 kbps'], ['strip', 'No audio'],
    ], '128')]),
  ]);
}

function referenceTableEl(userCores: number): HTMLElement {
  // Show the user's core count plus a couple of reference points.
  const coresList = Array.from(new Set([2, userCores, 8])).sort((a, b) => a - b);
  const sizesMB = [25, 100, 500];
  const table = buildReferenceTable(coresList, sizesMB);
  const header = el('tr', {}, [
    el('th', { textContent: 'File size' }),
    ...table.coresList.map((c) =>
      el('th', { textContent: c === userCores ? `${c} cores (you)` : `${c} cores` }),
    ),
  ]);
  const rows = table.rows.map((row) =>
    el('tr', {}, [
      el('td', { textContent: `${row.sizeMB} MB` }),
      ...row.cells.map((cell) =>
        el('td', { textContent: `${formatDuration(cell.minSec)}–${formatDuration(cell.maxSec)}` }),
      ),
    ]),
  );
  return el('table', { className: 'ref' }, [el('thead', {}, [header]), el('tbody', {}, rows)]);
}

function adSlot(id: string): HTMLElement {
  return el('div', { className: 'ad-slot', id }, ['Advertisement']);
}

function lazyLoadAds(): void {
  if (!ADSENSE_CLIENT) return; // inert until a real ca-pub id is configured
  const s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
  document.head.appendChild(s);
}

function safeLocalStorage(): Storage {
  try {
    const k = '__t';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch {
    // Fallback in-memory storage so the limiter never throws.
    const m = new Map<string, string>();
    return {
      getItem: (key) => (m.has(key) ? m.get(key)! : null),
      setItem: (key, v) => void m.set(key, String(v)),
      removeItem: (key) => void m.delete(key),
      clear: () => m.clear(),
      key: (i) => Array.from(m.keys())[i] ?? null,
      get length() { return m.size; },
    } as Storage;
  }
}
```

- [ ] **Step 2: Replace `src/main.ts`**

```ts
import { mountApp } from './ui/app';

const root = document.getElementById('app');
if (root) mountApp(root);
```

- [ ] **Step 3: Verify typecheck and build**

Run: `npm run typecheck && npm run build`
Expected: no type errors; build succeeds.

- [ ] **Step 4: Manual smoke check (optional but recommended)**

Run: `npm run dev` then open the printed URL. Expected: page renders the dropzone, theme toggle flips light/dark, "5 of 5 free conversions left" shows. Stop the server with Ctrl-C.

- [ ] **Step 5: Commit**

```bash
git add src/ui/app.ts src/main.ts
git commit -m "feat: build converter UI and wire engine/estimator/limiter"
```

---

### Task 10: Deploy header configs + README

**Files:**
- Create: `public/_headers`, `vercel.json`, `README.md`

- [ ] **Step 1: Create `public/_headers`** (Cloudflare Pages / Netlify)

```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: credentialless
```

- [ ] **Step 2: Create `vercel.json`**

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
        { "key": "Cross-Origin-Embedder-Policy", "value": "credentialless" }
      ]
    }
  ]
}
```

- [ ] **Step 3: Create `README.md`**

```markdown
# WebM → MP4 Converter

A static, client-side WebM→MP4 converter. All transcoding runs in the browser via
ffmpeg.wasm — files never leave the device.

## Develop

```bash
npm install
npm run dev      # vendors ffmpeg cores, then starts Vite with isolation headers
```

## Test

```bash
npm test         # unit tests (Vitest)
npm run test:e2e # end-to-end conversion (Playwright, headless Chromium)
```

## Build

```bash
npm run build    # output in dist/
```

## Deploy

Serve `dist/` as a static site. The host MUST send these response headers on all
routes (required for the multi-threaded ffmpeg core's SharedArrayBuffer):

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

Configs are included for Cloudflare Pages / Netlify (`public/_headers`) and Vercel
(`vercel.json`). For AWS CloudFront, attach a Response Headers Policy setting the two
headers above.

## Ads

Set `VITE_ADSENSE_CLIENT` (e.g. `ca-pub-XXXXXXXXXXXXXXXX`) at build time to activate
AdSense. Without it, ad slots render as inert placeholders.

## Browser support

Targets modern Chromium-based browsers. Falls back to the slower single-threaded core
when cross-origin isolation is unavailable.
```

- [ ] **Step 4: Commit**

```bash
git add public/_headers vercel.json README.md
git commit -m "docs: add deploy header configs and README"
```

---

### Task 11: End-to-end conversion test (Playwright)

**Files:**
- Create: `playwright.config.ts`, `e2e/convert.spec.ts`

The test generates a real WebM in-browser via `canvas.captureStream()` + `MediaRecorder`
(no external binaries), feeds it through the app, and asserts a valid MP4 results.

- [ ] **Step 1: Create `playwright.config.ts`**

```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
```

- [ ] **Step 2: Install the Playwright browser**

Run: `npx playwright install chromium`
Expected: downloads/installs the Chromium build (or reports already installed).

- [ ] **Step 3: Create `e2e/convert.spec.ts`**

```ts
import { test, expect } from '@playwright/test';

test('converts a webm to a valid mp4 entirely in the browser', async ({ page }) => {
  await page.goto('/');

  // Page must be cross-origin isolated for the multi-threaded core.
  expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);

  // Generate a ~1s WebM in-browser and attach it to the file input.
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d')!;
    const stream = canvas.captureStream(25);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: BlobPart[] = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start();
    let i = 0;
    const timer = setInterval(() => {
      ctx.fillStyle = i++ % 2 ? '#ff0044' : '#0044ff';
      ctx.fillRect(0, 0, 320, 240);
    }, 40);
    await new Promise((r) => setTimeout(r, 1000));
    clearInterval(timer);
    rec.stop();
    await stopped;

    const file = new File(chunks, 'sample.webm', { type: 'video/webm' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('#file-input') as HTMLInputElement;
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  await expect(page.locator('#convert-btn')).toBeEnabled();
  await page.locator('#convert-btn').click();

  // Wait for the download link to appear (conversion finished).
  const download = page.locator('[data-testid="download"]');
  await expect(download).toBeVisible({ timeout: 90_000 });
  await expect(download).toHaveAttribute('download', /\.mp4$/);

  // Verify the produced blob really is an MP4 (ISO-BMFF 'ftyp' box at offset 4).
  const href = await download.getAttribute('href');
  const sig = await page.evaluate(async (url) => {
    const buf = new Uint8Array(await (await fetch(url!)).arrayBuffer());
    return {
      length: buf.length,
      ftyp: String.fromCharCode(buf[4], buf[5], buf[6], buf[7]),
    };
  }, href);

  expect(sig.length).toBeGreaterThan(0);
  expect(sig.ftyp).toBe('ftyp');
});
```

- [ ] **Step 4: Run the e2e test**

Run: `npm run test:e2e`
Expected: PASS — 1 test passes; the assertion confirms an MP4 with an `ftyp` box was produced.

- [ ] **Step 5: Commit**

```bash
git add playwright.config.ts e2e/convert.spec.ts
git commit -m "test: add end-to-end browser conversion test"
```

---

### Task 12: Full verification sweep

**Files:** none (verification only)

- [ ] **Step 1: Run the complete unit suite**

Run: `npm test`
Expected: all unit test files pass (estimator, limiter, engine-args, engine-coreSelection, ui-format, ui-theme).

- [ ] **Step 2: Typecheck and production build**

Run: `npm run typecheck && npm run build`
Expected: no type errors; `dist/` produced.

- [ ] **Step 3: Run the e2e test once more against a clean server**

Run: `npm run test:e2e`
Expected: PASS.

- [ ] **Step 4: Confirm branch and final state**

Run: `git status && git branch --show-current`
Expected: clean working tree on `claude-dev`.

---

## Self-Review

**Spec coverage:**
- §3 multi-threaded + `credentialless` isolation → Tasks 1 (dev headers), 10 (deploy headers), 11 (asserts `crossOriginIsolated`). ✓
- §3 single-threaded fallback → Task 5 (`selectCore`) + Task 8 (fallback in `createEngine`). ✓
- §3 soft 5-conversion limit, graceful storage → Task 3. ✓
- §5 tech stack (Vite/TS/ffmpeg.wasm/CSS vars/Vitest/Playwright) → Tasks 1–11. ✓
- §6 data flow (validate → estimate → convert → preview+download → consume) → Task 9. ✓
- §7.1 engine → Tasks 4, 5, 8. §7.2 estimator (pre + live + reference table) → Task 2. §7.3 limiter → Task 3. §7.4 ui → Tasks 6, 7, 9. ✓
- §8 default + advanced options → Task 4 (`DEFAULT_OPTIONS`, builder) + Task 9 (advanced panel). ✓
- §9 error handling (non-webm warning, OOM message, compatibility-mode note, storage fallback) → Tasks 8, 9. ✓
- §10 AdSense slots lazy-loaded + soft-limit messaging → Task 9. ✓
- §11 unit + e2e tests → Tasks 2–7, 11. ✓
- §12 structure + header configs → Tasks 1, 10. ✓

**Placeholder scan:** No TBD/TODO. The AdSense client id is an explicit runtime config value (`VITE_ADSENSE_CLIENT`), not a code placeholder; slots are deliberately inert without it.

**Type consistency:** `ConvertOptions` fields (`crf`, `preset`, `resolutionScale`, `fps`, `audio`) are identical across `args.ts`, its tests, and `app.ts`. `CoreMode` ('mt'|'st') consistent across `coreSelection.ts` and `convert.ts`. `Theme` ('light'|'dark') consistent across `theme.ts`, tests, and `app.ts`. `createEngine`/`convert`/`LoadedEngine`/`ConversionError` names match between `convert.ts` and `app.ts`. Estimator exports (`preEstimateSeconds`, `liveEtaSeconds`) match their usages.

**Reference table note:** §7.2 requires the "expected time by file size & cores" table to be *shown in the UI*. `buildReferenceTable` is implemented/tested in Task 2 and rendered in Task 9 via `referenceTableEl` inside a collapsible `<details>`, with the user's own core count highlighted. The per-file pre-estimate and live ETA are surfaced separately (also Task 9). All three §7.2 outputs are covered.
