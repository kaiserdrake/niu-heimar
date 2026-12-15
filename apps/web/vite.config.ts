import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootDir, '');
  const hubHost = env.HUB_HOST || '127.0.0.1';
  const hubPort = env.HUB_PORT || '8765';
  const webHost = env.WEB_HOST || '127.0.0.1';
  const webPort = Number(env.WEB_PORT || 5173);
  const extraAllowedHosts = (env.VITE_ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@9hub/plugin-sdk": path.resolve(rootDir, "packages/plugin-sdk/src") } },
    server: {
      host: webHost,
      port: webPort,
      allowedHosts: ['.ts.net', 'localhost', '127.0.0.1', ...extraAllowedHosts],
      proxy: {
        '/api': `http://${hubHost}:${hubPort}`,
        '/mcp': `http://${hubHost}:${hubPort}`,
        '/ws': {
          target: `ws://${hubHost}:${hubPort}`,
          ws: true,
        },
      },
    },
  };
});
