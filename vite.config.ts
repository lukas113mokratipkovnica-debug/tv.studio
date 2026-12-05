import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => {
  // Read WEB_PORT, API_PORT and BIND_ADDRESS from the repository's .env (and the shell).
  const env = { ...loadEnv(mode, repoRoot, ''), ...process.env };
  const host = env.BIND_ADDRESS || '127.0.0.1';
  const webPort = Number(env.WEB_PORT || 5173);
  const apiTarget = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${Number(env.API_PORT || 8080)}`;
  // API and media requests go through the frontend origin, so the browser only ever
  // talks to one origin (exactly like the production reverse proxy).
  const proxy = {
    '/api': { target: apiTarget, changeOrigin: false },
    '/media': { target: apiTarget, changeOrigin: false },
  };

  return {
    root: 'web',
    envDir: repoRoot,
    envPrefix: 'VITE_',
    plugins: [react()],
    server: { host, port: webPort, strictPort: true, proxy },
    preview: { host, port: Number(env.PREVIEW_PORT || 4173), strictPort: true, proxy },
    build: {
      outDir: '../dist',
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: true,
    },
  };
});
