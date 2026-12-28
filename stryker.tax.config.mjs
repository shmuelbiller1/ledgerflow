import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('./stryker.config.json', import.meta.url), 'utf8'));

/**
 * D-63 / D-36: mutation testing on the tax libraries — Israel's VAT return, a US state sales-tax return,
 * the line-tax resolver, the UK VAT table and Israel's VAT areas (Eilat, the export areas, duty-free). Its own runner (scripts/test-tax-mutation.mjs: the hand-worked tax suites only)
 * and its own reports, so the money-code run and its gate are untouched. `break` may only go up.
 */
export default {
  ...base,
  mutate: ['src/areas/tax/domain/tax/ilVatReturn.ts', 'src/areas/tax/domain/tax/usSalesTaxReturn.ts', 'src/areas/tax/domain/tax/resolveLineTax.ts', 'src/areas/tax/domain/tax/ilVat.ts', 'src/areas/tax/domain/tax/ukVat.ts'],
  commandRunner: { command: 'npm run test:mutation:tax-unit' },
  tempDirName: 'work/stryker-tax-tmp',
  jsonReporter: { fileName: 'work/mutation-tax/mutation.json' },
  htmlReporter: { fileName: 'work/mutation-tax/index.html' },
  ignorePatterns: [...base.ignorePatterns.filter(p => p !== '!scripts/test-money-mutation.mjs'), '!scripts/test-tax-mutation.mjs', '!scripts/tax-mutation-groups.mjs'],
  // 4 Dec 2026: 64.84% before tax-mutation-gold.test.ts, 94.32% after (515 killed, 31 survived). The survivors left are equivalent mutants
  // (a guard the caller already guarantees, an array that is overwritten, `<` vs `<=` on a 1e-6 tolerance).
  // 7 Dec 2026 (D-36 step 2): ilVat.ts 84.77% → 90.73% and ukVat.ts 87.41% → 97.78% with tax-mutation-gold-d36.test.ts;
  // all five files 94.23% (784 killed, 48 survived). Their 17 survivors are equivalent given the tables (aliases
  // that repeat a name, `|| ''` fallbacks on a field every row has, `validTo` checks where no row has one).
  // Seven more (rules, facts, Canada, EU, withholding, use tax, Israel allocation numbers) are gated by
  // stryker.tax-rules.config.mjs, its own job, so neither run nears the hour. The other 82 files of src/lib/tax and
  // src/lib/rules are not measured yet (COORDINATION D-36).
  thresholds: { high: 95, low: 90, break: 90 },
};
