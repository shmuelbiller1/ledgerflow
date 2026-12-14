import tax from './stryker.tax.config.mjs';
import { taxMutationGroups } from './scripts/tax-mutation-groups.mjs';

/**
 * D-36 (rest): mutation testing on the other 82 files of src/lib/tax and src/lib/rules, one group per run
 * (`LF_TAX_MUTATION_SET=<group>`, the groups and their suites in scripts/tax-mutation-groups.mjs). The weekly
 * `stryker-tax-d36` job runs each group in its own matrix leg, so no run nears the hour. Each group's `break`
 * may only go up.
 */
const name = process.env.LF_TAX_MUTATION_SET;
const group = taxMutationGroups[name];
if (!group) throw new Error(`Set LF_TAX_MUTATION_SET to one of: ${Object.keys(taxMutationGroups).join(', ')}`);

export default {
  ...tax,
  mutate: group.mutate,
  commandRunner: { command: 'npm run test:mutation:tax-unit' },
  tempDirName: `work/stryker-tax-${name}-tmp`,
  jsonReporter: { fileName: `work/mutation-tax-${name}/mutation.json` },
  htmlReporter: { fileName: `work/mutation-tax-${name}/index.html` },
  // the sandbox already copies scripts/tax-mutation-groups.mjs (stryker.tax.config.mjs: test-tax-mutation.mjs imports it)
  ignorePatterns: tax.ignorePatterns,
  thresholds: { high: 95, low: 90, break: group.break },
};
