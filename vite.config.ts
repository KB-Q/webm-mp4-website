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
