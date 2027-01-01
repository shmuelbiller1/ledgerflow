import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';
import fs from 'fs';
import packageJson from './package.json';
import { BRAND } from './src/config/brand';
import { compactScreenTextReport, screenTextPartsFile } from './scripts/screen-text-coverage';
import type { ScreenTextPart } from './src/lib/i18n/screenTextPart';

/** Icons the first screen and its menus draw. Each would be a file of its own, and that screen may load 135 files (pwa-bundle-optimization.test.ts). */
const SHELL_ICONS = new Set(['arrow-right', 'bell', 'calculator', 'camera', 'chevron-down', 'chevron-right', 'circle-check', 'circle-question-mark', 'compass', 'download',
  'eye', 'file-down', 'file-text', 'folder-kanban', 'keyboard', 'landmark', 'layout-dashboard', 'list', 'lock', 'log-out', 'message-square', 'plus', 'settings-2',
  'shield-alert', 'star', 'triangle-alert', 'user']);

/**
 * G-22 / G-6: two JSON files beside the app for Help → Accessibility & language, fetched when that panel needs
 * them — not JavaScript, so the bundle budgets are untouched:
 *  - `screen-text-coverage.json`: the English each screen still writes into its code (scripts/screen-text-coverage.ts);
 *  - `screen-text-parts.json`: the rows of the per-screen EN/HE modules (src/lib/i18n/screens/), so the panel shows
 *    them without importing them — each module then stays inside its own screen's chunk.
 * Made from the source at build time (never stale); the dev server makes them on each request.
 */
function screenTextFiles(): Plugin {
  const coverage = () => JSON.stringify(compactScreenTextReport(process.cwd()));
  const parts = (list?: readonly ScreenTextPart[]) => JSON.stringify(screenTextPartsFile(list));
  return {
    name: 'screen-text-files',
    configureServer(server) {
      server.middlewares.use('/screen-text-coverage.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(coverage());
      });
      server.middlewares.use('/screen-text-parts.json', (_req, res, next) => {
        server.ssrLoadModule('/src/lib/i18n/screens/index.ts').then(mod => {
          res.setHeader('Content-Type', 'application/json');
          res.end(parts((mod as { SCREEN_TEXT_PARTS: readonly ScreenTextPart[] }).SCREEN_TEXT_PARTS));
        }, next);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'screen-text-coverage.json', source: coverage() });
      this.emitFile({ type: 'asset', fileName: 'screen-text-parts.json', source: parts() });
    },
  };
}

/** `asset-list.json`: the scripts and styles of this build, so an open tab can keep its own version's files (src/lib/versionFiles.ts). */
function assetList(): Plugin {
  return {
    name: 'asset-list',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const files = Object.keys(bundle).filter(file => /^assets\/.+\.(?:js|css)$/.test(file)).map(file => `/${file}`);
        const app = Object.values(bundle).find(file => file.type === 'chunk' && file.isEntry);
        if (!app) throw new Error('asset-list.json: the build has no first script');
        this.emitFile({ type: 'asset', fileName: 'asset-list.json', source: JSON.stringify({ app: `/${app.fileName}`, files }) });
      },
    },
  };
}

export default defineConfig({
  // Dev-only: allow the sandbox live-preview host (Vite rejects unknown Host headers).
  server: {
    allowedHosts: ['.e2b.app'],
  },
  resolve: {
    alias: {
      react: path.resolve('./node_modules/react'),
      'react-dom': path.resolve('./node_modules/react-dom'),
      // The Excel library's build without old-browser polyfills (core-js, regenerator): about 20 KB smaller
      // compressed. Every browser the app supports runs it natively; checked in Chromium (write, read back,
      // Hebrew text, styles, CSV). Only the browser build uses this; Node tests keep the package's own entry.
      exceljs: path.resolve('./node_modules/exceljs/dist/exceljs.bare.min.js'),
    },
    dedupe: ['react', 'react-dom']
  },
  plugins: [
    // %BRAND_NAME%, %BRAND_TAGLINE%, %BRAND_DESCRIPTION%, %BRAND_DOMAIN% in index.html come from src/config/brand.ts
    { name: 'brand-html', transformIndexHtml: (html: string) => html.replace(/%BRAND_NAME%/g, BRAND.name).replace(/%BRAND_TAGLINE%/g, BRAND.tagline).replace(/%BRAND_DESCRIPTION%/g, BRAND.description).replace(/%BRAND_DOMAIN%/g, BRAND.domain) },
    // G-22: the English each screen still writes into its code, for Help → Accessibility & language. A JSON file
    // beside the app (made from the source at build time, never stale), fetched when that panel opens — not
    // JavaScript, so the bundle budgets are untouched. The dev server makes it on each request.
    screenTextFiles(),
    assetList(),
    react(),
    tailwindcss(),
    VitePWA({
      // Safe deferred updates: never force-reload active tabs with unsaved financial work.
      registerType: 'prompt',
      includeAssets: ['robots.txt', 'apple-touch-icon.png', '**/*.svg'],
      manifest: {
        id: BRAND.appId,
        start_url: '/#dashboard',
        scope: '/',
        name: BRAND.name,
        short_name: BRAND.name,
        description: BRAND.tagline,
        theme_color: '#0f172a',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait-primary',
        categories: ['finance', 'business', 'productivity'],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ],
        shortcuts: [
          {
            name: 'New Journal Entry',
            short_name: 'New Entry',
            description: 'Create a new journal entry',
            url: '/?action=new-journal',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192' }]
          },
          {
            name: 'Dashboard',
            short_name: 'Dashboard',
            description: 'View financial dashboard',
            url: '/',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192' }]
          }
        ]
      },
      workbox: {
        cleanupOutdatedCaches: true,
        // the first visit keeps its version's files too, not only the visits after it
        clientsClaim: true,
        // Page loads are NOT served from the precached index.html (no navigateFallback): they go to the
        // network first (see the 'ledgerflow-pages' rule below). A reload after a deploy then always gets the
        // new version, instead of the old index.html asking for screen files the server no longer has
        // (the freeze, then two different reload buttons, that the owner saw on 2 Dec 2026). Offline, the
        // precached index.html is still used. /api navigations (downloads, exports, webhooks, auth) never
        // get SPA HTML: they match the NetworkOnly rule first.
        navigateFallback: null,
        // and `/` is not index.html from the stored copy either: without this, opening or reloading the site after a deploy
        // gave the old version, whose screen files were gone (owner, 24 Dec 2026)
        directoryIndex: null,
        // APW-15: precache only the app shell and what the first screen loads: index.html, its referenced
        // entry/CSS/modulepreloads, and includeAssets. RootLayout and every other screen chunk are lazy and
        // are fetched on first open from the network, then kept by runtimeCaching (ledgerflow-hashed-assets-v2).
        globPatterns: [
          'index.html',
          'assets/*.{js,css}'
        ],
        manifestTransforms: [
          /** Filters precache entries to the exact static ESM import closure of index.html + the app entry (not RootLayout or screens). */
          async (manifestEntries) => {
            const distDir = path.resolve('dist');
            const shellFiles = new Set<string>();
            const queue: string[] = [];

            const enqueue = (relPath: string) => {
              const clean = relPath.replace(/^\//, '');
              if (!shellFiles.has(clean) && fs.existsSync(path.join(distDir, clean))) {
                shellFiles.add(clean);
                queue.push(clean);
              }
            };

            for (const entry of manifestEntries) {
              const clean = entry.url.replace(/^\//, '');
              if (
                !clean.startsWith('assets/') ||
                /^assets\/app-[^/]+\.js$/.test(clean) ||
                /^assets\/index-[^/]+\.css$/.test(clean)
              ) {
                enqueue(clean);
              }
            }

            const indexHtmlPath = path.join(distDir, 'index.html');
            if (fs.existsSync(indexHtmlPath)) {
              const html = fs.readFileSync(indexHtmlPath, 'utf8');
              for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
                if (!/^https?:\/\//i.test(match[1])) enqueue(match[1]);
              }
            }

            while (queue.length > 0) {
              const current = queue.shift()!;
              if (!current.endsWith('.js')) continue;
              const code = fs.readFileSync(path.join(distDir, current), 'utf8');
              for (const match of code.matchAll(/(?:from\s*|import\s*)["'](\.[^"']+\.(?:js|css))["']/g)) {
                const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(current), match[1]));
                enqueue(resolved);
              }
            }

            return {
              manifest: manifestEntries.filter((entry) => shellFiles.has(entry.url.replace(/^\//, ''))),
              warnings: [],
            };
          }
        ],
        runtimeCaching: [
          {
            // Never cache authenticated or workspace-scoped backend financial API responses.
            urlPattern: ({ sameOrigin, url }) =>
              sameOrigin && (url.pathname === '/api' || url.pathname.startsWith('/api/')),
            handler: 'NetworkOnly'
          },
          {
            // Page loads: newest index.html from the network; the last one or the precached shell when offline.
            urlPattern: ({ request, url }) =>
              request.mode === 'navigate' && !/^\/api(?:\/|$)/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'ledgerflow-pages',
              networkTimeoutSeconds: 4,
              expiration: { maxEntries: 5 },
              cacheableResponse: { statuses: [200] },
              precacheFallback: { fallbackURL: 'index.html' }
            }
          },
          {
            // Never cache Supabase Auth, PostgREST, Realtime, Storage, or Edge Function responses.
            urlPattern: ({ url }) =>
              /\.supabase\.(?:co|in)$/i.test(url.hostname) ||
              /^\/(?:auth|rest|realtime|storage|functions)\/v1(?:\/|$)/.test(url.pathname),
            handler: 'NetworkOnly'
          },
          {
            // Cache visited content-hashed lazy screen chunks and static media on demand,
            // rejecting HTML SPA fallbacks so a missing chunk is never stored as JavaScript.
            urlPattern: ({ sameOrigin, request, url }) =>
              sameOrigin &&
              url.pathname.startsWith('/assets/') &&
              ['script', 'style', 'font', 'image', 'worker'].includes(request.destination),
            handler: 'CacheFirst',
            options: {
              cacheName: 'ledgerflow-hashed-assets-v2',
              expiration: {
                // three versions of about 900 files; src/lib/versionFiles.ts lets go of older ones
                maxEntries: 3000,
                maxAgeSeconds: 60 * 60 * 24 * 30
              },
              cacheableResponse: {
                statuses: [200]
              },
              plugins: [
                {
                  cacheWillUpdate: async ({ response }: { response: Response }) =>
                    (response.headers.get('content-type') || '').toLowerCase().includes('text/html')
                      ? null
                      : response
                }
              ]
            }
          },
          {
            urlPattern: /^https:\/\/fonts\.(?:googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      }
    })
  ],
  define: {
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'),
    // The app version as a build-time constant: screens that show it (e.g. the Uniform
    // Structure file's software-version field) must not import package.json at runtime —
    // that would spawn a chunk in the initial modulepreload list and bloat app-[hash].js.
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  esbuild: {
    target: 'esnext'
  },
  optimizeDeps: {
    // F-49: scan every screen up front. Lazily loaded screens otherwise reveal new dependencies mid-session,
    // and the dev server reloads the page under a running browser test ("Failed to find script").
    entries: ['index.html', 'src/**/*.tsx'],
    // Component fixtures import the React entries before a full app navigation. Make these
    // available in a cold cache too, rather than relying on index.html having requested them.
    include: ['react', 'react-dom/client', 'recharts', 'd3-hierarchy', 'd3-shape'],
    esbuildOptions: {
      target: 'esnext'
    }
  },
  build: {
    target: 'esnext',
    // Compress lazy chunks too: the total bundle budget includes every route, not just bootstrap.
    minify: 'terser',
    terserOptions: { compress: { passes: 2 } },
    // D-62: CI's build job sets LF_ROUTE_MANIFEST=1 for scripts/route-bundle-report.mjs (dist/.vite/manifest.json,
    // not precached: the service worker takes only index.html and assets/). The deployed build does not write it.
    manifest: process.env.LF_ROUTE_MANIFEST === '1',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app-[hash].js',
        // Only the entry is called `app-…`: the precache list below finds it by that name, and a text area may be
        // called `app-help`.
        chunkFileNames: chunk => chunk.name.startsWith('app-') ? 'assets/text-[name]-[hash].js' : 'assets/[name]-[hash].js',
        /** Splits third-party libraries into deterministic vendor chunks by resolved package path. */
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            // I18N-2: the words of the first screens (sign-up, start, errors, shortcuts), the list of the other
            // languages' files, and the table helpers they are read with, are data rather than shell code. Given a
            // chunk of their own the entry stays the shell it was (stage6-footprint-optimization.test.ts keeps
            // app-[hash].js under 260 KB), while the browser preloads them with the entry exactly as before — first
            // load does not grow, it is the same bytes in one more file.
            // The report sentences are ~6,000 rows that one module reads: one text chunk keeps the
            // gzip stream they had before I18N-2 moved them out of the code (each file of its own
            // starts a new dictionary, which cost ~20 KB of compressed size for the same words).
            // The shared rows stay out: ordinary panels read them, and Sales would load every report's words for them.
            if (/src[/\\]locales[/\\](?:en|he)[/\\]reports-(?!shared\.)/.test(id)) {
              return 'reports-text';
            }
            // English shortcut names are read by the first screen (config/shortcuts); the Hebrew and
            // Spanish columns are fetched with the chosen language like every other non-base column.
            if (/src[/\\]locales[/\\](?:he|es)[/\\]shortcuts\.json$/.test(id)) {
              return 'shortcuts-text';
            }
            if (
              /src[/\\]locales[/\\](?:en|he|es)[/\\](?:onboarding|startup|shortcuts|remedies|system-glossary)\.json$/.test(id) ||
              /src[/\\]locales[/\\](?:config|load|table)\.ts$/.test(id) ||
              /src[/\\]lib[/\\]i18n[/\\](?:stringTable|onboardingTranslations)\.ts$/.test(id)
            ) {
              return 'i18n-onboarding';
            }
            // The credit-line source checks are shared by the reports and posting paths, which both load the
            // document maths: keep them in that one chunk instead of adding a file to the shell precache.
            if (/src[/\\]areas[/\\]accounting[/\\]domain[/\\]creditSource\.ts$|src[/\\]lib[/\\]documentMath\.ts$/.test(id)) {
              return 'documentMath';
            }
            // Small rules the first screens already load, a few hundred bytes each and with no other code behind them:
            // one file instead of one request for each. Only what is in the start-up set belongs here.
            if (/src[/\\]lib[/\\](?:bookCurrency|currencySign|currencyMinorUnits|businessKinds|standardCostSettings|singleChoice|draftToReview|entryOrigin|percentBar|focusOnMount|manualJournalMarker)\.ts$/.test(id)) {
              return 'small-rules';
            }
            // Which line of an entry is its account, and what else it could be: the entries' list and its saving read both.
            if (/src[/\\]lib[/\\]accountChoices\.ts$|src[/\\]areas[/\\]accounting[/\\]domain[/\\]accountForEntry\.ts$|src[/\\]areas[/\\]reports[/\\]domain[/\\]entryFacts\.ts$/.test(id)) {
              return 'account-of-entry';
            }
            return undefined;
          }
          if (/[/\\]node_modules[/\\](?:react|react-dom|scheduler)[/\\]/.test(id)) {
            return 'vendor-react';
          }
          if (/[/\\]node_modules[/\\]@supabase[/\\]/.test(id)) {
            return 'vendor-supabase';
          }
          if (/[/\\]node_modules[/\\](?:date-fns|decimal\.js|zustand|clsx|tailwind-merge)[/\\]/.test(id)) {
            return 'vendor-utils';
          }
          if (/[/\\]node_modules[/\\](?:motion|framer-motion|motion-dom|motion-utils|sonner)[/\\]/.test(id)) {
            return 'vendor-ui';
          }
          // Small helpers the charts share with other libraries. Without a file of their own the build keeps them in the
          // charts' file, and the Journal Entries loaded all the charts for the library that measures its grid.
          if (/[/\\]node_modules[/\\](?:@babel[/\\]runtime|prop-types|object-assign|react-is)[/\\]/.test(id)) {
            return 'vendor-helpers';
          }
          if (/[/\\]node_modules[/\\](?:recharts|d3-[^/\\]+|victory-vendor)[/\\]/.test(id)) {
            return 'vendor-viz';
          }
          // The icons of the first screen and its menus: one small file instead of one request for each of them.
          if (SHELL_ICONS.has(/[/\\]node_modules[/\\]lucide-react[/\\]dist[/\\]esm[/\\]icons[/\\]([\w-]+)\.js$/.exec(id)?.[1] ?? '')) {
            return 'shell-icons';
          }
          return undefined;
        }
      }
    },
    chunkSizeWarningLimit: 1000
  }
});
