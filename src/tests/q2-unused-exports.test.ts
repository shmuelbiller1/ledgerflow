/**
 * Q-2: no dead exports in `src/components` and `src/lib`.
 *
 * `scripts/unused-exports.ts` (`npm run deadcode:list`) finds exports no file imports. A `dead` one is
 * not used inside its own file either, so it is code nothing runs. Q-2 removed 26 of them; this keeps
 * new ones out. The few left on purpose are listed below with the reason. Exports used only inside
 * their own file (`local`) and exported types are listed by the script but not refused here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { collectExports, collectUses, findUnusedExports } from '../../scripts/unused-exports';

/** Left on purpose; each needs its owner's decision, not a cleanup. */
const KEPT: Record<string, string> = {
  // other lanes (tax tables, loans, document tax): removing them is their owners' call
  'src/lib/algorithms/sales-tax-liability.ts:normalizeTaxRate': 'tax lane (AI #4)',
  'src/lib/loanSchedule.ts:paidInstallmentNumbers': 'money lane (AI #1)',
  'src/lib/loans.ts:loanSentence': 'money lane (AI #1)',
  'src/lib/tax/caSalesTax.ts:CA_TAX_INDEX': 'tax tables (AI #4)',
  'src/lib/tax/euVat.ts:EU_VAT_INDEX': 'tax tables (AI #4)',
  'src/lib/tax/ilForeignResidentServices.ts:FOREIGN_RESIDENT_SERVICES_CSV_HEADERS': 'tax lane (AI #4)',
  'src/lib/tax/us1099Preview.ts:US1099_THRESHOLDS': 'read by name by scripts/tax-table-catalog.ts',
  'src/lib/tax/usMileageRates.ts:mileageRateForYear': 'tax tables (AI #4)',
  'src/lib/tax/usMileageRates.ts:formatMileageRateUsd': 'tax tables (AI #4)',
  'src/lib/tax/usNexus.ts:nexusWatchAll': 'tax lane (AI #4)',
  'src/lib/tax/usProductTaxability.ts:US_PRODUCT_TAXABILITY_CATEGORIES': 'tax tables (AI #4)',
  // the browser db shim mirrors the Firestore API on purpose (localStore.ts)
  'src/lib/db/firestore.ts:runTransaction': 'part of the Firestore-shaped API',
  // where a data table comes from, kept beside the table
  'src/lib/goldenYearFixtures.ts:GOLDEN_YEAR_SOURCES': 'provenance of the fixture figures',
  'src/lib/isoCurrencyReference.ts:ISO_CURRENCY_REFERENCE_SOURCE': 'provenance of the ISO 4217 table',
};

const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

test('the finder: what counts as an export and as a use', () => {
  const exports = collectExports(parse('a.ts', [
    'export const a = 1, b = 2;',
    'export function f() {}',
    'export interface Shape { x: number }',
    'const hidden = 3; export { hidden as shown };',
    'export default function Page() {}',
    "export { other } from './other';",
  ].join('\n')));
  assert.deepEqual(exports.map((entry) => [entry.name, entry.type]), [
    ['a', false], ['b', false], ['f', false], ['Shape', true], ['shown', false], ['default', false],
  ]);
});

test('the finder reads every way a module is used', () => {
  // collectUses resolves real files, so point it at real ones
  const uses = collectUses(['src/tests/q2-unused-exports.test.ts']);
  assert.deepEqual([...(uses.get('scripts/unused-exports.ts') ?? [])].sort(), ['collectExports', 'collectUses', 'findUnusedExports']);
});

test('no dead export in src/components or src/lib except the ones kept on purpose', () => {
  const unused = findUnusedExports();
  const dead = unused.filter((entry) => entry.kind === 'dead').map((entry) => `${entry.file}:${entry.name}`);
  const unexpected = dead.filter((key) => !(key in KEPT));
  assert.deepEqual(unexpected, [], `exports nothing uses — delete them, or use them:\n${unexpected.join('\n')}`);
  // a kept entry that is now used (or gone) comes off the list
  const stale = Object.keys(KEPT).filter((key) => !dead.includes(key));
  assert.deepEqual(stale, [], `no longer dead, remove from KEPT:\n${stale.join('\n')}`);
});
