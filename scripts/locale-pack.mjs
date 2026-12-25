#!/usr/bin/env node
/**
 * Packs the browser-only Hebrew screen columns for the Vercel deployment context.
 *
 * `src/locales/load.ts` loads a language's screen column lazily (`import(\`./he/${area}.json\`)`), so
 * Vite needs every `src/locales/he/<area>.json` file at build time, but it is not imported statically
 * by any entry. The deployment context counts every uploaded byte, so the lazy Hebrew columns are
 * stored brotli-compressed in `src/locales/he-browser-columns.br` (ignored files are listed in
 * `.vercelignore`) and this script writes the JSON files back before Vite reads them. The Hebrew
 * columns that app code imports statically stay in the context untouched.
 *
 *   node scripts/locale-pack.mjs           unpack the archive before the build (skips files already present)
 *   node scripts/locale-pack.mjs --pack    rewrite the archive from the current Hebrew files
 *   node scripts/locale-pack.mjs --check   fail when the archive and the tracked Hebrew files disagree
 *
 * `src/tests/vercel-ignore-boundary.test.ts` pins the archive to the ignored files and runs the
 * unpack in a clean copy of the filtered deployment context.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

export const ARCHIVE = path.join('src', 'locales', 'he-browser-columns.br');

/** Hebrew areas stored in the archive: the lazy columns, i.e. every he file not imported statically. */
export const PACKED_AREAS = [
  'accountant-desk', 'actions', 'admin', 'api-hub', 'app-help', 'app-shared', 'assets',
  'bank-matches', 'banking', 'books-shared', 'books-words', 'charts', 'close', 'collaboration',
  'commercial', 'common', 'connect-app', 'contacts', 'correct-currency', 'currency-default',
  'dashboard', 'entry-origin', 'estimates', 'feature-search', 'finance', 'flo-quality', 'forensics',
  'hr', 'import-shared', 'import-words', 'insight-shared', 'insight-words', 'intelligence',
  'inventory', 'layout', 'ledger', 'legal', 'migration', 'modules', 'move-currency',
  'onboarding-screens', 'party-words', 'people-shared', 'people-words', 'planning', 'projects',
  'public-pages', 'purchases', 'reconcile', 'record-shared', 'record-words', 'recording-alone',
  'report-picker', 'report-shared', 'report-words', 'reporting', 'sales', 'scheduled-work',
  'server-answers', 'settings', 'settings-access', 'settings-import', 'settings-rules',
  'setup-emails', 'shell-words', 'shortcuts', 'sign-in', 'startup', 'statements', 'states',
  'stock-shared', 'stock-words', 'support', 'system', 'tax-shared', 'taxes', 'tools', 'tour',
  'trade-shared', 'trade-words', 'transactions', 'ui', 'who-did-what',
];

const heFile = (root, area) => path.join(root, 'src', 'locales', 'he', `${area}.json`);

/** The archive's `{ area: exact JSON text }` map. */
export function readArchive(root = process.cwd()) {
  const parsed = JSON.parse(
    zlib.brotliDecompressSync(fs.readFileSync(path.join(root, ARCHIVE))).toString('utf8'),
  );
  if (!parsed || parsed.version !== 1 || typeof parsed.files !== 'object') {
    throw new Error(`${ARCHIVE} is not a version 1 locale archive`);
  }
  return parsed.files;
}

function writeArchive(root, files) {
  const payload = JSON.stringify({ version: 1, files });
  const compressed = zlib.brotliCompressSync(Buffer.from(payload), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  fs.writeFileSync(path.join(root, ARCHIVE), compressed);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.cwd();
  const args = process.argv.slice(2);

  if (args.includes('--pack')) {
    const files = {};
    for (const area of [...PACKED_AREAS].sort()) files[area] = fs.readFileSync(heFile(root, area), 'utf8');
    writeArchive(root, files);
    console.log(`locale-pack: wrote ${ARCHIVE} with ${PACKED_AREAS.length} Hebrew columns`);
  } else if (args.includes('--check')) {
    const files = readArchive(root);
    const archived = Object.keys(files).sort();
    const expected = [...PACKED_AREAS].sort();
    if (JSON.stringify(archived) !== JSON.stringify(expected)) {
      throw new Error(`${ARCHIVE} holds ${archived.length} areas; PACKED_AREAS names ${expected.length} — run node scripts/locale-pack.mjs --pack`);
    }
    for (const area of expected) {
      const disk = fs.readFileSync(heFile(root, area), 'utf8');
      if (disk !== files[area]) {
        throw new Error(`${ARCHIVE} is stale for ${area} — run node scripts/locale-pack.mjs --pack`);
      }
    }
    console.log(`locale-pack: ${ARCHIVE} matches ${expected.length} Hebrew columns`);
  } else {
    const files = readArchive(root);
    let written = 0;
    for (const [area, text] of Object.entries(files)) {
      const target = heFile(root, area);
      if (fs.existsSync(target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
      written += 1;
    }
    console.log(`locale-pack: ${written} written, ${Object.keys(files).length - written} already present`);
  }
}
