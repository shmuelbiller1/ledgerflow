/**
 * The two server builds of `npm run build`: build/server.cjs (npm start) and build/api.cjs (Vercel).
 *
 * Each is one file, so a module loaded with `await import('./x')` is in it anyway. esbuild then wraps that
 * module, and every module it reaches, in a function that runs on first use: 816 wrappers, 340 KB (measured
 * 24 Dec 2026). `importsAtStart` turns those calls into ordinary imports in the build only; the source keeps
 * them, because a test that loads one file still needs its circles of imports broken there.
 * Packages (`import('@google/genai')`) and Node's own modules are left as they are.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const HERE = /\bimport\(\s*["'](\.[^'"]+)["']\s*\)/g;
/** A type, not a call: `typeof import('./x')`, `import('./x').Thing`. */
const isType = (before, after) => /\btypeof\s$/.test(before) || /^\.[A-Z]/.test(after);

/** `source` with its own files imported at the top, and each call answered by a promise of the module. */
export function importsAtStart(source, keep = () => false) {
  const names = new Map();
  const body = source.replace(HERE, (call, path, at) => {
    const end = at + call.length;
    if (keep(path) || isType(source.slice(Math.max(0, at - 8), at), source.slice(end, end + 2))) return call;
    if (!names.has(path)) names.set(path, `loadedAtStart${names.size}`);
    return `Promise.resolve(${names.get(path)})`;
  });
  // on the first line, so every other line keeps its number
  return [...names].map(([path, name]) => `import * as ${name} from ${JSON.stringify(path)};`).join('') + body;
}

/** @param {{ serverless?: boolean }} [build] the Vercel function has no listener, so serveApp stays a call its dead branch drops */
export function importsAtStartPlugin({ serverless = false } = {}) {
  return {
    name: 'imports-at-start',
    setup(build) {
      build.onLoad({ filter: /[\\/](?:src[\\/].+|server)\.ts$/ }, args => {
        const source = fs.readFileSync(args.path, 'utf8');
        if (!source.includes('import(')) return undefined;
        return { contents: importsAtStart(source, path => serverless && path.includes('/serveApp')), loader: 'ts' };
      });
    },
  };
}

/** What production builds; the size and boundary checks (src/tests/server-bundle-boundary.test.ts) read the same. */
export function serverBuild({ serverless = false } = {}) {
  return {
    entryPoints: ['server.ts'],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    external: ['pdfkit', 'pg-native'],
    charset: 'utf8', // a Hebrew letter travels as itself (2 bytes), not as a \u escape (6)
    minifySyntax: true,
    minifyWhitespace: true,
    define: { __PRODUCTION_BUNDLE__: 'true', ...(serverless ? { __SERVERLESS_BUILD__: 'true' } : {}) },
    plugins: [importsAtStartPlugin({ serverless })],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await esbuild.build({ ...serverBuild(), outfile: 'build/server.cjs', logLevel: 'info' });
  await esbuild.build({ ...serverBuild({ serverless: true }), outfile: 'build/api.cjs', logLevel: 'info' });
}
