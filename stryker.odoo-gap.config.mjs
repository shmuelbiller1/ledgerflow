import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('./stryker.config.json', import.meta.url), 'utf8'));

/**
 * Odoo gap matrix continuation #2: focused mutation ratchet on `computeTax` (compound ordering,
 * inclusive rounding, residual allocation) and `splitAllocations` / `allocateCents` (largest-remainder
 * deterministic ties and receivable/payable realized FX). Leaves the main weekly gates untouched.
 */
export default {
  ...base,
  mutate: [
    'src/areas/tax/domain/taxCodes.ts:78-140',
    'src/lib/Allocation.ts',
    'src/server/services/allocationLedger.ts:64-73',
    'src/server/services/allocationLedger.ts:140-180',
  ],
  thresholds: { high: 95, low: 90, break: 90 },
};
