/**
 * #1319 ANY-6: posting, permission, plan-limit and price code must stay trade-neutral.
 * A trade name in these files would make one business type a special case in the ledger,
 * access rules or commercial limits. Trade names belong in presets/templates/sample books.
 * Whole folders are read, so a new file there is guarded from its first day.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { BUSINESS_PRESETS } from '../lib/businessPresets';

const TRADES = [
  'restaurant', 'bakery', 'print shop', 'delivery firm', 'sports club', 'builder',
  'clinic', 'factory', 'farm', 'franchise', 'holding company', 'retailer',
  'real estate', 'distributor', 'e-commerce', 'ecommerce', 'non-profit', 'nonprofit',
];

/** Code that asks which kind of business the books are for, or names a kind by its id. */
const KIND_FIELD = /\bbusinessTypes?\b/;
const KIND_IDS = BUSINESS_PRESETS.map(p => p.id);

const GUARDED: Record<string, { folders: string[]; files: RegExp }> = {
  posting: {
    folders: ['src/services/ledgerPost', 'src/kernel', 'src/accounting'],
    files: /^src\/(?:services\/LedgerPostService|lib\/(?:accountUtils|accountDefaults|retainageAccount|advancePayments|billStock|salesReturns|documentMath|documentTotals|taxCodes|timeEntries|labelRoles|selfBalancingDimensions)|server\/services\/(?:documentPostService|serverPostedDocuments|postingContextLoader|allocationLedger|badDebtService|cogs\w*|creditService|ledger\w*|payment\w*|worldEliminationService)|server\/commands\/(?:journal\w*|payments?\w*|documents?\w*|credits?\w*|period\w*))\.ts$/,
  },
  permission: { folders: ['src/server/auth', 'src/server/middleware'], files: /^src\/lib\/(?:periodLock|supportRoles|paletteRoleFilter|accessReview)\.ts$/ },
  'limit and price': {
    folders: [],
    files: /^src\/(?:lib\/(?:plans|entitlements|quotaLimit|subscriptionPlans|sellerBilling|cataloguePrice|priceLists)|server\/services\/(?:planLimit\w*|platformGrant\w*|workspaceSeatPolicy|usageBilling|developerUsageQuota|sellerBilling\w*|priceListService|onlinePayment\w*))\.ts$/,
  },
};

const tsFiles = (fs.readdirSync('src', { recursive: true }) as string[]).map(f => `src/${f.replaceAll('\\', '/')}`)
  .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('src/tests/')).sort();
const guardedFiles = ({ folders, files }: { folders: string[]; files: RegExp }) => tsFiles.filter(f => folders.some(d => f.startsWith(`${d}/`)) || files.test(f));

/** What a file says about a trade: its name in words or in a name (`isRestaurant`), a kind's id, or a look at the kind. */
function tradesIn(source: string): string[] {
  const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  const everything = words(source);
  // "builder" is also what the comments call the functions that make an entry: that one word counts in code only
  const code = words(source.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, ''));
  return [
    ...TRADES.filter(trade => new RegExp(`(?:^|[^a-z])${trade.replaceAll(' ', '[ _-]?')}(?:s|es)?(?:[^a-z]|$)`).test(trade === 'builder' ? code : everything)),
    ...KIND_IDS.filter(id => new RegExp(`(?:kind|preset|template|industry)\\w*\\s*(?:===?|!==?)\\s*['"\`]${id}['"\`]`, 'i').test(source)),
    ...(KIND_FIELD.test(source) ? ['businessType'] : []),
  ];
}

for (const [area, where] of Object.entries(GUARDED)) {
  test(`trade names do not appear in ${area} code`, () => {
    const files = guardedFiles(where);
    for (const folder of where.folders) assert.ok(files.some(f => f.startsWith(`${folder}/`)), `${folder} is still there: a moved folder must be followed`);
    const hits = files.flatMap(file => tradesIn(fs.readFileSync(file, 'utf8')).map(trade => `${file}: ${trade}`));
    assert.deepEqual(hits, [], `Trade-specific names leaked into neutral code:\n${hits.join('\n')}`);
  });
}

test('the files guarded one by one before are all still guarded', () => {
  const all = new Set(Object.values(GUARDED).flatMap(guardedFiles));
  for (const file of [
    'src/lib/plans.ts', 'src/lib/entitlements.ts', 'src/lib/periodLock.ts', 'src/server/services/planLimitEnforcement.ts', 'src/server/middleware/planCapacity.ts',
    'src/server/services/platformGrantService.ts', 'src/server/services/documentPostService.ts', 'src/server/services/serverPostedDocuments.ts',
    'src/server/auth/workspaceRole.ts', 'src/server/middleware/requireLedgerWriter.ts',
  ]) assert.ok(all.has(file), file);
});

test('a planted trade is found, ordinary words are not', () => {
  assert.deepEqual(tradesIn("if (ws.name.includes('Restaurant')) return;"), ['restaurant']);
  assert.deepEqual(tradesIn('const isClinicGroup = true;'), ['clinic']);
  assert.deepEqual(tradesIn('// two bakeries and print-shops'), ['print shop']);
  assert.deepEqual(tradesIn("const url = 'https://x.test'; if (isBuilder(ws)) return;"), ['builder']);
  assert.deepEqual(tradesIn('/* the entry builder */ // one builder\nconst a = 1;'), []);
  assert.deepEqual(tradesIn("if (kind === 'construction') rate = 2;"), ['construction']);
  assert.deepEqual(tradesIn("const free = ws.businessType === 'nonprofit';"), ['nonprofit', 'businessType']);
  assert.deepEqual(tradesIn('const service = createFactoryless(); // retail price, information, location'), []);
});
