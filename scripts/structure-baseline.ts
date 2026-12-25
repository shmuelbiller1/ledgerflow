/**
 * Structure guard baseline (AI #21, Step 2; design in docs/design/STRUCTURE.md).
 *
 * `src/tests/structure-guard.test.ts` keeps every number here from going up:
 *  - old folders are closed: new code goes to src/areas, src/kernel, src/ui, src/generated,
 *    src/locales, src/tests or src/extensions, never to an old flat folder;
 *  - the files outside src/server that still import the shared pure report functions in
 *    src/server/reports are today's allowed exception list. It may only shrink (Reports moves in Step 3);
 *  - existing impure files under src/kernel are today's allowed exception list. It may only shrink.
 *
 * Lower the numbers after moving code: `npm run structure:scan -- --write-baseline`.
 * The command refuses any increase; it only writes a smaller list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED_ROOTS = [
  'src/areas',
  'src/kernel',
  'src/ui',
  'src/generated',
  'src/locales',
  'src/tests',
  'src/extensions',
] as const;

export const LEGACY_ROOTS = [
  'src', // source files directly in src/ (the app shell files today)
  'src/accounting',
  'src/components',
  'src/config',
  'src/constants',
  'src/content',
  'src/core',
  'src/domain',
  'src/hooks',
  'src/lib',
  'src/model',
  'src/modules',
  'src/plugins',
  'src/server',
  'src/services',
  'src/stores',
] as const;

export const GENERATED_DIRS = [
  'src/lib/commandSchemas.generated',
  'src/lib/commandManifests.generated',
];

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const FORBIDDEN_PURE_PACKAGES = /^(?:react|react-dom|zustand|express|pg|@supabase\/|node:(?:fs|net|http|https|child_process)|fs|net|http|https|child_process)(?:$|\/)/;
const FORBIDDEN_UI_PACKAGES = /^(?:express|pg|@supabase\/|node:(?:fs|net|http|https|child_process)|fs|net|http|https|child_process)(?:$|\/)/;

export interface ImportExceptionList {
  count: number;
  files: string[];
}

export interface StructureBaseline {
  description: string;
  legacyFileCounts: Record<string, number>;
  legacyTotal: number;
  importExceptions: {
    clientImportsServerReports: ImportExceptionList;
    impureKernelFiles: ImportExceptionList;
  };
}

export interface StructureScan {
  legacyFileCounts: Record<string, number>;
  legacyTotal: number;
  importExceptions: {
    clientImportsServerReports: ImportExceptionList;
    impureKernelFiles: ImportExceptionList;
  };
}

export function isSourceFile(name: string): boolean {
  return SOURCE_EXT.test(name);
}

const compareSourcePaths = (a: string, b: string) => (a === b ? a.localeCompare(b) : (a < b ? -1 : 1));

function normalize(rel: string): string {
  return rel.split(path.sep).join('/');
}

function isGenerated(rel: string): boolean {
  return GENERATED_DIRS.some(dir => rel === dir || rel.startsWith(`${dir}/`));
}

/** All source files under `dir`, as repo-relative POSIX paths. Generated command output is skipped. */
export function sourceFilesUnder(root: string, dir: string): string[] {
  const out: string[] = [];
  const absolute = path.join(root, dir);
  if (!fs.existsSync(absolute)) return out;
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = normalize(path.relative(root, full));
      if (entry.isDirectory()) {
        if (!isGenerated(rel)) visit(full);
      } else if (isSourceFile(entry.name) && !isGenerated(rel)) {
        out.push(rel);
      }
    }
  };
  visit(absolute);
  return out.sort(compareSourcePaths);
}

function isTestFile(file: string): boolean {
  return /\.(?:test|spec)\.[jt]sx?$/.test(file) || file.startsWith('src/tests/');
}

/** Today's source file counts in the old places. Every number here may only go down. */
export function legacyFileCounts(root = process.cwd()): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const legacy of LEGACY_ROOTS) {
    if (legacy === 'src') {
      const dir = path.join(root, 'src');
      counts[legacy] = fs.existsSync(dir)
        ? fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile() && isSourceFile(entry.name)).length
        : 0;
    } else {
      counts[legacy] = sourceFilesUnder(root, legacy).length;
    }
  }
  return counts;
}

function isTypeOnlyImport(line: string): boolean {
  const trimmed = line.trim();
  if (/^(import|export)\s+type\b/.test(trimmed)) return true;
  const openBrace = trimmed.indexOf('{');
  const closeBrace = openBrace === -1 ? -1 : trimmed.indexOf('}', openBrace + 1);
  if (openBrace === -1 || closeBrace === -1) return false;
  const bindings = trimmed.slice(openBrace + 1, closeBrace).split(',').map(part => part.trim()).filter(Boolean);
  return bindings.length > 0 && bindings.every(part => /^type\s+/.test(part));
}

/** Every module specifier a value import/export names. Type-only imports are erased, so they do not count. */
export function valueImportsOf(source: string): Array<{ specifier: string; line: number }> {
  const found: Array<{ specifier: string; line: number }> = [];
  source.split('\n').forEach((line, index) => {
    if (!/\b(import|export)\b/.test(line)) return;
    if (isTypeOnlyImport(line)) return;
    const match = line.match(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/)
      ?? line.match(/^\s*import\s+['"]([^'"]+)['"]/);
    if (match) found.push({ specifier: match[1], line: index + 1 });
  });
  return found;
}

function resolveSpecifier(file: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return resolved.replace(/\/$/, '');
}

function isAllowedRootPath(resolved: string): boolean {
  return ALLOWED_ROOTS.some(prefix => resolved === prefix || resolved.startsWith(`${prefix}/`));
}

/** Any repo path under src that is not one of the final homes. Top-level src/types.ts and others count as old. */
function isLegacySrcPath(resolved: string): boolean {
  return resolved.startsWith('src/') && !isAllowedRootPath(resolved);
}

function stripCommentsAndStrings(line: string): string {
  const comment = line.indexOf('//');
  const withoutComment = comment === -1 ? line : line.slice(0, comment);
  return withoutComment.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

function runtimeViolations(file: string, source: string): string[] {
  const violations: string[] = [];
  let inBlock = false;
  source.split('\n').forEach((rawLine, index) => {
    let chunk = rawLine;
    if (inBlock) {
      const close = chunk.indexOf('*/');
      if (close === -1) return;
      chunk = chunk.slice(close + 2);
      inBlock = false;
    }
    while (chunk.includes('/*')) {
      const start = chunk.indexOf('/*');
      const end = chunk.indexOf('*/', start + 2);
      if (end === -1) {
        chunk = chunk.slice(0, start);
        inBlock = true;
        break;
      }
      chunk = `${chunk.slice(0, start)} ${chunk.slice(end + 2)}`;
    }
    const code = stripCommentsAndStrings(chunk);
    const lineNo = index + 1;
    if (/\bfetch\s*\(/.test(code)) violations.push(`${file}:${lineNo} — pure code must not call fetch()`);
    if (/\bDate\.now\s*\(/.test(code) || /\bnew\s+Date\s*\(\s*\)/.test(code)) {
      violations.push(`${file}:${lineNo} — pure code must receive explicit dates instead of reading the wall clock`);
    }
  });
  return violations;
}

/** Existing impure files under src/kernel. New files there must be pure; this list may only shrink. */
export function kernelViolationsForSource(file: string, source: string): string[] {
  if (!file.startsWith('src/kernel/')) return [];
  const violations: string[] = [];
  for (const { specifier, line } of valueImportsOf(source)) {
    const resolved = resolveSpecifier(file, specifier);
    if (!resolved) {
      if (FORBIDDEN_PURE_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — src/kernel must not import framework or I/O package (${specifier})`);
      }
      continue;
    }
    if (resolved === 'src/firebase' || resolved.startsWith('src/firebase.')
      || resolved === 'src/server' || resolved.startsWith('src/server/') || resolved.startsWith('src/components/')
      || resolved.startsWith('src/hooks/') || resolved.startsWith('src/stores/')
      || resolved.startsWith('src/services/') || resolved === 'src/areas' || resolved.startsWith('src/areas/')) {
      violations.push(`${file}:${line} — src/kernel must be pure shared primitives, not stateful or server code (${specifier})`);
    }
  }
  violations.push(...runtimeViolations(file, source));
  return violations;
}

/** Files outside src/server that still import src/server/reports. Today's counted exception list. */
export function scanClientServerReportImports(root = process.cwd()): string[] {
  const files: string[] = [];
  for (const file of sourceFilesUnder(root, 'src')) {
    if (file.startsWith('src/server/') || isTestFile(file)) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const found = valueImportsOf(source).some(({ specifier }) => {
      const resolved = resolveSpecifier(file, specifier);
      return resolved === 'src/server/reports' || (resolved?.startsWith('src/server/reports/') ?? false);
    });
    if (found) files.push(file);
  }
  return files.sort(compareSourcePaths);
}

/** Value imports of any other src/server path from client roots. Must stay empty (the existing layer guard also checks this). */
export function scanOtherClientServerImports(root = process.cwd()): Array<{ file: string; line: number; specifier: string }> {
  const rootDirs = LEGACY_ROOTS.filter(dir => dir !== 'src' && !['src/server', 'src/plugins'].includes(dir));
  const files = [
    ...rootDirs.flatMap(dir => sourceFilesUnder(root, dir)),
    ...(fs.existsSync(path.join(root, 'src'))
      ? fs.readdirSync(path.join(root, 'src'), { withFileTypes: true })
        .filter(entry => entry.isFile() && isSourceFile(entry.name))
        .map(entry => `src/${entry.name}`)
      : []),
  ];
  const out: Array<{ file: string; line: number; specifier: string }> = [];
  for (const file of files.sort(compareSourcePaths)) {
    if (isTestFile(file)) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const { specifier, line } of valueImportsOf(source)) {
      const resolved = resolveSpecifier(file, specifier);
      if (resolved?.startsWith('src/server/') && resolved !== 'src/server/reports'
        && !resolved.startsWith('src/server/reports/')) {
        out.push({ file, line, specifier });
      }
    }
  }
  return out;
}

export function scanImpureKernelFiles(root = process.cwd()): Array<{ file: string; violations: string[] }> {
  const out: Array<{ file: string; violations: string[] }> = [];
  for (const file of sourceFilesUnder(root, 'src/kernel')) {
    if (isTestFile(file)) continue;
    const violations = kernelViolationsForSource(file, fs.readFileSync(path.join(root, file), 'utf8'));
    if (violations.length) out.push({ file, violations });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

type AreaLayer = 'pure' | 'ui' | 'commands' | 'server' | 'routes' | 'unknown';

function areaInfo(file: string): { area: string; layer: AreaLayer; rest: string } | null {
  const match = /^src\/areas\/([^/]+)\/(.*)$/.exec(file);
  if (!match) return null;
  const [, area, rest] = match;
  if (rest === 'model.ts' || rest === 'public.ts' || rest === 'help.ts' || rest.startsWith('domain/') || rest.startsWith('reads/')) {
    return { area, layer: 'pure', rest };
  }
  if (rest.startsWith('ui/')) return { area, layer: 'ui', rest };
  if (rest.startsWith('commands/')) return { area, layer: 'commands', rest };
  if (rest === 'server.ts' || rest.startsWith('server/')) return { area, layer: 'server', rest };
  if (rest === 'routes.ts') return { area, layer: 'routes', rest };
  return { area, layer: 'unknown', rest };
}

/** Rules for a file inside one new area (docs/design/STRUCTURE.md §2). */
export function areaViolationsForSource(file: string, source: string): string[] {
  const info = areaInfo(file);
  if (!info) return [];
  const { area, layer } = info;
  const violations: string[] = [];
  if (layer === 'unknown') {
    violations.push(`${file}:1 — area files live in model.ts, domain/, reads/, commands/, server/, routes.ts, ui/, public.ts or help.ts`);
  }
  for (const { specifier, line } of valueImportsOf(source)) {
    const resolved = resolveSpecifier(file, specifier);
    if (!resolved) {
      if ((layer === 'pure' || layer === 'ui') && FORBIDDEN_PURE_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — ${layer} must not import framework or I/O package (${specifier})`);
      }
      if (layer === 'ui' && FORBIDDEN_UI_PACKAGES.test(specifier) && !FORBIDDEN_PURE_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — ui must not import server package (${specifier})`);
      }
      continue;
    }
    if (isLegacySrcPath(resolved)) {
      violations.push(`${file}:${line} — new area code must not import an old place (${specifier}); use src/kernel, src/ui, src/areas or another area's public.ts/server.ts`);
    }
    const ownPrefix = `src/areas/${area}/`;
    if (resolved.startsWith(ownPrefix)) {
      const rest = resolved.slice(ownPrefix.length);
      const serverSide = rest === 'server.ts' || rest === 'server' || rest.startsWith('server/');
      const commandSide = rest.startsWith('commands/');
      const uiSide = rest.startsWith('ui/');
      const routeSide = rest === 'routes.ts' || rest === 'routes';
      if (layer === 'pure' && (serverSide || commandSide || uiSide || routeSide)) {
        violations.push(`${file}:${line} — pure area code must not import its own ${serverSide ? 'server' : commandSide ? 'commands' : uiSide ? 'ui' : 'routes'} (${specifier})`);
      }
      if (layer === 'ui' && (serverSide || commandSide || routeSide)) {
        violations.push(`${file}:${line} — area ui must not import its own server, commands or routes (${specifier})`);
      }
      if (layer === 'commands' && (uiSide || routeSide)) {
        violations.push(`${file}:${line} — area commands must not import ui or routes (${specifier})`);
      }
      if ((layer === 'server' || layer === 'routes') && uiSide) {
        violations.push(`${file}:${line} — area server and routes must not import ui (${specifier})`);
      }
    }
    const areaMatch = /^src\/areas\/([^/]+)\/(.+)$/.exec(resolved);
    if (areaMatch && areaMatch[1] !== area) {
      const other = areaMatch[1];
      const rest = areaMatch[2];
      const browserSafe = rest === 'public.ts' || rest === 'public';
      const serverEntry = rest === 'server.ts' || rest === 'server';
      const allowed = layer === 'pure' || layer === 'ui'
        ? browserSafe
        : (browserSafe || serverEntry);
      if (!allowed) {
        violations.push(`${file}:${line} — another area is reached only through its ${layer === 'pure' || layer === 'ui' ? 'public.ts' : 'public.ts or server.ts'} (${specifier}); deep imports are not allowed (${other})`);
      }
    }
  }
  if (layer === 'pure') violations.push(...runtimeViolations(file, source));
  return violations;
}

/** Rules for the shared UI home src/ui. */
export function uiViolationsForSource(file: string, source: string): string[] {
  if (!file.startsWith('src/ui/')) return [];
  const violations: string[] = [];
  for (const { specifier, line } of valueImportsOf(source)) {
    const resolved = resolveSpecifier(file, specifier);
    if (!resolved) {
      if (FORBIDDEN_UI_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — shared ui must not import server package (${specifier})`);
      }
      continue;
    }
    if (isLegacySrcPath(resolved)) {
      violations.push(`${file}:${line} — shared ui must not import an old place (${specifier}); use src/ui, src/kernel or an area's public.ts`);
    }
    if (resolved.startsWith('src/areas/') && !resolved.endsWith('/public.ts') && !resolved.endsWith('/public')) {
      violations.push(`${file}:${line} — shared ui reaches an area only through its public.ts (${specifier})`);
    }
  }
  return violations;
}

/** Extensions use the extension contract, commands and the posting port; never an area's private server or command files. */
export function extensionViolationsForSource(file: string, source: string): string[] {
  if (!file.startsWith('src/extensions/')) return [];
  const violations: string[] = [];
  for (const { specifier, line } of valueImportsOf(source)) {
    const resolved = resolveSpecifier(file, specifier);
    if (!resolved) continue;
    const match = /^src\/areas\/([^/]+)\/(.+)$/.exec(resolved);
    if (match && match[2] !== 'public.ts' && match[2] !== 'public') {
      violations.push(`${file}:${line} — extensions must not import an area's ${match[2]} (${specifier}); use the extension contract, commands or the posting port`);
    }
  }
  return violations;
}

export function newHomeViolationsForSource(file: string, source: string): string[] {
  return [
    ...areaViolationsForSource(file, source),
    ...uiViolationsForSource(file, source),
    ...extensionViolationsForSource(file, source),
  ];
}

export function scanNewHomeViolations(root = process.cwd()): string[] {
  const violations: string[] = [];
  for (const dir of ['src/areas', 'src/ui', 'src/extensions']) {
    for (const file of sourceFilesUnder(root, dir)) {
      if (isTestFile(file)) continue;
      violations.push(...newHomeViolationsForSource(file, fs.readFileSync(path.join(root, file), 'utf8')));
    }
  }
  return violations;
}

export function scanStructure(root = process.cwd()): StructureScan {
  const counts = legacyFileCounts(root);
  const reportFiles = scanClientServerReportImports(root);
  const kernelFiles = scanImpureKernelFiles(root).map(entry => entry.file);
  return {
    legacyFileCounts: counts,
    legacyTotal: Object.values(counts).reduce((sum, count) => sum + count, 0),
    importExceptions: {
      clientImportsServerReports: { count: reportFiles.length, files: reportFiles },
      impureKernelFiles: { count: kernelFiles.length, files: kernelFiles },
    },
  };
}

/** Return a baseline that is the same or lower. Any increase throws, listing every place that must move instead. */
export function lowerBaseline(existing: StructureBaseline, current: StructureScan): { baseline: StructureBaseline; changed: boolean } {
  const problems: string[] = [];
  for (const [place, count] of Object.entries(current.legacyFileCounts)) {
    const allowed = existing.legacyFileCounts[place] ?? 0;
    if (count > allowed) {
      problems.push(`${place}: ${count} files > ${allowed} allowed (old folder is closed; move or add new code in src/areas, src/kernel or src/ui)`);
    }
  }
  if (current.legacyTotal > existing.legacyTotal) {
    problems.push(`old-place total: ${current.legacyTotal} > ${existing.legacyTotal} allowed`);
  }
  const checkList = (label: string, base: ImportExceptionList, now: ImportExceptionList) => {
    if (now.count > base.count || now.files.length > base.files.length) {
      problems.push(`${label}: ${now.count} > ${base.count} allowed`);
    }
    const allowed = new Set(base.files);
    for (const file of now.files) {
      if (!allowed.has(file)) problems.push(`${label}: new exception ${file} (a new wrong import must move to the right place)`);
    }
  };
  checkList('files importing src/server/reports', existing.importExceptions.clientImportsServerReports, current.importExceptions.clientImportsServerReports);
  checkList('impure src/kernel files', existing.importExceptions.impureKernelFiles, current.importExceptions.impureKernelFiles);

  if (problems.length) {
    throw new Error(`structure-baseline.json may only go down:\n- ${problems.join('\n- ')}\nFix the places above; do not raise the baseline.`);
  }

  const next: StructureBaseline = {
    description: existing.description,
    legacyFileCounts: current.legacyFileCounts,
    legacyTotal: current.legacyTotal,
    importExceptions: current.importExceptions,
  };
  return { baseline: next, changed: JSON.stringify(next) !== JSON.stringify(existing) };
}

const baselinePath = (root = process.cwd()) => path.join(root, 'structure-baseline.json');

function main(): void {
  const root = process.cwd();
  const current = scanStructure(root);
  if (!process.argv.includes('--write-baseline')) {
    process.stdout.write(`${JSON.stringify(current, null, 2)}\n`);
    return;
  }
  const file = baselinePath(root);
  if (!fs.existsSync(file)) {
    throw new Error('structure-baseline.json is missing. Take it from origin/main; the baseline cannot be started from what is here now.');
  }
  const existing = JSON.parse(fs.readFileSync(file, 'utf8')) as StructureBaseline;
  const { baseline, changed } = lowerBaseline(existing, current);
  if (!changed) {
    console.log('No structure baseline improvements found. Baseline remains unchanged.');
    return;
  }
  fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log('structure-baseline.json lowered.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
