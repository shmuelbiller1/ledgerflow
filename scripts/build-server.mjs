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
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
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

const SERVER_ANSWER_AREAS = [
  'server-answers', 'notices', 'app-shared', 'books-shared', 'record-shared', 'trade-shared',
  'stock-shared', 'import-shared', 'tax-shared', 'insight-shared', 'people-shared', 'startup',
];
/** Other word tables the server reads, in the languages it reads them in; compressed with the rest (26 Dec: 100 KB). */
const IN_ALL = ['en', 'he', 'es'];
const ALSO_READ = {
  'server-answers': ['he'],
  notices: ['he'], modules: ['en'], 'report-shared': ['en'], 'tax-words': ['en'], emails: IN_ALL, documents: IN_ALL, extensions: IN_ALL,
  'registered-reports': IN_ALL, 'tax-both': IN_ALL, 'flo-quality-shared': IN_ALL, 'setup-files': IN_ALL, 'setup-instructions': IN_ALL, 'action-words': IN_ALL,
};
const COLUMNS = Object.fromEntries([...new Set([...SERVER_ANSWER_AREAS, ...Object.keys(ALSO_READ)])]
  .map(area => [area, [...(SERVER_ANSWER_AREAS.includes(area) ? ['en', 'es'] : []), ...(ALSO_READ[area] ?? [])]]));

/** The server finds these rows by what they say, never by name: in the build each goes by its place (26 Dec: names were 45 KB). */
const NAMELESS = new Set(['server-answers']);
/** What the reader does see in a name: a row that is only a part of a sentence. */
const PART_OF_SENTENCE = /^(?:aWord|aNobody)\./;

/** `{area: [names, {language: texts}]}`: each name once, whatever the number of languages; null where one lacks the row. */
export function packWordTables(columns) {
  return Object.fromEntries(Object.entries(columns).map(([area, languages]) => {
    const names = [...new Set(Object.values(languages).flatMap(Object.keys))];
    const texts = Object.fromEntries(Object.entries(languages).map(([language, rows]) => [language, names.map(name => rows[name] ?? null)]));
    return [area, [NAMELESS.has(area) ? names.map(name => PART_OF_SENTENCE.exec(name)?.[0] ?? 0) : names, texts, NAMELESS.has(area) ? 1 : 0]];
  }));
}

/** Base91 text in 91 safe ASCII characters: 13 bits in 2 characters, smaller than base64 in the bundle. */
const B91 = String.fromCharCode(...Array.from({ length: 94 }, (_, i) => i + 33).filter(c => ![34, 39, 92].includes(c)));
export function b91Encode(buf) {
  let b = 0, n = 0, v = -1, out = '';
  for (const byte of buf) {
    b |= byte << n;
    n += 8;
    if (n > 13) {
      v = b & 8191;
      if (v > 88) { b >>>= 13; n -= 13; } else { v = b & 16383; b >>>= 14; n -= 14; }
      out += B91[v % 91] + B91[Math.floor(v / 91)];
    }
  }
  if (n) {
    out += B91[b % 91];
    if (n > 1 || b > 90) out += B91[Math.floor(b / 91)];
  }
  return out;
}
const B91_DECODE = `(s,A='${B91}')=>{const m=[];for(let i=0;i<A.length;i++)m[A.charCodeAt(i)]=i;const o=Buffer.alloc(s.length);let v=-1,b=0,n=0,p=0;for(const c of s){const d=m[c.charCodeAt(0)];if(v<0)v=d;else{v+=d*91;b|=v<<n;n+=(v&8191)>88?13:14;while(n>7){o[p++]=b&255;b>>>=8;n-=8;}v=-1;}}if(v>=0)o[p++]=(b|(v<<n))&255;return o.subarray(0,p);}`;
/** Runs in the built server, so it is plain code without anything from here. */
export function unpackWordTables(packed) {
  return Object.fromEntries(Object.entries(packed).map(([area, [names, languages, nameless]]) =>
    [area, Object.fromEntries(Object.entries(languages).map(([language, texts]) =>
      [language, Object.fromEntries(texts.flatMap((text, i) => (text === null ? [] : [[nameless ? `${names[i] || 'row.'}${i}` : names[i], text]])))]))]));
}

/**
 * Ships the word tables the server reads compressed, so the bundle holds them within its size ceiling. The areas read the
 * same files themselves (src/locales/areas); in the build they get the column from here, so no text travels twice.
 */
function serverAnswerColumnsPlugin() {
  return {
    name: 'server-answer-columns',
    setup(build) {
      build.onLoad({ filter: /[\\/]src[\\/]locales[\\/](?:en|he|es)[\\/][\w-]+\.json$/ }, args => {
        const [language, area] = args.path.replace(/\\/g, '/').replace(/\.json$/, '').split('/').slice(-2);
        if (!COLUMNS[area]?.includes(language)) return undefined;
        return {
          contents: `import { SERVER_ANSWER_COLUMNS } from '../../server/services/serverAnswersData';\nexport default SERVER_ANSWER_COLUMNS['${area}'].${language};`,
          resolveDir: path.dirname(args.path),
          loader: 'js',
        };
      });
      build.onLoad({ filter: /[\\/]serverAnswersData\.ts$/ }, args => {
        if (!args.path.replace(/\\/g, '/').endsWith('/src/server/services/serverAnswersData.ts')) return undefined;
        const root = path.dirname(path.dirname(path.dirname(path.dirname(args.path))));
        const columns = {};
        for (const [area, languages] of Object.entries(COLUMNS)) {
          const read = language => {
            const rows = JSON.parse(fs.readFileSync(path.join(root, 'src/locales', language, `${area}.json`), 'utf8'));
            // Only the book-tool answers are read in Hebrew on the server; the rest are not bundled.
            return area === 'server-answers' && language === 'he'
              ? Object.fromEntries(Object.entries(rows).filter(([key]) => key.startsWith('bookTools.')))
              : rows;
          };
          columns[area] = Object.fromEntries(languages.map(language => [language, read(language)]));
        }
        const raw = zlib.brotliCompressSync(Buffer.from(JSON.stringify(packWordTables(columns))), {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
        });
        const framed = Buffer.alloc(4 + raw.length);
        framed.writeUInt32BE(raw.length, 0);
        raw.copy(framed, 4);
        const compressed = b91Encode(framed);
        return {
          contents: `import { brotliDecompressSync } from 'node:zlib';const d=${B91_DECODE};const b=d(${JSON.stringify(compressed)});export const SERVER_ANSWER_COLUMNS = (${unpackWordTables})(JSON.parse(brotliDecompressSync(b.subarray(4,4+b.readUInt32BE(0))).toString('utf8')));`,
          loader: 'js',
        };
      });
      // Hebrew notices are server-only (email text). Ship them compressed like the answer columns.
      build.onLoad({ filter: /[\\/]src[\\/]locales[\\/]he[\\/]notices\.json$/ }, args => {
        const compressed = b91Encode(zlib.brotliCompressSync(fs.readFileSync(args.path), {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
        }));
        return {
          contents: `import { brotliDecompressSync } from 'node:zlib';const b=${B91_DECODE}(${JSON.stringify(compressed)});export default JSON.parse(brotliDecompressSync(b).toString('utf8'));`,
          loader: 'js',
        };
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
    external: ['pdfkit', 'pg-native', 'exceljs'],
    // fetch-blob brings 121 KB of web streams for a Node without them; Node 24 has them, so its own are named there
    alias: { 'web-streams-polyfill/dist/ponyfill.es2018.js': 'node:stream/web' },
    charset: 'utf8', // a Hebrew letter travels as itself (2 bytes), not as a \u escape (6)
    minifySyntax: true,
    minifyWhitespace: true,
    minifyIdentifiers: true,
    keepNames: true,
    define: { __PRODUCTION_BUNDLE__: 'true', ...(serverless ? { __SERVERLESS_BUILD__: 'true' } : {}) },
    plugins: [importsAtStartPlugin({ serverless }), serverAnswerColumnsPlugin()],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await esbuild.build({ ...serverBuild(), outfile: 'build/server.cjs', logLevel: 'info' });
  await esbuild.build({ ...serverBuild({ serverless: true }), outfile: 'build/api.cjs', logLevel: 'info' });
}
