/**
 * #1319 ANY-6: posting, permission, plan-limit and price code must stay trade-neutral.
 * A trade name in these files would make one business type a special case in the ledger,
 * access rules or commercial limits. Trade names belong in presets/templates/sample books.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const TRADES = [
  'restaurant', 'bakery', 'print shop', 'delivery firm', 'sports club', 'builder',
  'clinic', 'factory', 'farm', 'franchise', 'holding company', 'retailer',
  'real estate', 'distributor', 'e-commerce', 'ecommerce', 'non-profit', 'nonprofit',
] as const;

const GUARDED_FILES = [
  'src/lib/plans.ts',
  'src/lib/entitlements.ts',
  'src/lib/periodLock.ts',
  'src/server/services/planLimitEnforcement.ts',
  'src/server/middleware/planCapacity.ts',
  'src/server/services/platformGrantService.ts',
  'src/server/services/documentPostService.ts',
  'src/server/services/serverPostedDocuments.ts',
  'src/server/auth/workspaceRole.ts',
  'src/server/middleware/requireLedgerWriter.ts',
];

test('trade names do not appear in posting, permission, plan-limit or price code', () => {
  const hits: string[] = [];
  for (const file of GUARDED_FILES) {
    const source = fs.readFileSync(file, 'utf8').toLowerCase();
    for (const trade of TRADES) {
      const pattern = new RegExp(`(^|[^a-z])${trade.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`);
      if (pattern.test(source)) hits.push(`${file}: ${trade}`);
    }
  }
  assert.deepEqual(hits, [], `Trade-specific names leaked into neutral code:\n${hits.join('\n')}`);
});
