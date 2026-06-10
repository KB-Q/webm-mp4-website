# WebM → MP4 Converter — Design Specification

**Date:** 2026-06-08
**Status:** Approved for planning
**Author:** Brainstorming session

---

## 1. Summary

A clean, single-purpose web app that converts WebM video files to MP4 **entirely in
the user's browser**. No file ever leaves the device; all transcoding happens
client-side via FFmpeg compiled to WebAssembly. This keeps the product serverless and
cheap to run.

Revenue model (v1): display ads (Google AdSense) on a free tier with a soft limit of 5
conversions. A paid, ad-free subscription tier is planned but **explicitly out of scope
for v1**.

---

## 2. Goals & Non-Goals

### Goals (v1)
- Convert WebM (VP8/VP9 + Vorbis/Opus) → MP4 (H.264 + AAC) fully client-side.
- One-click "Convert" for basic users; advanced options behind a disclosure dropdown.
- No hard file-size limit; fail gracefully on out-of-memory.
- Show **expected conversion time** before converting (by file size + detected CPU),
  and a **live ETA** during conversion.
- Inline MP4 **preview player + download** on completion.
- Light/dark theme toggle.
- AdSense slots; soft free-tier limit of 5 conversions.
- Static, host-agnostic build (hosting decided at deploy time).

### Non-Goals (v1)
- No backend, accounts, or authentication.
- No payment/subscription wiring (planned for a later version).
- No batch/multi-file queue (one file at a time).
- No formats other than WebM input / MP4 output.
- No support beyond modern Chromium-based browsers (see §4).

---

## 3. Feasibility Assessment

**Verdict: Feasible.** WebM→MP4 transcoding runs fully client-side using
`ffmpeg.wasm`. The serverless goal holds because no transcoding server is needed.

### Resolved key tension: multi-threaded WASM vs. ads
- Multi-threaded `ffmpeg.wasm` (2–4× faster) needs `SharedArrayBuffer`, which requires
  the page to be **cross-origin isolated** via `COOP`/`COEP` response headers.
- The standard `COEP: require-corp` value breaks cross-origin ad scripts.
- **Resolution:** Use `Cross-Origin-Embedder-Policy: credentialless` (Chromium 96+).
  This still yields `crossOriginIsolated === true` (so multi-threaded ffmpeg works) but
  allows cross-origin resources (ad scripts/iframes) to load **without** requiring them
  to send CORP opt-in headers. This is why the product is scoped to modern Chromium for
  v1 — it removes the speed-vs-ads conflict.

### Documented caveats
- Under `credentialless`, ad resources load **without credentials (cookies)**, which may
  modestly reduce ad personalization/revenue. AdSense is not formally guaranteed to run
  under cross-origin isolation.
- **Mitigation:** Feature-detect `crossOriginIsolated`. If isolation is unavailable or
  the multi-threaded core fails to load, automatically fall back to the single-threaded
  ffmpeg core and show a subtle "compatibility mode (slower)" note.
- The 5-conversion free limit is **client-side only** (localStorage) and therefore
  trivially bypassable. This is an accepted tradeoff for v1; messaging is gentle, not a
  hard wall. A server-enforced limit would require accounts (deferred).

### Implementation finding (2026-06-10): multi-threaded core unusable; single-threaded is the v1 default
During implementation, the multi-threaded core (`@ffmpeg/core-mt`) was found to **hang
at `frame=1`** during libx264 encoding — its pthread workers stall and the encode never
progresses. This was verified to be **not** an isolation problem (`crossOriginIsolated`
was `true`) and **not** a headless-test artifact:
- Reproduced in **headed, real Google Chrome** (not just Playwright's headless shell).
- Reproduced on `core-mt` **0.12.6 and latest 0.12.10**.
- Reproduced with a **real 584 KB screen-capture `.webm`** (0% progress, timeout).
- Forcing `-threads 1` on the mt core finished but logged `Aborted()` — pinning the
  fault to the mt pthread path specifically.

By contrast, the **single-threaded core (`@ffmpeg/core`) converted the same real file to
a valid, faststart H.264 MP4 in ~6.2 s** (atoms `ftyp`/`moov`/`mdat`/`avc1` confirmed).

**Decision:** Ship **single-threaded as the reliable v1 default.** The multi-threaded
code path is **retained but gated** behind a runtime verification probe (load mt, run a
trivial timed encode; if it doesn't complete, terminate and fall back to st). If a fixed
mt core is published later, it activates automatically with no code change. Consequence:
the page **no longer strictly requires** cross-origin isolation to function, though the
`COOP`/`COEP: credentialless` headers are kept so the gated mt path can be re-enabled and
so isolation is available if/when it helps. This supersedes the "multi-threaded for speed"
framing in §3's "Resolved key tension" and the §5 engine row below.

---

## 4. Target Platforms

- **v1 baseline:** Modern Chromium-based browsers (Chrome, Edge, and other
  Chromium-based browsers) on desktop, recent versions.
- Firefox 119+ also supports `COEP: credentialless` and may work, but is not a v1
  test target.
- The single-threaded fallback path broadens compatibility opportunistically but is not
  a guaranteed-supported configuration in v1.

---

## 5. Tech Stack

| Concern | Choice | Rationale |
|---|---|---|
| Language | TypeScript | Type safety; matches modern tooling. |
| Build/dev | Vite | First-class WASM + Web Worker support; dev server can send COOP/COEP headers for local isolation. |
| UI | **Vanilla TS (no framework)** | Single-screen utility; smallest bundle → faster load + better ad viewability. Logic kept framework-free so a framework can be added later cheaply. |
| Conversion engine | `@ffmpeg/ffmpeg` + `@ffmpeg/core-mt` (multi-threaded) + `@ffmpeg/util` | Browser FFmpeg; multi-threaded core for speed. |
| Fallback engine | `@ffmpeg/core` (single-threaded) | Used when cross-origin isolation is unavailable. |
| Concurrency | Web Worker | Keeps the main thread/UI responsive during transcoding. |
| Styling | Plain CSS with custom properties (CSS variables) | Trivial light/dark theming; no extra build tooling. |
| Ads | Google AdSense | Lazy-loaded after first paint. |
| Tests | Vitest (unit) + headless Chromium (e2e conversion) | Unit-test pure logic; e2e exercises real SAB/isolation + a real conversion. |
| Hosting | Host-agnostic static `dist/` | Ship header configs for multiple hosts; choose at deploy time. |

---

## 6. Architecture & Data Flow

Single page. **The file never leaves the browser.**

```
[Drop / select .webm]
      │
      ▼
[Validate input] ──reject──► friendly error (still allow forced attempt)
      │
      ▼
[Pre-estimate time]  ◄── file size/duration × navigator.hardwareConcurrency (lookup table)
      │
      ▼
[User clicks Convert]  (optionally adjusts Advanced panel first)
      │
      ▼
[Main thread → Conversion Worker]  (transfer file)
      │
      ▼
[Worker: ffmpeg run: -c:v libx264 -c:a aac + options]
      │  emits progress events
      ▼
[Live ETA replaces pre-estimate after first seconds]
      │
      ▼
[Worker → Main thread: MP4 bytes (Blob)]
      │
      ▼
[Inline <video> preview + Download button]
      │
      ▼
[limiter.consume() — increment free-tier counter]
```

### Cross-origin isolation
- Production: host serves `COOP: same-origin` + `COEP: credentialless`.
- Local dev: Vite dev server configured to send the same headers.
- Runtime: feature-detect `crossOriginIsolated`; pick multi-threaded vs. single-threaded
  core accordingly.

---

## 7. Core Modules

All logic modules are framework-free and independently testable. Each has one clear
purpose and a well-defined interface.

### 7.1 `engine/` — FFmpeg wrapper + worker
- **Purpose:** Load the appropriate ffmpeg core, run a conversion, emit progress.
- **Interface (conceptual):** `convert(file: File, options: ConvertOptions, onProgress) → Promise<Blob>`
- **Responsibilities:** core selection (mt vs. st), building the ffmpeg argument list from
  `ConvertOptions`, running inside the worker, translating ffmpeg progress into events,
  surfacing errors (incl. OOM).
- **Depends on:** `@ffmpeg/*` packages, the conversion worker.

### 7.2 `estimator/` — conversion-time prediction
- **Purpose:** Set expectations before and during conversion.
- **Two phases:**
  - **Pre-estimate:** heuristic from file size (and duration if cheaply available) ×
    `navigator.hardwareConcurrency`, via a built-in lookup table. Shown as a **range**.
  - **Live ETA:** once ffmpeg reports actual processing speed (after the first few
    seconds), replace the heuristic with a computed ETA (far more accurate).
- **Also provides:** a small reference table — *expected time by file size & CPU cores* —
  shown in the UI.
- **Interface (conceptual):** `preEstimate(fileSizeBytes, cores, durationSec?) → {minSec, maxSec}`,
  `liveEta(progressFraction, elapsedSec) → remainingSec`.
- **Depends on:** nothing (pure functions).

### 7.3 `limiter/` — free-tier usage tracking
- **Purpose:** Track free conversions (limit = 5) client-side.
- **Interface:** `remaining(): number`, `consume(): void`, `isExhausted(): boolean`.
- **Storage:** `localStorage`. Documented as a **soft** limit.
- **Depends on:** `localStorage` (with graceful handling when unavailable / private mode).

### 7.4 `ui/` — presentation
- **Purpose:** Drop zone, progress bar, advanced disclosure panel, preview player, theme
  toggle, ad slots, error surfaces.
- **Depends on:** the three logic modules above.

---

## 8. Conversion Options

### Default (just "Convert")
- Video: `libx264`, CRF 23, preset `veryfast`.
- Audio: AAC 128 kbps.
- Preserve resolution, framerate, and duration.

### Advanced (disclosure dropdown — all optional, defaults apply if untouched)
- **Quality:** CRF value or named quality preset.
- **Resolution scale:** keep / 1080p / 720p / 480p.
- **Framerate:** keep / explicit fps.
- **Audio:** bitrate, or strip audio entirely.
- **Encoding speed preset:** e.g. `ultrafast` … `slow` (speed vs. size tradeoff).

---

## 9. Error Handling

| Condition | Behavior |
|---|---|
| Non-WebM file selected | Clear up-front message; still allow a forced attempt (graceful). |
| Out-of-memory / ffmpeg crash | Friendly message: "file too large for your device's memory — try a smaller file or lower the resolution," with a pointer to the Advanced panel's downscaling options. |
| Cross-origin isolation unavailable | Auto-fall-back to single-threaded core; subtle "compatibility mode (slower)" note. |
| `localStorage` unavailable (private mode) | Limiter degrades gracefully; conversion still works. |
| ffmpeg core fails to load | Surface a clear retry/error state. |

---

## 10. Monetization (v1)

- **AdSense slots:** e.g. one above the tool, one below the results area. Lazy-loaded
  after first paint to protect load performance.
- **Soft free-tier limit:** after 5 conversions, show a non-blocking prompt — "you've used
  your free conversions — [keep converting with ads] / [go ad-free soon]." Not a hard wall.
- **Subscriptions:** out of scope for v1 (no payment/auth backend).

---

## 11. Testing Strategy

- **Unit (Vitest):**
  - `estimator` — pre-estimate math + lookup table; live-ETA computation.
  - `limiter` — counter increment, exhaustion, storage-unavailable edge cases.
  - `engine` — ffmpeg argument-string construction from `ConvertOptions`.
- **End-to-end (headless Chromium):**
  - Drive a tiny sample `.webm` through the worker; assert valid MP4 output.
  - Runs in headless Chromium so `SharedArrayBuffer`/cross-origin isolation and the
    multi-threaded path are genuinely exercised.

---

## 12. Project Structure

```
webm_mp4/
  index.html
  src/
    main.ts
    engine/        ffmpeg wrapper + conversion worker
    estimator/     pre-estimate + live ETA (pure functions)
    limiter/       free-tier counter (localStorage)
    ui/            drop zone, progress, advanced panel, preview, theme, ad slots
    styles/        CSS variables / theme tokens
  public/          ffmpeg core assets, _headers (COOP/COEP)
  tests/
  vite.config.ts   (incl. dev-server COOP/COEP headers)
```

### Deploy header configs (shipped, host chosen later)
- Cloudflare Pages / Netlify: `public/_headers`.
- Vercel: `vercel.json`.
- AWS CloudFront: documented response-headers-policy note.

All must set:
```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

---

## 13. Open Questions / Future Work

- Subscription tier: payments (e.g. Stripe Checkout) + minimal serverless backend +
  accounts to enforce a real (non-bypassable) limit and gate ads.
- Optional WebCodecs fast-path for hardware-accelerated encoding on supported browsers.
- Batch/multi-file queue.
- Broader browser support (Firefox/Safari) with the single-threaded fallback as baseline.
