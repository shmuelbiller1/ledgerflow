#!/usr/bin/env node
/**
 * D-62: bundle size per route. For each screen in src/config/registry.tsx (VIEW_COMPONENTS: tab → lazy import),
 * the gzip bytes a browser downloads when that screen is opened first after the app has loaded: the screen's own
 * chunk, plus every chunk and stylesheet it imports statically, less what the first load (index.html's entry and
 * its static imports) already brought. A chunk shared by several screens counts for each of them, because each
 * of them alone would download it. Read from a production build (`vite build` writes dist/.vite/manifest.json).
 *
 * Usage:
 *   node scripts/route-bundle-report.mjs                 # table of every route, largest first
 *   node scripts/route-bundle-report.mjs --top 10        # only the largest ten
 *   node scripts/route-bundle-report.mjs --markdown      # a Markdown table (CI writes it to the job summary)
 *   node scripts/route-bundle-report.mjs --json          # machine-readable
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const KB = 1024;

/** Tabs and the source file each one lazily imports, from the registry's `'tab': lazy(() => import('…'))` lines. */
export function registryRoutes(source) {
  const routes = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^'([^']+)':\s*lazy\(\(\)\s*=>\s*import\('\.\.\/([^']+)'\)/.exec(line.trimStart());
    if (!match) continue;
    routes.push({ tab: match[1], module: `src/${match[2]}` });
  }
  return routes;
}

/** The manifest key for an import path written without its extension (Vite keys carry it). */
export function manifestKey(manifest, module) {
  return [module, `${module}.tsx`, `${module}.ts`, `${module}/index.tsx`, `${module}/index.ts`].find(key => key in manifest) || null;
}

/** Every manifest key reached from `start` through static imports, `start` included. */
export function staticClosure(manifest, start) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const key = stack.pop();
    if (seen.has(key) || !(key in manifest)) continue;
    seen.add(key);
    for (const next of manifest[key].imports || []) stack.push(next);
  }
  return seen;
}

/** The files (JS and CSS) behind a set of manifest keys. */
export function filesOf(manifest, keys) {
  const files = new Set();
  for (const key of keys) {
    const chunk = manifest[key];
    if (!chunk) continue;
    if (chunk.file) files.add(chunk.file);
    for (const css of chunk.css || []) files.add(css);
  }
  return files;
}

/**
 * Each route's own download on top of the first load, largest first. `sizeOf(file)` gives a file's gzip bytes.
 * A route whose module is not in the manifest is listed with `missing: true` (the registry and the build disagree).
 */
export function routeSizes(manifest, routes, sizeOf) {
  const entry = Object.keys(manifest).find(key => manifest[key].isEntry);
  const firstLoad = filesOf(manifest, entry ? staticClosure(manifest, entry) : []);
  const rows = routes.map(route => {
    const key = manifestKey(manifest, route.module);
    if (!key) return { ...route, missing: true, gzipBytes: 0, files: 0, ownBytes: 0 };
    const files = [...filesOf(manifest, staticClosure(manifest, key))].filter(file => !firstLoad.has(file));
    const own = manifest[key].file;
    return {
      ...route,
      gzipBytes: files.reduce((sum, file) => sum + sizeOf(file), 0),
      files: files.length,
      ownBytes: firstLoad.has(own) ? 0 : sizeOf(own),
    };
  });
  return rows.sort((a, b) => b.gzipBytes - a.gzipBytes || a.tab.localeCompare(b.tab));
}

const kb = bytes => (bytes / KB).toFixed(1);

/** A Markdown table of the rows. */
export function markdownTable(rows) {
  const lines = ['| Route (tab) | Downloads on opening (gzip KB) | Its own chunk (gzip KB) | Files |', '| --- | ---: | ---: | ---: |'];
  for (const row of rows) lines.push(`| \`${row.tab}\`${row.missing ? ' (not in the build)' : ''} | ${kb(row.gzipBytes)} | ${kb(row.ownBytes)} | ${row.files} |`);
  return lines.join('\n');
}

function main(argv) {
  const dist = 'dist';
  const manifestPath = path.join(dist, '.vite', 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`No ${manifestPath}: run \`npx vite build --manifest\` (or npm run build) first.`);
    return 1;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const routes = registryRoutes(fs.readFileSync('src/config/registry.tsx', 'utf8'));
  const cache = new Map();
  const sizeOf = file => {
    if (!cache.has(file)) cache.set(file, zlib.gzipSync(fs.readFileSync(path.join(dist, file))).length);
    return cache.get(file);
  };
  const topAt = argv.indexOf('--top');
  const top = topAt >= 0 ? Number(argv[topAt + 1]) : Infinity;
  const rows = routeSizes(manifest, routes, sizeOf).slice(0, top);
  if (argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else if (argv.includes('--markdown')) console.log(`### Bundle size per route (D-62)\n\nWhat opening each screen first downloads on top of the first load, gzip.\n\n${markdownTable(rows)}`);
  else for (const row of rows) console.log(`${row.tab.padEnd(28)} ${kb(row.gzipBytes).padStart(8)} KB  (own ${kb(row.ownBytes)} KB, ${row.files} files)${row.missing ? '  NOT IN THE BUILD' : ''}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
