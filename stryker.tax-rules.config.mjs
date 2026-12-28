import tax from './stryker.tax.config.mjs';

/**
 * D-36 step 3: mutation testing on the rules engine (facts and rules) and five more tax files — Canada's
 * GST/HST/PST, the EU VAT table, withholding at source, US use tax and Israel's allocation numbers. Its own job
 * beside stryker.tax.config.mjs so each stays well inside an hour; same runner, with only the suites that read
 * these files (`LF_TAX_MUTATION_SET=rules`). `break` may only go up.
 */
export default {
  ...tax,
  mutate: [
    'src/lib/rules/facts.ts', 'src/lib/rules/rules.ts', 'src/areas/tax/domain/tax/caSalesTax.ts', 'src/areas/tax/domain/tax/euVat.ts',
    'src/areas/tax/domain/tax/withholding.ts', 'src/areas/tax/domain/tax/usUseTax.ts', 'src/areas/tax/domain/tax/ilAllocation.ts',
  ],
  commandRunner: { command: 'npm run test:mutation:tax-rules-unit' },
  tempDirName: 'work/stryker-tax-rules-tmp',
  jsonReporter: { fileName: 'work/mutation-tax-rules/mutation.json' },
  htmlReporter: { fileName: 'work/mutation-tax-rules/index.html' },
  // 7 Dec 2026, before (9-file run, all tax suites): facts 76.92, rules 80.93, caSalesTax 79.48, euVat 78.53,
  // withholding 78.13, usUseTax 68.83, ilAllocation 62.81. After the four tax-mutation-gold-d36-*.test.ts files:
  // facts 99.23, rules 92.27, caSalesTax 99.02, euVat 99.08, withholding 95.83, usUseTax 93.51, ilAllocation 97.52;
  // all seven 97.00% (1,650 killed, 51 survived). The survivors left are equivalent: `|| []` fallbacks no input
  // reaches, the `a > b` branch of a comparator V8's sort never needs, guards the tables already guarantee (every
  // province has a GST row, every reduced US row a rate, the VAT table covers every date the threshold does), a
  // draft and an unknown status both counted as not recorded, and fallbacks a helper repeats (`scope || 'line'`).
  thresholds: { high: 95, low: 90, break: 90 },
};
