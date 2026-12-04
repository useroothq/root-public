import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import fs from "fs";

// Cloud's own edits to index.html (src/hosted/indexHtml.mjs, GET-761), applied after the public
// transform. The open-source export has no src/hosted/, so a self-hosted build skips them.
const CLOUD_HTML = path.resolve(__dirname, "src/hosted/indexHtml.mjs");

export default defineConfig(async ({ mode }) => {
  const gaId = process.env.VITE_GOOGLE_ANALYTICS_ID || '';
  const cloudHtml: (html: string) => string = fs.existsSync(CLOUD_HTML)
    ? (await import(CLOUD_HTML)).transformIndexHtml
    : (html) => html;

  // The API each address talks to (2026-11-17). The app is served on several addresses (APP_DOMAIN
  // and APP_DOMAIN_ALIASES, e.g. app.useroothq.com and app.infra.useroothq.com), and a network that
  // blocks one domain must not break the other. So the API base is chosen in the browser: on app.<x>
  // it is api.<x>, which the server serves for every alias; anywhere else the built VITE_API_URL.
  // An empty VITE_API_URL (single-domain self-host behind one proxy) stays empty.
  const builtApi = process.env.VITE_API_URL ?? '';
  const apiFromHost = builtApi ? 'globalThis.__ROOT_API__' : JSON.stringify(builtApi);

  return {
    envDir: path.resolve(__dirname, '../../'),
    define: { 'import.meta.env.VITE_API_URL': apiFromHost },
    server: {
      host: "::",
      port: 8080,
      // Proxy every API path the app, CLI, and MCP hit, so the dev server's own
      // origin is a complete API base (matching production single-domain self-host
      // where nginx fronts all of these under one host).
      proxy: Object.fromEntries(
        // '/me' as a pattern: as a plain prefix it also swallowed /meetings on a reload.
        ['/api', '/v2', '^/me(/|\\?|$)', '/health'].map((p) => [p, {
          // VITE_PROXY_TARGET lets parallel preview runs (visual tests) each talk to their own mock API.
          target: process.env.VITE_PROXY_TARGET || process.env.VITE_API_URL || 'http://localhost:3000',
          changeOrigin: true,
          secure: false,
        }]),
      ),
    },
    plugins: [
      react(),
      {
        name: 'html-transform',
        transformIndexHtml(raw: string) {
          // Pick the API for this address before any app code runs (see apiFromHost above).
          const pick = builtApi
            ? `<script>(function(){var a=${JSON.stringify(builtApi)};try{var h=location.hostname;if(/^app\\./.test(h))a='https://api.'+h.slice(4)}catch(e){}globalThis.__ROOT_API__=a})()</script>`
            : '';
          const html = cloudHtml(pick ? raw.replace('<head>', '<head>\n    ' + pick) : raw);
          if (gaId) {
            return html.replace(/G-XXXXXXXXXX/g, gaId);
          }
          // No GA id configured (e.g. self-host): strip the whole gtag block
          // (loader script + inline config) so nothing phones home.
          return html.replace(/<!-- Google tag \(gtag\.js\)[\s\S]*?<\/script>\s*<script>[\s\S]*?<\/script>\s*/g, '');
        },
      },
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
        // The level catalogue (GET-1445): one definition for the api, the worker and the app.
        // Types: src/types/plan-levels.d.ts. The Dockerfile copies this one file in.
        "@plan-levels": path.resolve(__dirname, "../../packages/core/src/planLevels.mjs"),
        // The semantic layer's rate maths (GET-1660), so the app shows the number the api counts.
        // Types: src/types/metric-rates.d.ts. The Dockerfile copies this one file in too.
        "@metric-rates": path.resolve(__dirname, "../../packages/core/src/metrics/rates.mjs"),
      },
      dedupe: ['react', 'react-dom'],
    },
    build: {
      rollupOptions: {
        output: {
          chunkFileNames: 'assets/[name]-[hash].js',
          entryFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
          manualChunks: (id: string) => {
            if (id.includes('node_modules')) {
              // Clerk before the react check: '@clerk/react' contains "react", and
              // landing it in react-vendor would ship Clerk eagerly to self-host
              // builds that never use it (GET-577). Its own chunk loads only with
              // the lazy Clerk provider.
              if (id.includes('@clerk')) {
                return 'clerk-vendor';
              }
              if (id.includes('react') || id.includes('react-dom') || id.includes('react-router')) {
                return 'react-vendor';
              }
              if (id.includes('@supabase')) {
                return 'supabase-vendor';
              }
              return 'vendor';
            }
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  };
});
