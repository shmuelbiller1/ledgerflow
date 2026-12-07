import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('./stryker.config.json', import.meta.url), 'utf8'));

/**
 * D-63 / D-36: mutation testing on the tax libraries — Israel's VAT return, a US state sales-tax return,
 * the line-tax resolver, the UK VAT table and Israel's VAT areas (Eilat, the export areas, duty-free). Its own runner (scripts/test-tax-mutation.mjs: the hand-worked tax suites only)
 * and its own reports, so the money-code run and its gate are untouched. `break` may only go up.
 */
export default {
  ...base,
  mutate: ['src/lib/tax/ilVatReturn.ts', 'src/lib/tax/usSalesTaxReturn.ts', 'src/lib/tax/resolveLineTax.ts', 'src/lib/tax/ilVat.ts', 'src/lib/tax/ukVat.ts'],
  commandRunner: { command: 'npm run test:mutation:tax-unit' },
  tempDirName: 'work/stryker-tax-tmp',
  jsonReporter: { fileName: 'work/mutation-tax/mutation.json' },
  htmlReporter: { fileName: 'work/mutation-tax/index.html' },
  ignorePatterns: [...base.ignorePatterns.filter(p => p !== '!scripts/test-money-mutation.mjs'), '!scripts/test-tax-mutation.mjs'],
  // 4 Dec 2026: 64.84% before tax-mutation-gold.test.ts, 94.32% after (515 killed, 31 survived). The survivors left are equivalent mutants
  // (a guard the caller already guarantees, an array that is overwritten, `<` vs `<=` on a 1e-6 tolerance).
  // 7 Dec 2026 (D-36 step 2): ilVat.ts 84.77% → 90.73% and ukVat.ts 87.41% → 97.78% with tax-mutation-gold-d36.test.ts;
  // all five files 94.23% (784 killed, 48 survived). Their 17 survivors are equivalent given the tables (aliases
  // that repeat a name, `|| ''` fallbacks on a field every row has, `validTo` checks where no row has one).
  // Measured, not yet in this list (each below 90; killing tests first): rules.ts 80.93, caSalesTax.ts 79.48,
  // euVat.ts 78.53, withholding.ts 78.13, facts.ts 76.92, usUseTax.ts 68.83, ilAllocation.ts 62.81 — see COORDINATION D-36.
  thresholds: { high: 95, low: 90, break: 90 },
};
