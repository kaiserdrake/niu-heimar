import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Connect, type Plugin, type ProxyOptions } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

/**
 * Frames on the app page load plugin files only, so a plugin cannot navigate its frame to the API or
 * to another site. The hub sends the same header for the built app (appPageCsp).
 */
function framePolicy(): Plugin {
  const set: Connect.NextHandleFunction = (req, res, next) => {
    const { host } = req.headers;
    // Strict, because the value goes into a header. A policy cannot name an IPv6 address.
    res.setHeader('Content-Security-Policy', host && /^[A-Za-z0-9._-]+(:\d{1,5})?$/.test(host)
      ? `frame-src ${host}/plugin-assets/` : "frame-src 'self'");
    next();
  };
  return {
    name: 'niu-frame-policy',
    configureServer: server => { server.middlewares.use(set); },
    configurePreviewServer: server => { server.middlewares.use(set); },
  };
}

/**
 * The hub compares a browser's origin with X-Forwarded-Host. The proxy would keep one that the client
 * sent, so always set it from the Host that reached this server.
 */
const forwardHost: NonNullable<ProxyOptions['configure']> = proxy => {
  proxy.on('proxyReq', (proxyReq, req) => { proxyReq.setHeader('x-forwarded-host', req.headers.host ?? ''); });
};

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
    plugins: [react(), tailwindcss(), framePolicy()],
    build: {
      rollupOptions: {
        output: {
          // React has its own file, so that a deploy of the app alone leaves it cached.
          manualChunks: (id: string) => (/\/node_modules\/(react|react-dom|scheduler)\//.test(id) ? 'react' : undefined),
        },
      },
    },
    resolve: {
      // The longer name first: "@9hub/plugin-sdk" would otherwise match it.
      alias: {
        "@9hub/plugin-sdk/v2": path.resolve(rootDir, "packages/plugin-sdk/src/v2/index.ts"),
        "@9hub/plugin-sdk": path.resolve(rootDir, "packages/plugin-sdk/src"),
      },
    },
    server: {
      host: webHost,
      port: webPort,
      allowedHosts: ['.ts.net', 'localhost', '127.0.0.1', ...extraAllowedHosts],
      // xfwd on every entry: without it the hub takes a remote browser for a command on this machine.
      proxy: {
        '/api': { target: `http://${hubHost}:${hubPort}`, changeOrigin: true, xfwd: true, configure: forwardHost },
        // Plugin files. The hub names the browser's own address in their policy, so keep Host.
        '/plugin-assets': { target: `http://${hubHost}:${hubPort}`, changeOrigin: false, xfwd: true, configure: forwardHost },
        '/mcp': { target: `http://${hubHost}:${hubPort}`, changeOrigin: true, xfwd: true, configure: forwardHost },
        '/ws': {
          target: `ws://${hubHost}:${hubPort}`,
          ws: true,
          xfwd: true,
        },
      },
    },
  };
});
