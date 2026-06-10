# Deploying to Cloudflare Pages

The app is a static site that **must** be served with two response headers so the
ffmpeg WebAssembly core works:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: credentialless
```

These are already defined in [public/_headers](public/_headers), which Vite copies to
`dist/_headers` on build. Cloudflare Pages reads that file automatically — no dashboard
header config needed. (Verified locally with `wrangler pages dev dist`.)

## Option A — Git-connected (recommended; auto-deploys on push)

1. Push this repo to GitHub (already wired to `origin`).
2. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git** → pick `webm-mp4-website`.
3. Build settings:
   - **Framework preset:** None
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Node version:** pinned to `22` via [.nvmrc](.nvmrc) (matches local/CI).
4. (Optional, for ads) add an environment variable — see "Ads" below.
5. **Save and Deploy.** Production builds run on every push to `main`; other branches get
   preview URLs.

## Option B — Direct upload via Wrangler (fastest one-off)

`wrangler` 4.x is already available. From the project root:

```bash
npm run build
npx wrangler pages deploy dist --project-name webm-mp4
```

The first run prompts a browser login to your Cloudflare account and offers to create the
`webm-mp4` project. Subsequent deploys just re-run the command.

> Note: `dist/` is gitignored, so Option B uploads your locally-built output. Option A
> builds on Cloudflare's servers from source — prefer A for a reproducible pipeline.

## Custom domain

Pages → your project → **Custom domains** → add your domain and follow the DNS steps.
The `_headers` rules apply on the custom domain too.

## Ads (AdSense)

Ads are **inert until configured** — without an AdSense client id the slots render as
plain placeholders, which is fine for an initial launch and is in fact required to get
through Google's review (the site must be live first).

To enable ads after AdSense approves your site:

1. Set a build-time env var `VITE_ADSENSE_CLIENT=ca-pub-XXXXXXXXXXXXXXXX`
   (Pages → Settings → Environment variables, or `--var` with wrangler).
2. In [src/ui/app.ts](src/ui/app.ts), replace the placeholder `data-ad-slot` values
   (currently the container ids) with your real ad-unit slot ids.
3. Rebuild / redeploy.

Side-rail units (`ad-rail-left/right`) only request an ad at viewport width ≥ 1200px and
stay hidden (no request) below it — see the "Ads" section of [README.md](README.md).
