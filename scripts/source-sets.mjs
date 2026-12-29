/**
 * One answer to "which files are server code?", "which are screens?" and "which are shared code?".
 *
 * AI #21 design, STRUCTURE.md §2: checks must keep seeing moved code. This helper knows both the
 * old places and the final places, so moving a file from src/server to src/areas/<area>/server or
 * from src/components to src/areas/<area>/ui keeps it in the same set. `src/tests/source-file-sets.test.ts`
 * fails when a source file under src/ belongs to none of the known places.
 */
import fs from 'node:fs';
import path from 'node:path';
import { LEGACY_ROOTS, GENERATED_PREFIXES, isGeneratedFile } from './ci-change-scope.mjs';
export { LEGACY_ROOTS, isGeneratedFile };

export const AREA_NAMES = [
  'accounting', 'sales', 'crm', 'purchases', 'banking', 'stock', 'assets',
  'payroll', 'work', 'tax', 'reports', 'assistant', 'platform', 'search', 'connect-ai', 'email', 'setup',
];

const OLD_SERVER_ROOT = 'src/server';
const OLD_SCREEN_ROOT = 'src/components';
const OLD_SINGLETON_SHARED_ROOTS = ['src/accounting', 'src/config', 'src/constants', 'src/content', 'src/core', 'src/domain', 'src/model', 'src/modules', 'src/plugins'];
const OLD_SERVICE_ROOTS = ['src/hooks', 'src/services', 'src/stores', 'src/lib'];

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
/** New-layout places that a check must read as well as the old folder. */
const NEW_LAYOUT_PREFIXES = ['src/areas/', 'src/kernel/', 'src/ui/', 'src/generated/'];
const COMPONENT_SUB_AREA = {
  assets: 'assets',
  banking: 'banking',
  sales: 'sales',
  purchases: 'purchases',
  inventory: 'stock',
  hr: 'payroll',
  projects: 'work',
  intelligence: 'assistant',
  reporting: 'reports',
  platform: 'platform',
};
/** Report screens moved from an old component report folder to another area's ui home. */
const MOVED_REPORT_SCREENS = new Map([
  ['src/areas/work/ui/MilestoneBillingReportView.tsx', 'src/components/reporting'],
  ['src/areas/work/ui/ProjectProfitabilityView.tsx', 'src/components/ledger'],
  ['src/areas/work/ui/TimeByProjectReportView.tsx', 'src/components/reporting'],
]);

/** Code-point order, stable on every machine and across locales. */
export function compareSourcePaths(a, b) {
  return a === b ? a.localeCompare(b) : (a < b ? -1 : 1);
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function walk(root, relDir) {
  const absolute = path.join(root, relDir);
  if (!fs.existsSync(absolute)) return [];
  const out = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const rel = toPosix(path.relative(root, path.join(absolute, entry.name)));
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      out.push(...walk(root, rel));
    } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
      out.push(rel);
    }
  }
  return out.sort(compareSourcePaths);
}

export function isSourceFile(file) {
  return SOURCE_EXT.test(file);
}

export function isTestFile(file) {
  return file.startsWith('src/tests/')
    || /(?:^|\/)(?:tests?|__tests__|fixtures?|__fixtures__)\//.test(file)
    || /(?:^|\.)(?:test|spec)\.[cm]?[jt]sx?$/.test(file.split('/').at(-1) ?? '');
}

export function isDeclarationFile(file) {
  return /\.d\.[cm]?[jt]sx?$/.test(file);
}

/**
 * Classify one source file by where it lives.
 * kind: test | generated | locale | extension | kernel | ui | area | legacy | unknown
 * role: server | screen | shared | none
 */
export function classifySourceFile(file) {
  const rel = toPosix(file);
  if (rel.startsWith('src/tests/')) return { kind: 'test', role: 'none', place: 'src/tests' };
  if (isGeneratedFile(rel)) return { kind: 'generated', role: 'none', place: 'src/generated' };
  if (rel.startsWith('src/locales/')) return { kind: 'locale', role: 'none', place: 'src/locales' };
  if (rel.startsWith('src/extensions/')) return { kind: 'extension', role: 'none', place: 'src/extensions' };
  if (rel.startsWith('src/kernel/')) return { kind: 'kernel', role: 'shared', place: 'src/kernel' };
  if (rel.startsWith('src/ui/')) return { kind: 'ui', role: 'screen', place: 'src/ui' };

  const area = /^src\/areas\/([^/]+)\/(.+)$/.exec(rel);
  if (area) {
    const [, name, rest] = area;
    if (!AREA_NAMES.includes(name)) return { kind: 'unknown', role: 'none', place: rel };
    if (rest === 'model.ts' || rest === 'public.ts' || rest === 'help.ts' || rest.startsWith('domain/') || rest.startsWith('reads/')) {
      return { kind: 'area', role: 'shared', place: `src/areas/${name}`, area: name, layer: 'shared' };
    }
    if (rest.startsWith('ui/')) return { kind: 'area', role: 'screen', place: `src/areas/${name}`, area: name, layer: 'screen' };
    if (rest === 'server.ts' || rest.startsWith('server/') || rest.startsWith('commands/') || rest === 'routes.ts' || rest.startsWith('routes/')) {
      return { kind: 'area', role: 'server', place: `src/areas/${name}`, area: name, layer: 'server' };
    }
    return { kind: 'unknown', role: 'none', place: rel };
  }

  if (/^src\/[^/]+$/.test(rel)) {
    return { kind: 'legacy', role: path.posix.basename(rel) === 'server.ts' ? 'server' : 'shared', place: 'src' };
  }

  for (const root of LEGACY_ROOTS) {
    if (root === 'src') continue;
    if (rel.startsWith(`${root}/`)) {
      const role = root === OLD_SERVER_ROOT ? 'server' : root === OLD_SCREEN_ROOT ? 'screen' : 'shared';
      return { kind: 'legacy', role, place: root };
    }
  }
  return { kind: 'unknown', role: 'none', place: rel };
}

/**
 * Every source file under src/ (includes tests, generated files and declarations by default, to
 * match the repository-wide inventories).
 */
export function allSourceFiles(root = process.cwd(), options = {}) {
  const { includeTests = true, includeGenerated = true, includeDeclarations = true } = options;
  return walk(root, 'src').filter(file => (
    (includeTests || !isTestFile(file))
    && (includeGenerated || !isGeneratedFile(file))
    && (includeDeclarations || !isDeclarationFile(file))
  ));
}

function withOptions(root, options, predicate) {
  const { includeTests = false, includeGenerated = false, includeDeclarations = false } = options;
  return allSourceFiles(root, { includeTests: true, includeGenerated: true, includeDeclarations: true })
    .filter(file => (includeTests || !isTestFile(file))
      && (includeGenerated || !isGeneratedFile(file))
      && (includeDeclarations || !isDeclarationFile(file)))
    .filter(predicate);
}

/** Server-side product files under src: old src/server plus each area's server.ts, server/, commands/ and routes, and the shared report readers that moved out of src/server/reports. */
export function allServerFiles(root = process.cwd(), options = {}) {
  return withOptions(root, options, file => classifySourceFile(file).role === 'server' || file.startsWith('src/areas/reports/reads/'))
    .filter(file => file !== 'server.ts');
}

/** Files under api/ (the Vercel function entry points that are part of the server surface). */
export function allApiFiles(root = process.cwd(), options = {}) {
  const { includeTests = false, includeGenerated = false, includeDeclarations = false } = options;
  return walk(root, 'api').filter(file => (
    (includeTests || !isTestFile(file))
    && (includeGenerated || !isGeneratedFile(file))
    && (includeDeclarations || !isDeclarationFile(file))
  ));
}

/** server.ts at the repo root when it exists. */
export function serverEntryFiles(root = process.cwd()) {
  return fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : [];
}

/** server.ts, api/ and all server files under src. Used by checks that read the whole server surface. */
export function allServerFilesWithEntry(root = process.cwd(), options = {}) {
  return [...new Set([
    ...serverEntryFiles(root),
    ...allApiFiles(root, options),
    ...allServerFiles(root, options),
  ])].sort(compareSourcePaths);
}

function isNewLayoutFile(file) {
  return NEW_LAYOUT_PREFIXES.some(prefix => file.startsWith(prefix));
}

function newAreaRest(file) {
  const match = /^src\/areas\/([^/]+)\/(.*)$/.exec(file);
  return match ? { area: match[1], rest: match[2] } : null;
}

function futureMatchForLegacyRoot(file, legacyRoot) {
  if (!isNewLayoutFile(file)) return false;
  if (MOVED_REPORT_SCREENS.get(file) === legacyRoot) return true;
  const area = newAreaRest(file);
  const isServerOrReportRead = () => classifySourceFile(file).role === 'server' || file.startsWith('src/areas/reports/reads/');
  const baseRoot = legacyRoot.startsWith('src/components')
    ? 'src/components'
    : legacyRoot.startsWith('src/server')
      ? 'src/server'
      : [...LEGACY_ROOTS]
        .filter(root => root !== 'src' && (legacyRoot === root || legacyRoot.startsWith(`${root}/`)))
        .sort((a, b) => b.length - a.length)[0] ?? legacyRoot;
  if (legacyRoot.startsWith('src/components')) {
    const sub = legacyRoot.slice('src/components'.length).replace(/^\//, '');
    if (!sub) return classifySourceFile(file).role === 'screen';
    if (sub === 'ui' || sub === 'common' || sub === 'layout') return file.startsWith('src/ui/');
    const mapped = COMPONENT_SUB_AREA[sub];
    if (mapped) return area?.area === mapped && area.rest.startsWith('ui/');
    if (sub === 'ledger' || sub === 'finance' || sub === 'accounting') {
      return Boolean(area && ['accounting', 'reports'].includes(area.area) && area.rest.startsWith('ui/'));
    }
    return classifySourceFile(file).role === 'screen';
  }
  if (legacyRoot.startsWith('src/server')) {
    const sub = legacyRoot.slice('src/server'.length).replace(/^\//, '');
    if (!sub || sub === 'services') return isServerOrReportRead();
    if (sub === 'routes') {
      return Boolean(area && (area.rest === 'routes.ts' || area.rest.startsWith('routes/')));
    }
    if (sub === 'commands') return Boolean(area && area.rest.startsWith('commands/'));
    if (sub === 'reports') return Boolean(area && area.area === 'reports');
    if (sub === 'jobs' || sub === 'auth' || sub === 'middleware' || sub === 'db' || sub === 'http' || sub === 'utils' || sub === 'storage' || sub === 'events' || sub === 'config') {
      return Boolean(area && area.area === 'platform') || file.startsWith('src/kernel/');
    }
    return isServerOrReportRead();
  }
  if (baseRoot === 'src/core') return classifySourceFile(file).role === 'screen' || file.startsWith('src/ui/');
  if (['src/hooks', 'src/stores', 'src/services'].includes(baseRoot)) {
    return classifySourceFile(file).role === 'screen' || file.startsWith('src/ui/') || file.startsWith('src/kernel/') || Boolean(area && ['ui/', 'domain/', 'reads/', 'server/'].some(part => area.rest.startsWith(part)));
  }
  if (['src/lib', 'src/model', 'src/domain', 'src/accounting', 'src/config', 'src/constants', 'src/content', 'src/modules', 'src/plugins'].includes(baseRoot)) {
    return file.startsWith('src/kernel/') || (baseRoot === 'src/lib' && file.startsWith('src/generated/'))
      || Boolean(area && (['domain/', 'reads/', 'server/', 'ui/'].some(part => area.rest.startsWith(part)) || area.rest === 'model.ts' || area.rest === 'public.ts' || area.rest === 'help.ts'));
  }
  if (legacyRoot === 'src/App.tsx' || legacyRoot === 'src/main.tsx') {
    return file === `src/ui/${path.posix.basename(legacyRoot)}` || file === legacyRoot;
  }
  return false;
}

/**
 * Source files that a check naming old folders must keep reading after moves. Today it returns the
 * files under those old folders; after a move it also returns the same files from their new homes
 * (src/ui, src/areas/<area>/, src/kernel, src/generated). `folders` may be folders or single files.
 */
export function sourceFilesForLegacyRoots(root = process.cwd(), folders = [], options = {}) {
  const all = allSourceFiles(root, options);
  const wanted = folders.map(folder => toPosix(folder).replace(/^\.\//, '').replace(/\/$/, ''));
  const old = all.filter(file => wanted.some(folder => file === folder || file.startsWith(`${folder}/`)));
  const future = all.filter(file => wanted.some(folder => futureMatchForLegacyRoot(file, folder)));
  return [...new Set([...old, ...future])].sort(compareSourcePaths);
}

/** Route files: old src/server/routes plus each area's routes.ts/routes/. */
export function allRouteFiles(root = process.cwd(), options = {}) {
  return sourceFilesForLegacyRoots(root, ['src/server/routes'], options);
}

/** Command files: old src/server/commands plus each area's commands/. */
export function allCommandFiles(root = process.cwd(), options = {}) {
  return sourceFilesForLegacyRoots(root, ['src/server/commands'], options);
}

/** Generated command/assistant output, old locations and the final src/generated tree. */
export function allGeneratedFiles(root = process.cwd()) {
  const old = allSourceFiles(root, { includeTests: true, includeGenerated: true, includeDeclarations: true })
    .filter(file => GENERATED_PREFIXES.some(prefix => file.startsWith(prefix)));
  const future = allSourceFiles(root, { includeTests: true, includeGenerated: true, includeDeclarations: true })
    .filter(file => file.startsWith('src/generated/'));
  return [...new Set([...old, ...future])].sort(compareSourcePaths);
}

/** Report screens: old reporting/ledger/finance component folders plus new area UI homes. */
export function allReportScreenFiles(root = process.cwd(), options = {}) {
  return sourceFilesForLegacyRoots(root, ['src/components/reporting', 'src/components/ledger', 'src/components/finance'], options);
}

/** Tax table modules: old src/lib/tax plus the Tax area's domain/reads homes. */
export function allTaxFiles(root = process.cwd(), options = {}) {
  return sourceFilesForLegacyRoots(root, ['src/lib/tax'], options);
}

/** Data type sources: src/types.ts, src/model and each area's public model/kernel pieces. */
export function allDataTypeFiles(root = process.cwd(), options = {}) {
  const all = allSourceFiles(root, options);
  const files = all.filter(file => file === 'src/types.ts' || file.startsWith('src/model/')
    || /^src\/areas\/[^/]+\/model\.ts$/.test(file));
  return [...new Set(files)].sort(compareSourcePaths);
}

/** The server entry's registered route files plus serverKit, old and new import paths. */
export function serverSourceFiles(root = process.cwd()) {
  const serverPath = path.join(root, 'server.ts');
  if (!fs.existsSync(serverPath)) return [];
  const server = fs.readFileSync(serverPath, 'utf8');
  const files = ['src/server/http/serverKit.ts', 'src/areas/platform/server/http/serverKit.ts']
    .filter(file => fs.existsSync(path.join(root, file)));
  for (const m of server.matchAll(/import\s*\{\s*register\w+Routes\s*\}\s*from\s*["']\.\/((?:src\/server\/routes\/|src\/areas\/[^"']+\/(?:routes\/|routes\.ts|server\/))[\w./-]+?)["']/g)) {
    const file = m[1].endsWith('.ts') ? m[1] : `${m[1]}.ts`;
    if (fs.existsSync(path.join(root, file))) files.push(file);
  }
  return [...new Set(files)].sort(compareSourcePaths);
}

/** Unit tests in src/tests, old co-located test dirs and new-layout homes. */
export function allUnitTestFiles(root = process.cwd(), extraDirs = []) {
  const files = sourceFilesForLegacyRoots(root, ['src/tests', 'src/lib', 'src/server/utils', ...extraDirs], { includeTests: true, includeGenerated: true, includeDeclarations: true })
    .filter(file => /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));
  return [...new Set(files)].sort(compareSourcePaths);
}

/**
 * Representative final-layout home for an old-layout source file. Used by the move-loss proof:
 * every file a check reads today is mapped to the final home that keeps its role, then the check
 * must read that mapped path from a temporary tree. Already-final paths are returned unchanged.
 */
export function mapLegacyFileToFinalHome(file) {
  const rel = toPosix(file);
  if (rel.startsWith('src/generated/') || rel.startsWith('src/areas/') || rel.startsWith('src/kernel/')
    || rel.startsWith('src/ui/') || rel.startsWith('src/locales/') || rel.startsWith('src/extensions/') || rel.startsWith('src/tests/')) return rel;
  if (rel === 'server.ts' || rel.startsWith('api/')) return rel;
  if (rel.startsWith('src/lib/commandSchemas.generated/')) return `src/generated/commands/schemas/${rel.slice('src/lib/commandSchemas.generated/'.length)}`;
  if (rel.startsWith('src/lib/commandManifests.generated/')) return `src/generated/commands/manifests/${rel.slice('src/lib/commandManifests.generated/'.length)}`;
  if (rel === 'src/lib/commands.generated.ts') return 'src/generated/commands/index.ts';
  if (rel === 'src/types.ts') return 'src/areas/platform/model.ts';
  if (rel.startsWith('src/model/')) return 'src/areas/platform/model.ts';
  if (rel === 'src/App.tsx' || rel === 'src/main.tsx') return `src/ui/${path.posix.basename(rel)}`;
  if (/^src\/[^/]+$/.test(rel)) return `src/kernel/${path.posix.basename(rel)}`;
  if (rel.startsWith('src/components/')) {
    const rest = rel.slice('src/components/'.length);
    const slash = rest.indexOf('/');
    if (slash < 0) return `src/areas/reports/ui/${rest}`;
    const sub = rest.slice(0, slash);
    const tail = rest.slice(slash + 1);
    if (['ui', 'common', 'layout'].includes(sub)) return `src/ui/${tail}`;
    if (sub === 'reporting') return `src/areas/reports/ui/${tail}`;
    if (['ledger', 'finance', 'accounting'].includes(sub)) return `src/areas/accounting/ui/${tail}`;
    const area = COMPONENT_SUB_AREA[sub];
    if (area) return `src/areas/${area}/ui/${tail}`;
    return `src/areas/reports/ui/${sub}/${tail}`;
  }
  if (rel.startsWith('src/server/')) {
    const rest = rel.slice('src/server/'.length);
    const slash = rest.indexOf('/');
    if (slash < 0) return `src/areas/platform/server/${rest}`;
    const sub = rest.slice(0, slash);
    const tail = rest.slice(slash + 1);
    if (sub === 'routes') return `src/areas/platform/routes/${tail}`;
    if (sub === 'commands') return `src/areas/platform/commands/${tail}`;
    if (sub === 'reports') return `src/areas/reports/reads/${tail}`;
    if (sub === 'assets') return `src/areas/assets/server/${tail}`;
    return `src/areas/platform/server/${sub}/${tail}`;
  }
  if (rel.startsWith('src/lib/tax/')) return `src/areas/tax/domain/tax/${rel.slice('src/lib/tax/'.length)}`;
  if (rel.startsWith('src/lib/')) return `src/kernel/${rel.slice('src/lib/'.length)}`;
  if (rel.startsWith('src/services/')) return `src/areas/platform/domain/${rel.slice('src/services/'.length)}`;
  if (rel.startsWith('src/accounting/')) return `src/areas/accounting/domain/${rel.slice('src/accounting/'.length)}`;
  if (rel.startsWith('src/core/')) return `src/ui/core/${rel.slice('src/core/'.length)}`;
  if (rel.startsWith('src/hooks/')) return `src/areas/platform/ui/hooks/${rel.slice('src/hooks/'.length)}`;
  if (rel.startsWith('src/stores/')) return `src/ui/state/${rel.slice('src/stores/'.length)}`;
  const shared = /^src\/(config|constants|content|domain|modules|plugins)\/(.*)$/.exec(rel);
  if (shared) return `src/kernel/${shared[1]}/${shared[2]}`;
  return `src/kernel/legacy/${rel.replace(/^src\//, '')}`;
}

/** Every screen file: old src/components, new shared src/ui and each area's ui/. */
export function allScreenFiles(root = process.cwd(), options = {}) {
  return withOptions(root, options, file => classifySourceFile(file).role === 'screen');
}

/** Shared code: old shared folders, new src/kernel and each area's model/domain/reads/public/help. */
export function allSharedCodeFiles(root = process.cwd(), options = {}) {
  return withOptions(root, options, file => classifySourceFile(file).role === 'shared');
}

/** Browser code that may call the API: every screen plus the old hooks/services folders. */
export function allBrowserApiCallerFiles(root = process.cwd()) {
  return withOptions(root, {}, file => {
    const info = classifySourceFile(file);
    return info.role === 'screen' || file.startsWith('src/hooks/') || file.startsWith('src/services/');
  });
}

/** Browser code that may write the database directly: every screen plus the old hooks/stores folders. */
export function allBrowserDatabaseFiles(root = process.cwd()) {
  return withOptions(root, {}, file => {
    const info = classifySourceFile(file);
    return info.role === 'screen' || file.startsWith('src/hooks/') || file.startsWith('src/stores/');
  });
}

/** Old service/shared roots still present; zero files once the folder moves. */
export function legacyFilesUnder(root, folders) {
  return allSourceFiles(root, { includeTests: false, includeGenerated: false, includeDeclarations: false })
    .filter(file => folders.some(folder => file.startsWith(`${folder}/`)));
}

/** Source files under src/ that belong to no known old or final place. Must stay empty. */
export function unclassifiedSourceFiles(root = process.cwd()) {
  return allSourceFiles(root).filter(file => classifySourceFile(file).kind === 'unknown');
}

export function sourceSetCounts(root = process.cwd()) {
  return {
    allSource: allSourceFiles(root).length,
    server: allServerFiles(root).length,
    serverWithEntry: allServerFilesWithEntry(root).length,
    screens: allScreenFiles(root).length,
    shared: allSharedCodeFiles(root).length,
    apiCallers: allBrowserApiCallerFiles(root).length,
    browserDatabase: allBrowserDatabaseFiles(root).length,
    unclassified: unclassifiedSourceFiles(root).length,
    legacySharedRoots: OLD_SINGLETON_SHARED_ROOTS.length + OLD_SERVICE_ROOTS.length,
  };
}
