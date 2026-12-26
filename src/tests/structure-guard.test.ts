/**
 * Structure guard (AI #21, Step 2). Design: docs/design/STRUCTURE.md.
 *
 * This guard does not weaken a check that already exists (layers-guard.test.ts stays as it is).
 * It adds three rules so new code fits the end design:
 *
 * 1. Old places are closed. src/accounting, components, config, constants, content, core, domain,
 *    hooks, lib, model, modules, plugins, server, services, stores and the top-level src files may
 *    not receive a new source file. In a pull request the guard compares the changed files against
 *    the base and refuses every added source file under an old root. No count is stored for old
 *    folders, so no two pull requests conflict over a number and a move needs no refresh. New code
 *    goes to src/areas, src/kernel, src/ui, src/generated, src/locales, src/tests or src/extensions.
 * 2. Wrong imports may only go away. Files outside src/server that still import the shared pure
 *    report functions in src/server/reports are today's allowed list (they go away when Reports
 *    moves). Existing impure files under src/kernel are today's allowed list. Any other value
 *    import of src/server from a client layer stays forbidden, and new area/home rules apply to
 *    src/areas, src/ui and src/extensions.
 * 3. How to lower an exception list: after removing an exception, run
 *
 *      npm run structure:scan -- --write-baseline
 *
 *    The command refuses any increase; it only writes smaller lists. Never edit the baseline by
 *    hand to make a failure pass. Old-folder counts are printed by the scan for information only.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  addedLegacySourceFiles as addedLegacySourceFilesJs,
  isLegacySourcePath as isLegacySourcePathJs,
} from '../../scripts/structure-old-folders.mjs';
import {
  ALLOWED_ROOTS,
  LEGACY_ROOTS,
  addedLegacySourceFiles,
  areaViolationsForSource,
  extensionViolationsForSource,
  isLegacySourcePath,
  kernelViolationsForSource,
  legacyFileCounts,
  lowerBaseline,
  newHomeViolationsForSource,
  parseGitNameStatusZ,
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

test('the structure baseline only holds allowed import exceptions (no stored old-folder counts)', () => {
  assert.equal(typeof baseline.description, 'string');
  assert.ok(baseline.description.length > 20, 'structure-baseline.json says what it is');
  assert.deepEqual(Object.keys(baseline).sort(), ['description', 'importExceptions']);
  assert.equal('legacyFileCounts' in baseline, false, 'old-folder counts are not stored; the PR base diff closes old folders');
  assert.equal('legacyTotal' in baseline, false, 'no old-folder total is stored');
  assert.equal(baseline.importExceptions.clientImportsServerReports.count, baseline.importExceptions.clientImportsServerReports.files.length);
  assert.equal(new Set(baseline.importExceptions.clientImportsServerReports.files).size, baseline.importExceptions.clientImportsServerReports.files.length);
  assert.equal(baseline.importExceptions.impureKernelFiles.count, baseline.importExceptions.impureKernelFiles.files.length);
  assert.equal(new Set(baseline.importExceptions.impureKernelFiles.files).size, baseline.importExceptions.impureKernelFiles.files.length);
  assert.deepEqual(Object.keys(current.legacyFileCounts).sort(), [...LEGACY_ROOTS].sort(),
    'the scan reports every old folder, including when a move has emptied it');
  assert.ok(ALLOWED_ROOTS.every(root => !LEGACY_ROOTS.includes(root as (typeof LEGACY_ROOTS)[number])),
    'a final home is never also an old place');
});

test('the scanner reads source files in old folders and final homes (isolated fixture)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'structure-guard-'));
  try {
    fs.mkdirSync(path.join(root, 'src/lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/lib/old.ts'), 'export const old = 1;\n');
    fs.mkdirSync(path.join(root, 'src/kernel'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/kernel/impure.ts'), "import React from 'react';\nexport const x = React;\n");
    fs.mkdirSync(path.join(root, 'src/generated/commands/schemas'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src/generated/commands/schemas/generated.ts'), "import React from 'react';\n");
    assert.equal(legacyFileCounts(root)['src/lib'], 1, 'old-folder scan counts the old source file and skips generated output');
    assert.deepEqual(scanImpureKernelFiles(root).map(entry => entry.file), ['src/kernel/impure.ts'],
      'the scan reads source files in final homes too');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the added-old-file rule reads the base diff correctly (not vacuous)', () => {
  const diff = parseGitNameStatusZ('A\0src/lib/new.ts\0A\0src/components/New.tsx\0M\0src/lib/old.ts\0D\0src/lib/removed.ts\0A\0src/areas/assets/domain/new.ts\0A\0src/tests/new.test.ts\0');
  assert.deepEqual(addedLegacySourceFiles(diff), ['src/components/New.tsx', 'src/lib/new.ts']);
  const move = parseGitNameStatusZ('D\0src/components/Old.tsx\0A\0src/areas/assets/ui/Old.tsx\0');
  assert.deepEqual(addedLegacySourceFiles(move), [], 'moving a file out of an old folder is allowed');
  const renameInside = parseGitNameStatusZ('D\0src/lib/a.ts\0A\0src/lib/b.ts\0');
  assert.deepEqual(addedLegacySourceFiles(renameInside), ['src/lib/b.ts'], 'a rename inside an old folder is refused');
  const split = parseGitNameStatusZ('M\0src/lib/big.ts\0A\0src/lib/bigPart.ts\0');
  assert.deepEqual(addedLegacySourceFiles(split), ['src/lib/bigPart.ts'], 'a split adding a file in an old folder is refused');
  const oldGenerated = ['src/lib/commandSchemas.generated/createCustomer.ts', 'src/lib/commandManifests.generated/banking.ts'];
  for (const generated of oldGenerated) {
    assert.equal(isLegacySourcePathJs(generated), true, `old generated command output is closed: ${generated}`);
    assert.equal(isLegacySourcePath(generated), true);
  }
  assert.deepEqual(addedLegacySourceFilesJs(parseGitNameStatusZ('A\0src/lib/commandSchemas.generated/createCustomer.ts\0A\0src/lib/commandManifests.generated/banking.ts\0')), [...oldGenerated].sort());
  for (const generated of ['src/generated/commands/schemas/createCustomer.ts', 'src/generated/commands/manifests/banking.ts']) {
    assert.equal(isLegacySourcePathJs(generated), false, `final generated command output is allowed: ${generated}`);
    assert.equal(isLegacySourcePath(generated), false);
  }
  // Every old-folder path is allowed once it is empty, so a completed move does not fail the coverage check above.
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

  // Area ui may not import its commands, server or routes, or the old server.
  const ui = 'src/areas/sales/ui/Screen.tsx';
  assert.ok(areaViolationsForSource(ui, "import { save } from '../commands/save';").length > 0);
  assert.ok(areaViolationsForSource(ui, "import { get } from '../../../server/routes/x';").length > 0);
  assert.deepEqual(areaViolationsForSource(ui, [
    "import { Button } from '../../../ui/Button';",
    "import { other } from '../../banking/public';",
    "import { own } from '../public';",
  ].join('\n')), []);

  // Shared parts that have not moved yet may be used, each layer only what fits it.
  const old = (file: string, place: string) => areaViolationsForSource(file, `import { x } from '../../../${place}';`).length;
  const service = 'src/areas/sales/server/save.ts';
  for (const [place, inPure, inUi, inServer] of [
    ['lib/moneyFormat', 0, 0, 0], ['components/ui/RowTable', 1, 0, 1], ['hooks/useBookCurrency', 1, 0, 1], ['stores/useLedgerStore', 1, 0, 1],
    ['server/services/paymentService', 1, 1, 0], ['server/reports/computeReports', 1, 1, 0], ['server', 1, 1, 0], ['firebase', 1, 0, 0], ['services/commandTransportService', 1, 0, 0],
  ] as const) assert.deepEqual([old(pure, place), old(ui, place), old(service, place)], [inPure, inUi, inServer], place);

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
  // Parser-based import checks: default value binding, multiline imports, scoped packages and kernel -> ui.
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', "import React, { type ReactNode } from 'react';\nexport const x = React.createElement('div');").length > 0);
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', "import {\n  createElement,\n} from 'react';\nexport const x = createElement;").length > 0);
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', "import { createClient } from '@supabase/supabase-js';\nexport const x = createClient;").length > 0);
  assert.ok(kernelViolationsForSource('src/kernel/new.ts', "import { Button } from '../ui/Button';\nexport const x = Button;").length > 0);
  assert.deepEqual(kernelViolationsForSource('src/kernel/new.ts', "import type { ReactNode } from 'react';\nexport type X = ReactNode;").length, 0);
  assert.deepEqual(areaViolationsForSource('src/areas/sales/ui/Screen.tsx', "import { useState } from 'react';\nexport const x = useState;").length, 0);
  assert.ok(areaViolationsForSource('src/areas/sales/ui/Screen.tsx', "import express from 'express';\nexport const x = express;").length > 0);
  assert.ok(areaViolationsForSource('src/areas/sales/domain/a.ts', "import { createClient } from '@supabase/supabase-js';\nexport const x = createClient;").length > 0);
  assert.deepEqual(areaViolationsForSource('src/areas/platform/routes/a.ts', "import { Router } from 'express';\nexport const r = Router();").map(v => v.includes('area files live')), []);
  assert.ok(areaViolationsForSource('src/areas/sales/domain/a.ts', "import { x } from '../routes/a';\nexport const y = x;").length > 0);
});

test('lowering the baseline refuses any exception increase and accepts only a smaller list', () => {
  const base: StructureBaseline = {
    description: baseline.description,
    importExceptions: {
      clientImportsServerReports: { ...current.importExceptions.clientImportsServerReports },
      impureKernelFiles: { ...current.importExceptions.impureKernelFiles },
    },
  };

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
    importExceptions: {
      ...current.importExceptions,
      clientImportsServerReports: {
        count: current.importExceptions.clientImportsServerReports.count - 1,
        files: current.importExceptions.clientImportsServerReports.files.slice(1),
      },
    },
  };
  const result = lowerBaseline(base, lowered);
  assert.equal(result.changed, true);
  assert.equal(result.baseline.importExceptions.clientImportsServerReports.count, current.importExceptions.clientImportsServerReports.count - 1);
  assert.equal('legacyFileCounts' in result.baseline, false, 'writing the baseline never stores old-folder counts');
  assert.equal('legacyTotal' in result.baseline, false);
  assert.equal(lowerBaseline(base, base).changed, false);
});

test('an area\'s server may use the server\'s reports; its screens and rules are counted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'area-reports-'));
  try {
    for (const file of ['server/a.ts', 'commands/b.ts', 'routes.ts', 'server.ts', 'ui/C.tsx', 'domain/d.ts', 'serverless/e.ts']) {
      const at = path.join(root, 'src/areas/sales', file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, `import { x } from '${path.posix.relative(path.posix.dirname(`src/areas/sales/${file}`), 'src/server/reports/aging')}';\nexport const y = x;\n`);
    }
    assert.deepEqual(scanClientServerReportImports(root), ['src/areas/sales/domain/d.ts', 'src/areas/sales/serverless/e.ts', 'src/areas/sales/ui/C.tsx']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the scan helpers are the ones the baseline counts', () => {
  assert.deepEqual(legacyFileCounts(), current.legacyFileCounts);
  assert.deepEqual(scanClientServerReportImports(), current.importExceptions.clientImportsServerReports.files);
  assert.deepEqual(scanImpureKernelFiles().map(entry => entry.file), current.importExceptions.impureKernelFiles.files);
  assert.equal(newHomeViolationsForSource('src/areas/sales/domain/a.ts', "import { x } from '../../../server/a';").length > 0, true);
});
