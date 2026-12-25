/**
 * Structure guard (AI #21, Step 2). Design: docs/design/STRUCTURE.md.
 *
 * This guard does not weaken a check that already exists (layers-guard.test.ts stays as it is).
 * It adds three rules so new code fits the end design:
 *
 * 1. Old places are closed. src/accounting, components, config, constants, content, core, domain,
 *    hooks, lib, model, modules, plugins, server, services, stores and the top-level src files may
 *    only lose files (`structure-baseline.json`). New code goes to src/areas, src/kernel, src/ui,
 *    src/generated, src/locales, src/tests or src/extensions.
 * 2. Wrong imports may only go away. Files outside src/server that still import the shared pure
 *    report functions in src/server/reports are today's allowed list (they go away when Reports
 *    moves). Existing impure files under src/kernel are today's allowed list. Any other value
 *    import of src/server from a client layer stays forbidden, and new area/home rules apply to
 *    src/areas, src/ui and src/extensions.
 * 3. How to lower the numbers: after moving files or removing an exception, run
 *
 *      npm run structure:scan -- --write-baseline
 *
 *    The command refuses any increase; it only writes smaller counts and lists. Never edit the
 *    baseline by hand to make a failure pass.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ALLOWED_ROOTS,
  LEGACY_ROOTS,
  areaViolationsForSource,
  extensionViolationsForSource,
  kernelViolationsForSource,
  legacyFileCounts,
  lowerBaseline,
  newHomeViolationsForSource,
  scanClientServerReportImports,
  scanImpureKernelFiles,
  scanNewHomeViolations,
  scanOtherClientServerImports,
  scanStructure,
  uiViolationsForSource,
  type StructureBaseline,
  type StructureScan,
} from '../../scripts/structure-baseline';

const baselinePath = path.join(process.cwd(), 'structure-baseline.json');
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as StructureBaseline;
const current = scanStructure();

function staleMessage(label: string, file: string): string {
  return `${label} has a new place (${file}). Move it to the right home or remove the wrong import; `
    + 'do not raise structure-baseline.json. Lower it with `npm run structure:scan -- --write-baseline`.';
}

test('the structure baseline is complete, counted and not empty', () => {
  assert.equal(typeof baseline.description, 'string');
  assert.ok(baseline.description.length > 20, 'structure-baseline.json says what it is');
  assert.deepEqual(Object.keys(baseline.legacyFileCounts).sort(), [...LEGACY_ROOTS].sort(),
    'every old place has a baseline count (and no old place is silent)');
  assert.equal(baseline.legacyTotal, Object.values(baseline.legacyFileCounts).reduce((sum, count) => sum + count, 0));
  assert.equal(baseline.legacyTotal, current.legacyTotal, 'the baseline starts at today\'s total; lowering happens only through --write-baseline');
  assert.equal(baseline.importExceptions.clientImportsServerReports.count, baseline.importExceptions.clientImportsServerReports.files.length);
  assert.equal(new Set(baseline.importExceptions.clientImportsServerReports.files).size, baseline.importExceptions.clientImportsServerReports.files.length);
  assert.equal(baseline.importExceptions.impureKernelFiles.count, baseline.importExceptions.impureKernelFiles.files.length);
  assert.equal(new Set(baseline.importExceptions.impureKernelFiles.files).size, baseline.importExceptions.impureKernelFiles.files.length);
  assert.ok(baseline.legacyTotal > 1000, 'the scan saw the whole source tree');
  assert.ok(ALLOWED_ROOTS.every(root => !LEGACY_ROOTS.includes(root as (typeof LEGACY_ROOTS)[number])),
    'a final home is never also an old place');
});

test('old places are closed: every old-folder count may only go down', () => {
  const problems: string[] = [];
  for (const place of LEGACY_ROOTS) {
    const now = current.legacyFileCounts[place] ?? 0;
    const allowed = baseline.legacyFileCounts[place] ?? 0;
    if (now > allowed) problems.push(`${place}: ${now} files > ${allowed} allowed`);
  }
  if (current.legacyTotal > baseline.legacyTotal) {
    problems.push(`total: ${current.legacyTotal} > ${baseline.legacyTotal}`);
  }
  assert.deepEqual(problems, [], `${problems.join('; ')}. New code goes to src/areas, src/kernel or src/ui. `
    + 'After a move lowers the count, run `npm run structure:scan -- --write-baseline`.');
});

test('wrong imports are a counted list: no new file may import src/server/reports', () => {
  const problems: string[] = [];
  if (current.importExceptions.clientImportsServerReports.count > baseline.importExceptions.clientImportsServerReports.count) {
    problems.push(`${current.importExceptions.clientImportsServerReports.count} files > ${baseline.importExceptions.clientImportsServerReports.count} allowed`);
  }
  const allowed = new Set(baseline.importExceptions.clientImportsServerReports.files);
  for (const file of current.importExceptions.clientImportsServerReports.files) {
    if (!allowed.has(file)) problems.push(`new exception: ${file}`);
  }
  assert.deepEqual(problems, [], `${problems.join('; ')}. ${staleMessage('files importing src/server/reports', problems[0] ?? '')}`);
});

test('impure src/kernel files are a counted list and may only shrink', () => {
  const problems: string[] = [];
  const currentFiles = scanImpureKernelFiles().map(entry => entry.file);
  if (currentFiles.length > baseline.importExceptions.impureKernelFiles.count) {
    problems.push(`${currentFiles.length} files > ${baseline.importExceptions.impureKernelFiles.count} allowed`);
  }
  const allowed = new Set(baseline.importExceptions.impureKernelFiles.files);
  for (const file of currentFiles) {
    if (!allowed.has(file)) problems.push(`new impure kernel file: ${file}`);
  }
  assert.deepEqual(problems, [], `${problems.join('; ')}. New src/kernel files must be pure (no React/DB/server/fetch/wall clock).`);
});

test('no client layer outside src/kernel imports another src/server path', () => {
  const bad = scanOtherClientServerImports();
  assert.deepEqual(bad, [], `These value imports reach the server directly: ${JSON.stringify(bad)}. `
    + 'Use a command, a read contract or the allowed shared report function; the existing layers-guard also forbids this.');
});

test('new homes (src/areas, src/ui, src/extensions) respect the import rules today', () => {
  assert.deepEqual(scanNewHomeViolations(), [], 'a new-home file breaks the import rules in docs/design/STRUCTURE.md §2');
});

test('the new-home guard catches wrong imports in every way (not vacuous)', () => {
  // A pure area file: old server, React, fetch and its own ui are all wrong; kernel and another area's public.ts are right.
  const pure = 'src/areas/sales/domain/rule.ts';
  assert.notDeepEqual(areaViolationsForSource(pure, [
    "import { db } from '../../../server/db/firestore';",
    "import React from 'react';",
    "import { Thing } from '../ui/Thing';",
    'export const run = () => fetch("/x");',
  ].join('\n')), []);
  assert.deepEqual(areaViolationsForSource(pure, [
    "import { money } from '../../../kernel/money';",
    "import { other } from '../../banking/public';",
  ].join('\n')), []);

  // Another area is reached only through public.ts (browser-safe) or server.ts (server side).
  assert.ok(areaViolationsForSource(pure, "import { x } from '../../banking/server/secret';").length > 0);
  assert.deepEqual(areaViolationsForSource('src/areas/sales/commands/save.ts', "import { x } from '../../banking/server';").length, 0);
  assert.ok(areaViolationsForSource('src/areas/sales/commands/save.ts', "import { x } from '../../banking/domain/hidden';").length > 0);

  // Area ui may not import its commands, server or routes or old places.
  const ui = 'src/areas/sales/ui/Screen.tsx';
  assert.ok(areaViolationsForSource(ui, "import { save } from '../commands/save';").length > 0);
  assert.ok(areaViolationsForSource(ui, "import { get } from '../../../server/routes/x';").length > 0);
  assert.deepEqual(areaViolationsForSource(ui, [
    "import { Button } from '../../../ui/Button';",
    "import { other } from '../../banking/public';",
    "import { own } from '../public';",
  ].join('\n')), []);

  // Area commands may not import routes or ui.
  const command = 'src/areas/sales/commands/save.ts';
  assert.ok(areaViolationsForSource(command, "import { r } from '../routes';").length > 0);
  assert.ok(areaViolationsForSource(command, "import { Screen } from '../ui/Screen';").length > 0);
  assert.deepEqual(areaViolationsForSource(command, "import { rule } from '../domain/rule';").length, 0);

  // Shared ui cannot import an old place or deep-import an area.
  assert.ok(uiViolationsForSource('src/ui/Button.tsx', "import { x } from '../lib/old';").length > 0);
  assert.ok(uiViolationsForSource('src/ui/Button.tsx', "import { x } from '../areas/sales/server/secret';").length > 0);
  assert.deepEqual(uiViolationsForSource('src/ui/Button.tsx', "import { money } from '../kernel/money';").length, 0);

  // Extensions use the contract/public boundary, never an area's private server or command files.
  assert.ok(extensionViolationsForSource('src/extensions/demo/index.ts', "import { x } from '../../areas/sales/server/secret';").length > 0);
  assert.deepEqual(extensionViolationsForSource('src/extensions/demo/index.ts', "import { x } from '../../areas/sales/public';").length, 0);

  // Kernel purity.
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', "import React from 'react';").length > 0);
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', 'export const now = () => Date.now();').length > 0);
  assert.deepEqual(kernelViolationsForSource('src/kernel/new.ts', "import Decimal from 'decimal.js';\nexport const x = (a: Decimal) => a;").length, 0);
});

test('lowering the baseline refuses any increase and accepts only a smaller list', () => {
  const base: StructureBaseline = {
    description: baseline.description,
    legacyFileCounts: { ...current.legacyFileCounts },
    legacyTotal: current.legacyTotal,
    importExceptions: {
      clientImportsServerReports: { ...current.importExceptions.clientImportsServerReports },
      impureKernelFiles: { ...current.importExceptions.impureKernelFiles },
    },
  };

  const raisedFiles: StructureScan = { ...current, legacyFileCounts: { ...current.legacyFileCounts, 'src/lib': (current.legacyFileCounts['src/lib'] ?? 0) + 1 }, legacyTotal: current.legacyTotal + 1 };
  assert.throws(() => lowerBaseline(base, raisedFiles), /may only go down/);

  const newException: StructureScan = {
    ...current,
    importExceptions: {
      ...current.importExceptions,
      clientImportsServerReports: {
        count: current.importExceptions.clientImportsServerReports.count + 1,
        files: [...current.importExceptions.clientImportsServerReports.files, 'src/lib/newFile.ts'].sort(),
      },
    },
  };
  assert.throws(() => lowerBaseline(base, newException), /may only go down/);

  const lowered: StructureScan = {
    ...current,
    legacyFileCounts: { ...current.legacyFileCounts, 'src/lib': Math.max(0, (current.legacyFileCounts['src/lib'] ?? 0) - 1) },
    legacyTotal: current.legacyTotal - 1,
  };
  const result = lowerBaseline(base, lowered);
  assert.equal(result.changed, true);
  assert.equal(result.baseline.legacyTotal, current.legacyTotal - 1);
  assert.equal(lowerBaseline(base, base).changed, false);
});

test('the scan helpers are the ones the baseline counts', () => {
  assert.deepEqual(legacyFileCounts(), current.legacyFileCounts);
  assert.deepEqual(scanClientServerReportImports(), current.importExceptions.clientImportsServerReports.files);
  assert.deepEqual(scanImpureKernelFiles().map(entry => entry.file), current.importExceptions.impureKernelFiles.files);
  assert.equal(newHomeViolationsForSource('src/areas/sales/domain/a.ts', "import { x } from '../../../lib/a';").length > 0, true);
});
