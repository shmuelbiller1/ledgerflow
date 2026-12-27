/**
 * Prints the P2.1 feature inventory (summary and every entry) as JSON for audits and evidence.
 *
 *   npx tsx scripts/feature-inventory.ts
 *
 * This is also the hand-run entry point that reaches the inventory domain module in the import graph.
 */
import { featureInventory, featureInventorySummary } from '../src/areas/platform/domain/featureInventory';

if (process.argv[1] && /feature-inventory\.ts$/.test(process.argv[1])) {
  const inventory = featureInventory();
  process.stdout.write(`${JSON.stringify({ summary: featureInventorySummary(inventory), entries: inventory }, null, 2)}\n`);
}
