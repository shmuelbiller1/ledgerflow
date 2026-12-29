/**
 * Prints the P2.1 feature inventory (summary and every entry) as JSON for audits and evidence.
 *
 *   npx tsx scripts/feature-inventory.ts
 *
 * This is also the hand-run entry point that reaches the inventory domain module in the import graph.
 */
import { featureInventory, featureInventorySummary } from '../src/areas/platform/domain/featureInventory';
import { registerAreaText } from '../src/locales/table';
import heFeature from '../src/locales/he/feature-search.json';
import esFeature from '../src/locales/es/feature-search.json';

// Load the Hebrew and Spanish columns so the exported audit carries the real translations.
registerAreaText('he', 'feature-search', heFeature);
registerAreaText('es', 'feature-search', esFeature);

if (process.argv[1] && /feature-inventory\.ts$/.test(process.argv[1])) {
  const inventory = featureInventory();
  process.stdout.write(`${JSON.stringify({ summary: featureInventorySummary(inventory), entries: inventory }, null, 2)}\n`);
}
