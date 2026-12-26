/**
 * Guard for the shared file sets (AI #21 design, STRUCTURE.md §2, review of #1702 point 1).
 *
 * Checks that scan "all server files", "all screens" or "all shared code" must use
 * scripts/source-sets.mjs, which knows both today's folders and the final src/areas layout.
 * A move from an old folder to its new home must keep the check reading the same files. Read
 * counts are only a half-blind-scan floor (80% of today's count); the real-list move proof below
 * maps every file a switched check reads today to its final home and asks the check reads it there.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  allCommandFiles,
  allDataTypeFiles,
  allGeneratedFiles,
  allReportScreenFiles,
  allRouteFiles,
  allScreenFiles,
  allServerFiles,
  allServerFilesWithEntry,
  allSharedCodeFiles,
  allSourceFiles,
  allTaxFiles,
  allUnitTestFiles,
  classifySourceFile,
  mapLegacyFileToFinalHome,
  serverSourceFiles,
  sourceFilesForLegacyRoots,
  sourceSetCounts,
  unclassifiedSourceFiles,
} from '../../scripts/source-sets.mjs';

/** Today's real counts on main (25 Dec 2026), before the moves. The guard below keeps 80% of each at least. */
const RECORDED_READ_COUNTS = {
  allSource: 5115,
  server: 593,
  serverWithEntry: 595,
  screens: 764,
  shared: 1096,
  apiCallers: 898,
  browserDatabase: 877,
} as const;

function write(root: string, file: string): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, 'export {};\n');
}

test('every source file under src/ belongs to a known old or final place', () => {
  const unknown = unclassifiedSourceFiles();
  assert.deepEqual(unknown, [], `These source files belong to no known place (old folder, area, kernel, ui, extension, locale, generated or tests):\n${unknown.join('\n')}`);
});

test('the shared sets know today\'s folders and the final layout', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-source-sets-'));
  try {
    write(root, 'server.ts');
    write(root, 'api/index.mjs');
    write(root, 'src/server/a.ts');
    write(root, 'src/areas/assets/server/b.ts');
    write(root, 'src/areas/assets/commands/c.ts');
    write(root, 'src/areas/assets/routes.ts');
    write(root, 'src/components/Old.tsx');
    write(root, 'src/ui/Shared.tsx');
    write(root, 'src/areas/assets/ui/Asset.tsx');
    write(root, 'src/lib/u.ts');
    write(root, 'src/kernel/m.ts');
    write(root, 'src/areas/assets/domain/d.ts');
    write(root, 'src/areas/assets/model.ts');
    write(root, 'src/areas/unknown/x.ts');
    write(root, 'src/areas/assets/other/y.ts');
    write(root, 'src/newfolder/z.ts');

    assert.deepEqual(allServerFiles(root), [
      'src/areas/assets/commands/c.ts',
      'src/areas/assets/routes.ts',
      'src/areas/assets/server/b.ts',
      'src/server/a.ts',
    ]);
    assert.deepEqual(allScreenFiles(root), [
      'src/areas/assets/ui/Asset.tsx',
      'src/components/Old.tsx',
      'src/ui/Shared.tsx',
    ]);
    assert.deepEqual(allSharedCodeFiles(root), [
      'src/areas/assets/domain/d.ts',
      'src/areas/assets/model.ts',
      'src/kernel/m.ts',
      'src/lib/u.ts',
    ]);
    assert.equal(classifySourceFile('src/kernel/m.ts').kind, 'kernel');
    assert.equal(classifySourceFile('src/areas/assets/domain/d.ts').kind, 'area');
    assert.deepEqual(unclassifiedSourceFiles(root), [
      'src/areas/assets/other/y.ts',
      'src/areas/unknown/x.ts',
      'src/newfolder/z.ts',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('moving a file from an old folder to its new home keeps the count each check reads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-source-sets-move-'));
  try {
    write(root, 'src/server/a.ts');
    write(root, 'src/components/Old.tsx');
    write(root, 'src/lib/u.ts');
    const before = {
      server: allServerFiles(root).length,
      screens: allScreenFiles(root).length,
      shared: allSharedCodeFiles(root).length,
    };
    fs.rmSync(path.join(root, 'src/server/a.ts'));
    fs.rmSync(path.join(root, 'src/components/Old.tsx'));
    fs.rmSync(path.join(root, 'src/lib/u.ts'));
    write(root, 'src/areas/assets/server/a.ts');
    write(root, 'src/areas/assets/ui/Old.tsx');
    write(root, 'src/areas/assets/domain/u.ts');
    assert.deepEqual({
      server: allServerFiles(root).length,
      screens: allScreenFiles(root).length,
      shared: allSharedCodeFiles(root).length,
    }, before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** Today's real read counts (25 Dec 2026). The floor is 80% of today's count: a guard against an empty or half-blind scan, not a ban on deleting or merging files. */
const SCAN_FLOOR_RATIO = 0.8;
const scanFloor = (today: number) => Math.floor(today * SCAN_FLOOR_RATIO);
const SWITCHED_CHECK_READ_FLOORS: Array<{ check: string; today: number; files: () => string[] }> = [
  { check: 'scripts/quality-metrics.ts screens', today: 764, files: () => allScreenFiles() },
  { check: 'scripts/api-ui-parity.mjs', today: 5115, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }) },
  { check: 'scripts/i18n-server-sentences.ts', today: 548, files: () => allServerFiles() },
  { check: 'src/tests/security-sec5-keys-stepup-outbound.test.ts', today: 593, files: () => allServerFiles() },
  { check: 'src/tests/aud05-job-registry.test.ts', today: 593, files: () => allServerFiles() },
  { check: 'scripts/bug-patterns.ts', today: 1513, files: () => [
    ...sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks', 'src/stores', 'src/services', 'src/core'], { includeTests: true, includeGenerated: false, includeDeclarations: true })
      .filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
    ...allServerFiles(process.cwd(), { includeTests: true, includeGenerated: false, includeDeclarations: true })
      .filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
  ] },
  { check: 'scripts/ci-doc-tests.mjs', today: 2050, files: () => allUnitTestFiles(process.cwd(), ['src/tests', 'src/lib', 'src/server/utils']).filter(f => /\.test\.tsx?$/.test(f)) },
  { check: 'scripts/commands-baseline.ts', today: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }) },
  { check: 'scripts/frontend-control-inventory.mjs sharedUi', today: 39, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components/ui'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.[jt]sx?$/.test(f) && !/\.d\.[jt]s$/.test(f)) },
  { check: 'scripts/i18n-plain-scan.ts', today: 891, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/core', 'src/hooks', 'src/extensions', 'src/App.tsx', 'src/main.tsx'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f) && !f.includes('src/components/dev/')) },
  { check: 'scripts/idempotency-route-inventory.ts', today: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'scripts/ready.mjs tests', today: 2050, files: () => allUnitTestFiles() },
  { check: 'scripts/ready.test.mjs tests', today: 2050, files: () => allUnitTestFiles() },
  { check: 'scripts/sandbox-sql-baseline.ts', today: 578, files: () => allServerFilesWithEntry(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => !/^src\/(?:server\/db|areas\/platform\/server\/db)\//.test(f)) },
  { check: 'scripts/validate-tax-tables.ts', today: 67, files: () => allTaxFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => (f.startsWith('src/lib/tax/') || f.startsWith('src/areas/tax/domain/tax/')) && f.endsWith('.ts') && !f.endsWith('.d.ts')) },
  { check: 'src/tests/agent10-document-url.test.ts', today: 726, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx')) },
  { check: 'src/tests/audit-idempotency-body-limits.test.ts', today: 93, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !(f.startsWith('src/server/routes/') && f.slice('src/server/routes/'.length).includes('/'))) },
  { check: 'src/tests/c88-pdf-frame.test.ts', today: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/design-system-contract.test.ts', today: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/dialog-keyboard-a259.test.tsx', today: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/document-math-tax.test.ts', today: 5115, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => f.endsWith('.ts') || f.endsWith('.tsx')) },
  { check: 'src/tests/entry-kinds.test.ts', today: 2652, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => /\.tsx?$/.test(f) && !/\.test\.|generated/.test(f) && !f.includes('/tests/')) },
  { check: 'src/tests/f26-external-timeouts.test.ts', today: 597, files: () => allServerFilesWithEntry(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/f5-five-screens-loading-state.test.tsx', today: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/icon-button-a11y-guard.test.ts', today: 738, files: () => allSourceFiles(process.cwd(), { includeTests: false, includeGenerated: false, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.startsWith('src/tests/') && !f.includes('/tests/')) },
  { check: 'src/tests/l94-posting-core.test.ts', today: 4, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/services/ledgerPost'], { includeTests: false, includeGenerated: false, includeDeclarations: false })
    .filter(file => file.endsWith('.ts') && ['invoicePosting', 'billPosting', 'creditPosting', 'deletePostings'].some(name => file.endsWith(`/${name}.ts`))) },
  { check: 'src/tests/ledger-collections-guard.test.ts', today: 2405, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('/tests/') && !f.includes('/server/') && !f.startsWith('src/tests/') && !f.startsWith('src/server/')) },
  { check: 'src/tests/money-parse-exact.test.ts', today: 1861, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/lib', 'src/server', 'src/services'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f)) },
  { check: 'src/tests/percent-bar-widths.test.ts', today: 726, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx')) },
  { check: 'src/tests/period-lock-callers-inventory.test.ts', today: 102, files: () => allCommandFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/property-invariants.test.ts', today: 3002, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => (f.endsWith('.ts') || f.endsWith('.tsx')) && !f.startsWith('src/tests/') && !f.includes('/tests/')) },
  { check: 'src/tests/refusal-codes.test.ts', today: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/report-date-display-guard.test.ts', today: 259, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components/reporting', 'src/components/ledger'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.includes('.test.')) },
  { check: 'src/tests/report-strings-split.test.ts', today: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f)) },
  { check: 'src/tests/route-policy-coverage.test.ts', today: 93, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !(f.startsWith('src/server/routes/') && f.slice('src/server/routes/'.length).includes('/'))) },
  { check: 'src/tests/rules-saving.test.ts', today: 2650, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src'], { includeTests: false, includeGenerated: false, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/sandbox-assistant-token-routes.test.ts', today: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/sandbox-effects.test.ts', today: 102, files: () => allCommandFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/security-audit.test.ts', today: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') || f.endsWith('.js')) },
  { check: 'src/tests/security-sec0-keyring-rotation.test.ts', today: 1876, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/server', 'src/services', 'src/kernel', 'src/lib'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/timezone-scan.test.ts', today: 872, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('.test.')) },
  { check: 'src/tests/unsaved-changes-dialog-completeness.test.ts', today: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/workspace-membership-guard.test.ts', today: 593, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')) },
  { check: 'src/tests/open-parts.test.ts', today: 595, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('allocationLedger.ts')) },
  { check: 'src/tests/r5-every-report-speed.test.tsx', today: 162, files: () => allReportScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.includes('.test.') && /(View|Register)\.tsx$/.test(f)) },
  { check: 'src/tests/truncation-key-space.test.ts', today: 873, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('.test.')) },
  { check: 'helpers/serverSource.ts', today: 24, files: () => serverSourceFiles() },
  { check: 'helpers/typesSource.ts', today: 5, files: () => allDataTypeFiles() },
  { check: 'helpers/reportScreens.ts', today: 289, files: () => allReportScreenFiles() },
  { check: 'helper generated files', today: 334, files: () => allGeneratedFiles() },
];

test('each switched check keeps a half-blind-scan floor (80% of today\'s count)', () => {
  const dropped = SWITCHED_CHECK_READ_FLOORS
    .map(entry => ({ check: entry.check, floor: scanFloor(entry.today), today: entry.today, actual: entry.files().length }))
    .filter(entry => entry.actual < entry.floor)
    .map(entry => `${entry.check}: ${entry.actual} < ${entry.floor} (80% of ${entry.today})`);
  assert.deepEqual(dropped, [], `A switched check dropped below the half-blind-scan floor. This floor is a guard against an empty or half-blind scan (80% of today's count), not a ban on deleting or merging files; keep the old and new places in scripts/source-sets.mjs.\n${dropped.join('\n')}`);
});

test('shared file set counts keep a half-blind-scan floor (80% of today\'s count)', () => {
  const counts = sourceSetCounts();
  const dropped = Object.entries(RECORDED_READ_COUNTS)
    .map(([key, today]) => ({ key, today, floor: scanFloor(today), actual: counts[key as keyof typeof RECORDED_READ_COUNTS] ?? 0 }))
    .filter(entry => entry.actual < entry.floor)
    .map(entry => `${entry.key}: ${entry.actual} < ${entry.floor} (80% of ${entry.today})`);
  assert.deepEqual(dropped, [], `A shared file set dropped below the half-blind-scan floor. This floor guards against an empty or half-blind scan (80% of today's count), not a ban on deleting or merging files; a move must still keep the moved files in the set (helper knows the new place).\n${dropped.join('\n')}`);
});

function writeMappedTree(root: string): void {
  const real = process.cwd();
  const files = new Set([
    ...allSourceFiles(real, { includeTests: true, includeGenerated: true, includeDeclarations: true }),
    ...allServerFilesWithEntry(real, { includeTests: true, includeGenerated: true, includeDeclarations: false }),
  ]);
  for (const file of files) {
    if (file === 'server.ts') {
      const source = fs.readFileSync(path.join(real, 'server.ts'), 'utf8');
      const rewritten = source.replace(/(?:src\/server\/(?:routes|http)\/[^"']+)/g, match => mapLegacyFileToFinalHome(match));
      const full = path.join(root, 'server.ts');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, rewritten);
    } else if (file.startsWith('api/')) {
      write(root, file);
    } else {
      write(root, mapLegacyFileToFinalHome(file));
    }
  }
}

test('a move loses nothing: each check reads every one of today\'s real files at its new home', () => {
  const today = SWITCHED_CHECK_READ_FLOORS.map(entry => ({ entry, files: entry.files() }));
  const real = process.cwd();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-source-sets-proof-'));
  try {
    writeMappedTree(root);
    const failures: string[] = [];
    process.chdir(root);
    try {
      for (const { entry, files } of today) {
        const afterMove = new Set(entry.files());
        const mapped = [...new Set(files.map(mapLegacyFileToFinalHome))];
        const missing = mapped.filter(file => !afterMove.has(file));
        if (missing.length) failures.push(`${entry.check}: ${missing.length}/${mapped.length} missing, e.g. ${missing.slice(0, 3).join(', ')}`);
      }
    } finally {
      process.chdir(real);
    }
    assert.deepEqual(failures, [], `A checked move loses files: the check stops reading today's real files at their new homes.\n${failures.join('\n')}`);
  } finally {
    process.chdir(real);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the move map sends every current old-folder file to a final home', () => {
  const files = allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true });
  const bad = files
    .filter(file => classifySourceFile(file).kind === 'legacy')
    .map(file => ({ file, home: mapLegacyFileToFinalHome(file) }))
    .filter(({ home }) => classifySourceFile(home).kind === 'legacy');
  assert.deepEqual(bad, [], `These old-folder files were not mapped to a final home:\n${bad.map(entry => `${entry.file} -> ${entry.home}`).join('\n')}`);
});
