import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('./stryker.config.json', import.meta.url), 'utf8'));

/**
 * D-63 / D-36: mutation testing on the tax libraries — Israel's VAT return, a US state sales-tax return and
 * the line-tax resolver. Its own runner (scripts/test-tax-mutation.mjs: the hand-worked tax suites only)
 * and its own reports, so the money-code run and its gate are untouched. `break` may only go up.
 */
export default {
  ...base,
  mutate: ['src/lib/tax/ilVatReturn.ts', 'src/lib/tax/usSalesTaxReturn.ts', 'src/lib/tax/resolveLineTax.ts'],
  commandRunner: { command: 'npm run test:mutation:tax-unit' },
  tempDirName: 'work/stryker-tax-tmp',
  jsonReporter: { fileName: 'work/mutation-tax/mutation.json' },
  htmlReporter: { fileName: 'work/mutation-tax/index.html' },
  ignorePatterns: [...base.ignorePatterns.filter(p => p !== '!scripts/test-money-mutation.mjs'), '!scripts/test-tax-mutation.mjs'],
  // 4 Dec 2026: 64.84% before tax-mutation-gold.test.ts, 94.32% after (515 killed, 31 survived). The survivors left are equivalent mutants
  // (a guard the caller already guarantees, an array that is overwritten, `<` vs `<=` on a 1e-6 tolerance).
  thresholds: { high: 95, low: 90, break: 90 },
};
