/**
 * F-40 — the architecture layers, checked (photocraft's `xtask layers`).
 *
 * The rule the repository actually keeps, and what this test enforces:
 *
 *   components/  →  lib/, hooks/, stores/, services/, components/, and `src/server/reports/` only
 *   lib/         →  lib/, and `src/server/reports/` only
 *   hooks/       →  lib/, hooks/, stores/, services/, and `src/server/reports/` only (never components/ or server/)
 *   stores/      →  lib/, stores/, services/, and `src/server/reports/` only (never components/ or server/)
 *   services/    →  lib/, stores/, services/, and `src/server/reports/` only (never components/ or server/)
 *   extensions/  ↛  `src/server/db/` and `src/server/services/ledgerDoor` (DA-04 boundary)
 *
 * `src/server/reports/` is allowed on purpose: it holds the pure statement functions
 * (`computeProfitAndLoss`, `computeStatement`, …) that the browser screens and the
 * server both call, so a report's screen and its API cannot disagree (see the project
 * guidance). Everything else under `src/server/` — routes, services, db, auth — is a
 * server concern and must never be imported by a screen or a library.
 *
 * A violation prints the file, the line and the rule, so the fix is a two-line change.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { filesIn } from './helpers/repoScan';


/**
 * Is this import statement type-only? A type-only import names a type that the compiler erases, so it
 * carries no server code into the browser bundle and is not a layer violation. Both spellings count:
 * `import type { X } from '…'` and the inline `import { type X } from '…'`.
 */
function isTypeOnlyImport(line: string): boolean {
  const trimmed = line.trim();
  if (/^(import|export)\s+type\b/.test(trimmed)) return true;
  const braces = trimmed.match(/\{([^}]*)\}/);
  if (!braces) return false;
  const bindings = braces[1].split(',').map(b => b.trim()).filter(Boolean);
  return bindings.length > 0 && bindings.every(b => /^type\s+/.test(b));
}

/** Every module specifier a value import/export statement names (type-only ones are erased). */
export function importsOf(source: string): Array<{ specifier: string; line: number }> {
  const found: Array<{ specifier: string; line: number }> = [];
  const lines = source.split('\n');
  lines.forEach((line, index) => {
    if (!/\b(import|export)\b/.test(line)) return;
    if (isTypeOnlyImport(line)) return;
    const match = line.match(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/);
    if (match) found.push({ specifier: match[1], line: index + 1 });
  });
  return found;
}

const DIRECT_ACCOUNTING_SERVICES = new Set([
  'src/server/services/ledgerDoor',
  'src/server/services/ledgerBulkCommit',
  'src/server/services/paymentService',
  'src/server/services/documentPostService',
  'src/server/services/creditService',
  'src/server/services/depositService',
  'src/server/services/cogsStockService',
  'src/server/services/transactionWriteService',
]);

const FORBIDDEN_EXTENSION_PACKAGES = /^(?:pg|express|@supabase\/)/;

const FORBIDDEN_KERNEL_PACKAGES = /^(?:react|react-dom|zustand|express|pg|@supabase\/|node:(?:fs|net|http|https|child_process)|fs|net|http|https|child_process)(?:$|\/)/;

export const PURE_ACCOUNTING_KERNEL_FILES = new Set([
  'src/lib/currencyMinorUnits.ts',
  'src/lib/documentMath.ts',
  'src/lib/documentTotals.ts',
  'src/lib/postingCheck.ts',
  'src/lib/periodLock.ts',
  'src/lib/allocationRules.ts',
  'src/areas/assets/domain/depreciationEngine.ts',
  'src/lib/fxRevaluation.ts',
  'src/lib/closeChecklist.ts',
  'src/lib/closeComparison.ts',
  'src/lib/closeJourney.ts',
  'src/lib/closePackage.ts',
  'src/lib/closeSteps.ts',
  'src/areas/stock/domain/stockValuation.ts',
  'src/lib/stockInvariants.ts',
  'src/areas/stock/reads/agedInventoryByLot.ts',
  'src/areas/stock/reads/expiringLots.ts',
  'src/areas/tax/domain/taxCodes.ts',
  'src/areas/tax/domain/taxExemption.ts',
  'src/areas/tax/domain/taxRecompute.ts',
]);

export function isPureAccountingKernelFile(file: string): boolean {
  return (
    file.startsWith('src/accounting/')
    || file.startsWith('src/domain/')
    || file.startsWith('src/lib/tax/')
    || file.startsWith('src/areas/tax/domain/')
    || PURE_ACCOUNTING_KERNEL_FILES.has(file)
  );
}

function stripCommentsAndStrings(line: string): string {
  return line
    .replace(/\/\/.*$/, '')
    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

export function pureKernelViolationsForSource(file: string, source: string): string[] {
  if (!isPureAccountingKernelFile(file)) return [];
  const violations: string[] = [];

  for (const { specifier, line } of importsOf(source)) {
    if (!specifier.startsWith('.')) {
      if (FORBIDDEN_KERNEL_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — pure accounting kernel must not import framework/I/O package (${specifier})`);
      }
      continue;
    }
    const resolved = path.relative(process.cwd(), path.resolve(path.dirname(file), specifier)).split(path.sep).join('/');
    if (
      resolved.startsWith('src/components/')
      || resolved.startsWith('src/hooks/')
      || resolved.startsWith('src/stores/')
      || resolved.startsWith('src/services/')
      || resolved === 'src/firebase'
      || resolved.startsWith('src/firebase.')
    ) {
      violations.push(`${file}:${line} — pure accounting kernel must not import stateful UI/store/service module (${specifier})`);
    }
    const layer = layerOf(file, specifier);
    if (isServerLayer(layer)) {
      violations.push(`${file}:${line} — pure accounting kernel must not import server I/O module (${specifier})`);
    }
  }

  let inBlockComment = false;
  source.split('\n').forEach((rawLine, idx) => {
    let chunk = rawLine;
    if (inBlockComment) {
      const closeIdx = chunk.indexOf('*/');
      if (closeIdx === -1) return;
      chunk = chunk.slice(closeIdx + 2);
      inBlockComment = false;
    }
    while (chunk.includes('/*')) {
      const start = chunk.indexOf('/*');
      const end = chunk.indexOf('*/', start + 2);
      if (end === -1) {
        chunk = chunk.slice(0, start);
        inBlockComment = true;
        break;
      }
      chunk = `${chunk.slice(0, start)} ${chunk.slice(end + 2)}`;
    }
    const code = stripCommentsAndStrings(chunk);
    const lineNo = idx + 1;
    if (/\bfetch\s*\(/.test(code)) {
      violations.push(`${file}:${lineNo} — pure accounting kernel must not perform network fetch()`);
    }
    if (/\bDate\.now\s*\(/.test(code) || /\bnew\s+Date\s*\(\s*\)/.test(code)) {
      violations.push(`${file}:${lineNo} — pure accounting kernel must receive explicit dates instead of reading wall-clock Date`);
    }
  });

  return violations;
}

/** Where a specifier points, in repository terms. */
export function layerOf(
  file: string,
  specifier: string,
): 'components' | 'server-reports' | 'server-db' | 'server-ledger-door' | 'server' | 'lib' | 'outside' {
  if (!specifier.startsWith('.')) return 'outside';
  const resolved = path.relative(process.cwd(), path.resolve(path.dirname(file), specifier)).split(path.sep).join('/');
  if (resolved.startsWith('src/components/')) return 'components';
  if (resolved === 'src/server/reports' || resolved.startsWith('src/server/reports/')) return 'server-reports';
  if (resolved === 'src/server/db' || resolved.startsWith('src/server/db/')) return 'server-db';
  if (resolved === 'src/server/services/ledgerDoor' || resolved.startsWith('src/server/services/ledgerDoor.')) {
    return 'server-ledger-door';
  }
  if (resolved === 'src/server' || resolved.startsWith('src/server/')) return 'server';
  if (resolved === 'src/lib' || resolved.startsWith('src/lib/')) return 'lib';
  return 'outside';
}

function isServerLayer(layer: ReturnType<typeof layerOf>): boolean {
  return layer === 'server' || layer === 'server-db' || layer === 'server-ledger-door';
}

export function layersViolationsForSource(file: string, source: string): string[] {
  const violations: string[] = [];
  const clientNonUiPrefix = ['src/domain/', 'src/lib/', 'src/hooks/', 'src/stores/', 'src/services/'].find(p => file.startsWith(p));
  const isComponent = file.startsWith('src/components/');
  const isExtension = file.startsWith('src/extensions/');
  const isIntegration = file.startsWith('src/server/integrations/');
  if (!clientNonUiPrefix && !isComponent && !isExtension && !isIntegration && !isPureAccountingKernelFile(file)) {
    return violations;
  }

  for (const { specifier, line } of importsOf(source)) {
    const layer = layerOf(file, specifier);
    if (clientNonUiPrefix) {
      const label = clientNonUiPrefix.slice('src/'.length);
      if (layer === 'components') {
        violations.push(`${file}:${line} — ${label} must not import components/ (${specifier})`);
      }
      if (isServerLayer(layer)) {
        violations.push(`${file}:${line} — ${label} must not import server/ outside src/server/reports (${specifier})`);
      }
    }
    if (isComponent && isServerLayer(layer)) {
      violations.push(`${file}:${line} — components/ must not import server/ outside src/server/reports (${specifier})`);
    }
    if (isExtension) {
      if (!specifier.startsWith('.') && FORBIDDEN_EXTENSION_PACKAGES.test(specifier)) {
        violations.push(`${file}:${line} — extensions/ must not import raw database/HTTP package (${specifier})`);
      }
      if (layer === 'server-db' || layer === 'server-ledger-door') {
        violations.push(`${file}:${line} — extensions/ must not import server/db or ledgerDoor directly (${specifier})`);
      } else if (specifier.startsWith('.')) {
        const resolvedNoExt = path
          .relative(process.cwd(), path.resolve(path.dirname(file), specifier))
          .split(path.sep)
          .join('/')
          .replace(/\.[jt]sx?$/, '');
        if (DIRECT_ACCOUNTING_SERVICES.has(resolvedNoExt)) {
          violations.push(`${file}:${line} — extensions/ must not import direct accounting write service (${specifier})`);
        }
      }
    }
    if (isIntegration && specifier.startsWith('.')) {
      const resolvedNoExt = path
        .relative(process.cwd(), path.resolve(path.dirname(file), specifier))
        .split(path.sep)
        .join('/')
        .replace(/\.[jt]sx?$/, '');
      if (DIRECT_ACCOUNTING_SERVICES.has(resolvedNoExt)) {
        violations.push(`${file}:${line} — server/integrations/ must route accounting writes through registered commands, not ${specifier}`);
      }
    }
  }
  violations.push(...pureKernelViolationsForSource(file, source));
  return violations;
}

export function layersViolations(files: string[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    violations.push(...layersViolationsForSource(file, fs.readFileSync(file, 'utf8')));
  }
  return violations;
}

const optionalFilesIn = (dir: string) => (fs.existsSync(dir) ? filesIn(dir) : []);

const scoped = [
  ...optionalFilesIn('src/accounting'),
  ...optionalFilesIn('src/domain'),
  ...filesIn('src/lib'),
  ...filesIn('src/hooks'),
  ...filesIn('src/stores'),
  ...filesIn('src/services'),
  ...filesIn('src/components'),
  ...optionalFilesIn('src/extensions'),
  ...optionalFilesIn('src/server/integrations'),
];

describe('F-40 architecture layers', () => {
  test('client layers (lib, hooks, stores, services, components) and extensions respect layer boundaries', () => {
    const violations = layersViolations(scoped);
    assert.deepEqual(violations, [], `Layer violations:\n${violations.join('\n')}`);
  });

  test('the guard sees the whole tree, and the rule is not vacuous', () => {
    assert.ok(scoped.length > 500, `only ${scoped.length} files scanned`);
    // A screen using the shared report functions is allowed, and must stay allowed:
    const allowed = importsOf(fs.readFileSync('src/components/reporting/StatementView.tsx', 'utf8'));
    assert.ok(allowed.some(i => i.specifier.includes('/server/reports/')), 'the reports exception is exercised');
    assert.deepEqual(layersViolations(['src/components/reporting/StatementView.tsx']), []);
  });

  test('type-only imports are erased and do not count, value imports beside them still do', () => {
    const typeOnly = "import type { ClosingLine } from '../../server/services/periodClosingService';";
    const inlineTypeOnly = "import { type ClosingLine } from '../../server/services/periodClosingService';";
    const valueImport = "import { closeThePeriod } from '../../server/services/periodClosingService';";
    assert.deepEqual(importsOf(typeOnly), [], 'a type-only import carries no server code');
    assert.deepEqual(importsOf(inlineTypeOnly), [], 'the inline `type` modifier is erased too');
    assert.equal(importsOf(valueImport).length, 1, 'a value import is still a violation subject');
    assert.deepEqual(
      importsOf(`${typeOnly}\n${valueImport}`).map(i => i.line),
      [2],
      'the value import on the next line is still seen',
    );
  });

  test('a wrong import is classified with its file and the rule it breaks', () => {
    const file = 'src/lib/pretend.ts';
    assert.equal(layerOf(file, '../components/Thing'), 'components');
    assert.equal(layerOf(file, '../server/db/firestore'), 'server-db');
    assert.equal(layerOf(file, '../server/services/paymentService'), 'server');
    assert.equal(layerOf(file, '../server/services/ledgerDoor'), 'server-ledger-door');
    assert.equal(layerOf(file, '../server/reports/partyReports'), 'server-reports', 'the pure report functions are shared on purpose');
    assert.equal(layerOf(file, './money'), 'lib');
    assert.equal(layerOf(file, 'react'), 'outside');

    const parsed = importsOf("import { x } from '../server/db/firestore';\nimport { y } from '../components/Thing';\nexport const z = () => import('./local');\n");
    assert.deepEqual(parsed.map(p => p.specifier), ['../server/db/firestore', '../components/Thing', './local']);
    assert.deepEqual(parsed.map(p => p.line), [1, 2, 3]);
    assert.equal(layersViolationsForSource(file, "import { x } from '../server/db/firestore';\nimport { y } from '../components/Thing';\n").length, 2);
  });

  test('pure accounting kernel (ENG-1b) rejects React, Zustand, pg, fetch, and wall-clock Date while allowing explicit dates', () => {
    const kernelFile = 'src/domain/accounting/sampleKernel.ts';
    const impureSource = [
      "import { useState } from 'react';",
      "import { create } from 'zustand';",
      "import { Pool } from 'pg';",
      "import { useLedgerStore } from '../../stores/useLedgerStore';",
      'export async function bad() {',
      "  await fetch('/api/v1/rates');",
      '  const a = new Date();',
      '  const b = Date.now();',
      '  return [useState, create, Pool, useLedgerStore, a, b];',
      '}',
    ].join('\n');
    const violations = layersViolationsForSource(kernelFile, impureSource);
    assert.equal(violations.length, 7, violations.join('\n'));

    const pureSource = [
      '/* new Date() and fetch("/ignored") in comments do not count */',
      "export function parseExplicitIso(iso: string): number { return new Date(iso).getTime(); }",
    ].join('\n');
    assert.deepEqual(layersViolationsForSource(kernelFile, pureSource), []);
  });

  test('extensions (EXT-1) reject raw pg/express packages, server/db, ledgerDoor, and direct accounting services', () => {
    const extFile = 'src/extensions/sample-pack/commands.ts';
    const badExt = [
      "import { Pool } from 'pg';",
      "import { getDb } from '../../server/db/firestore';",
      "import { checkLedgerEntry } from '../../server/services/ledgerDoor';",
      "import { postPayment } from '../../server/services/paymentService';",
    ].join('\n');
    const violations = layersViolationsForSource(extFile, badExt);
    assert.equal(violations.length, 4, violations.join('\n'));
  });
});
