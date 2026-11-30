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
]);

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
  const clientNonUiPrefix = ['src/lib/', 'src/hooks/', 'src/stores/', 'src/services/'].find(p => file.startsWith(p));
  const isComponent = file.startsWith('src/components/');
  const isExtension = file.startsWith('src/extensions/');
  const isIntegration = file.startsWith('src/server/integrations/');
  if (!clientNonUiPrefix && !isComponent && !isExtension && !isIntegration) return violations;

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
    if (isExtension && (layer === 'server-db' || layer === 'server-ledger-door')) {
      violations.push(`${file}:${line} — extensions/ must not import server/db or ledgerDoor directly (${specifier})`);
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
});
