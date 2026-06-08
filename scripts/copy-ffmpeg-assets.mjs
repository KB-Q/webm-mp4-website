import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = process.cwd();

function distDir(pkg) {
  // These packages don't export package.json, but their main entry ("." export)
  // resolves to dist/umd/ffmpeg-core.js — exactly the directory we want.
  return dirname(require.resolve(pkg));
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
