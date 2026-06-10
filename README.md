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

There are four ad placements, defined in [src/ui/app.ts](src/ui/app.ts):

- **`ad-top`, `ad-bottom`** — responsive in-content units above/below the converter card.
  Always visible.
- **`ad-rail-left`, `ad-rail-right`** — 300×600 "side rail" units in the left/right
  gutters. These follow Google's side-rail guidance: they only render at viewport
  widths **≥ 1200px** (`--rail` media query in [src/styles/app.css](src/styles/app.css)).
  Below that — tablet, mobile, portrait — the rail container is `display:none`, so **no
  ad request fires** and impressions stay viewable (policy-compliant). The rails reserve
  600px of height to avoid layout shift (CLS).

`pushAd()` injects each `<ins class="adsbygoogle">` unit and uses `window.matchMedia`
so rail units are only requested while the wide breakpoint is active. When wiring real
AdSense, replace the `data-ad-slot` values (currently the container ids) with your actual
ad-unit slot ids.

## Browser support

Targets modern Chromium-based browsers. Falls back to the slower single-threaded core
when cross-origin isolation is unavailable.
