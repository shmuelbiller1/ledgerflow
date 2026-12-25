/**
 * Guard for the shared file sets (AI #21 design, STRUCTURE.md §2, review of #1702 point 1).
 *
 * Checks that scan "all server files", "all screens" or "all shared code" must use
 * scripts/source-sets.mjs, which knows both today's folders and the final src/areas layout.
 * A move from an old folder to its new home must keep the count the check reads the same.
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
  serverSourceFiles,
  sourceFilesForLegacyRoots,
  sourceSetCounts,
  unclassifiedSourceFiles,
} from '../../scripts/source-sets.mjs';

/** Counts recorded on main 92162c6a8 (25 Dec 2026), before the moves. They may not drop. */
const RECORDED_READ_COUNTS = {
  allSource: 5114,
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

/** Read counts recorded after AI #1 point 1 audit (25 Dec 2026): every switched check keeps its floor. */
const SWITCHED_CHECK_READ_FLOORS: Array<{ check: string; floor: number; files: () => string[] }> = [
  { check: 'scripts/quality-metrics.ts screens', floor: 764, files: () => allScreenFiles() },
  { check: 'scripts/api-ui-parity.mjs', floor: 5115, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }) },
  { check: 'scripts/i18n-server-sentences.ts', floor: 548, files: () => allServerFiles() },
  { check: 'src/tests/security-sec5-keys-stepup-outbound.test.ts', floor: 593, files: () => allServerFiles() },
  { check: 'src/tests/aud05-job-registry.test.ts', floor: 593, files: () => allServerFiles() },
  { check: 'scripts/bug-patterns.ts', floor: 1513, files: () => [
    ...sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks', 'src/stores', 'src/services', 'src/core'], { includeTests: true, includeGenerated: false, includeDeclarations: true })
      .filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
    ...allServerFiles(process.cwd(), { includeTests: true, includeGenerated: false, includeDeclarations: true })
      .filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f)),
  ] },
  { check: 'scripts/ci-doc-tests.mjs', floor: 2050, files: () => allUnitTestFiles(process.cwd(), ['src/tests', 'src/lib', 'src/server/utils']).filter(f => /\.test\.tsx?$/.test(f)) },
  { check: 'scripts/commands-baseline.ts', floor: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }) },
  { check: 'scripts/frontend-control-inventory.mjs sharedUi', floor: 39, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components/ui'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.[jt]sx?$/.test(f) && !/\.d\.[jt]s$/.test(f)) },
  { check: 'scripts/i18n-plain-scan.ts', floor: 891, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/core', 'src/hooks', 'src/extensions', 'src/App.tsx', 'src/main.tsx'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f) && !f.includes('src/components/dev/')) },
  { check: 'scripts/idempotency-route-inventory.ts', floor: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'scripts/ready.mjs tests', floor: 2050, files: () => allUnitTestFiles() },
  { check: 'scripts/ready.test.mjs tests', floor: 2050, files: () => allUnitTestFiles() },
  { check: 'scripts/sandbox-sql-baseline.ts', floor: 578, files: () => allServerFilesWithEntry(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => !/^src\/(?:server\/db|areas\/platform\/server\/db)\//.test(f)) },
  { check: 'scripts/validate-tax-tables.ts', floor: 67, files: () => allTaxFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => f.startsWith('src/lib/tax/') && f.endsWith('.ts') && !f.endsWith('.d.ts')) },
  { check: 'src/tests/agent10-document-url.test.ts', floor: 726, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx')) },
  { check: 'src/tests/audit-idempotency-body-limits.test.ts', floor: 93, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !(f.startsWith('src/server/routes/') && f.slice('src/server/routes/'.length).includes('/'))) },
  { check: 'src/tests/c88-pdf-frame.test.ts', floor: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/design-system-contract.test.ts', floor: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/dialog-keyboard-a259.test.tsx', floor: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/document-math-tax.test.ts', floor: 5115, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => f.endsWith('.ts') || f.endsWith('.tsx')) },
  { check: 'src/tests/entry-kinds.test.ts', floor: 2652, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => /\.tsx?$/.test(f) && !/\.test\.|generated/.test(f) && !f.includes('/tests/')) },
  { check: 'src/tests/f26-external-timeouts.test.ts', floor: 597, files: () => allServerFilesWithEntry(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/f5-five-screens-loading-state.test.tsx', floor: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/icon-button-a11y-guard.test.ts', floor: 738, files: () => allSourceFiles(process.cwd(), { includeTests: false, includeGenerated: false, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.startsWith('src/tests/') && !f.includes('/tests/')) },
  { check: 'src/tests/l94-posting-core.test.ts', floor: 4, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/services/ledgerPost'], { includeTests: false, includeGenerated: false, includeDeclarations: false })
    .filter(file => file.endsWith('.ts') && ['invoicePosting', 'billPosting', 'creditPosting', 'deletePostings'].some(name => file.endsWith(`/${name}.ts`))) },
  { check: 'src/tests/ledger-collections-guard.test.ts', floor: 2405, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('/tests/') && !f.includes('/server/') && !f.startsWith('src/tests/') && !f.startsWith('src/server/')) },
  { check: 'src/tests/money-parse-exact.test.ts', floor: 1861, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/lib', 'src/server', 'src/services'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f)) },
  { check: 'src/tests/percent-bar-widths.test.ts', floor: 726, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx')) },
  { check: 'src/tests/period-lock-callers-inventory.test.ts', floor: 102, files: () => allCommandFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/property-invariants.test.ts', floor: 3002, files: () => allSourceFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: true }).filter(f => (f.endsWith('.ts') || f.endsWith('.tsx')) && !f.startsWith('src/tests/') && !f.includes('/tests/')) },
  { check: 'src/tests/refusal-codes.test.ts', floor: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/report-date-display-guard.test.ts', floor: 259, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components/reporting', 'src/components/ledger'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.includes('.test.')) },
  { check: 'src/tests/report-strings-split.test.ts', floor: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.tsx?$/.test(f)) },
  { check: 'src/tests/route-policy-coverage.test.ts', floor: 93, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !(f.startsWith('src/server/routes/') && f.slice('src/server/routes/'.length).includes('/'))) },
  { check: 'src/tests/rules-saving.test.ts', floor: 2650, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src'], { includeTests: false, includeGenerated: false, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/sandbox-assistant-token-routes.test.ts', floor: 99, files: () => allRouteFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/sandbox-effects.test.ts', floor: 102, files: () => allCommandFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/security-audit.test.ts', floor: 596, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') || f.endsWith('.js')) },
  { check: 'src/tests/security-sec0-keyring-rotation.test.ts', floor: 1876, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/server', 'src/services', 'src/kernel', 'src/lib'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts')) },
  { check: 'src/tests/timezone-scan.test.ts', floor: 872, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('.test.')) },
  { check: 'src/tests/unsaved-changes-dialog-completeness.test.ts', floor: 764, files: () => allScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f)) },
  { check: 'src/tests/workspace-membership-guard.test.ts', floor: 593, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')) },
  { check: 'src/tests/open-parts.test.ts', floor: 595, files: () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('allocationLedger.ts')) },
  { check: 'src/tests/r5-every-report-speed.test.tsx', floor: 162, files: () => allReportScreenFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.tsx') && !f.includes('.test.') && /(View|Register)\.tsx$/.test(f)) },
  { check: 'src/tests/truncation-key-space.test.ts', floor: 873, files: () => sourceFilesForLegacyRoots(process.cwd(), ['src/components', 'src/hooks'], { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => /\.(ts|tsx)$/.test(f) && !f.includes('.test.')) },
  { check: 'helpers/serverSource.ts', floor: 24, files: () => serverSourceFiles() },
  { check: 'helpers/typesSource.ts', floor: 5, files: () => allDataTypeFiles() },
  { check: 'helpers/reportScreens.ts', floor: 289, files: () => allReportScreenFiles() },
  { check: 'helper generated files', floor: 334, files: () => allGeneratedFiles() },
];

test('each switched check keeps its recorded read count', () => {
  const dropped = SWITCHED_CHECK_READ_FLOORS
    .map(entry => ({ check: entry.check, floor: entry.floor, actual: entry.files().length }))
    .filter(entry => entry.actual < entry.floor)
    .map(entry => `${entry.check}: ${entry.actual} < ${entry.floor}`);
  assert.deepEqual(dropped, [], `A switched check lost files it reads. Keep the old and new places in scripts/source-sets.mjs; never lower a floor.\n${dropped.join('\n')}`);
});

test('recorded read counts may not drop', () => {
  const counts = sourceSetCounts();
  const dropped = Object.entries(RECORDED_READ_COUNTS)
    .filter(([key, floor]) => (counts[key as keyof typeof RECORDED_READ_COUNTS] ?? 0) < floor)
    .map(([key, floor]) => `${key}: ${counts[key as keyof typeof RECORDED_READ_COUNTS]} < ${floor}`);
  assert.deepEqual(dropped, [], `A shared file set lost files. A move must keep the same files in the set (helper knows the new place); never lower a floor to hide a missing folder.\n${dropped.join('\n')}`);
});
