import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function distDir(pkg) {
  // Vite spawns the ffmpeg worker as a *module* worker, where importScripts is
  // unavailable — so the worker loads the core via `await import(coreURL)` and
  // reads `.default`. Only the ESM core build has that default export, so we must
  // vendor dist/esm (not dist/umd). require.resolve(pkg) lands on the umd entry;
  // swap in the sibling esm directory.
  const umd = dirname(require.resolve(pkg));
  return umd.replace(/(\/|\\)umd$/, '$1esm');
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
