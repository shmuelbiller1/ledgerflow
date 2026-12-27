/**
 * Area walk #3 guard (#1333): Banking and Reports real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
function walk(dir: string): string[] {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(child) : /\.(tsx|ts)$/.test(entry.name) ? [child] : [];
  });
}

const ledgerBankFiles = fs.readdirSync(path.join(root, 'src/components/ledger'))
  .filter(name => /^(Bank|Reconciliation|useReconciliationModel|CreateFromBankLine)/.test(name) && /\.(tsx|ts)$/.test(name))
  .map(name => `src/components/ledger/${name}`)
  .filter(file => fs.existsSync(path.join(root, file)));

const areaFiles = [
  ...walk('src/components/banking'),
  ...walk('src/components/reporting'),
  ...walk('src/areas/reports/ui'),
  'src/areas/sales/ui/ReturnedPaymentDialog.tsx',
  ...ledgerBankFiles,
];

/** Waiting controls in Banking/Reports that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {
  'src/components/reporting/BlanketOrdersReportView.tsx': 1,
  'src/components/reporting/BudgetActualReportView.tsx': 1,
  'src/components/reporting/CashForecast13WeekView.tsx': 1,
  'src/components/reporting/CustomerQuotesReportView.tsx': 1,
  'src/components/reporting/CustomerTaxCertificatesView.tsx': 2,
  'src/components/reporting/DataQualityReportView.tsx': 1,
  'src/components/reporting/DiscountMismatchView.tsx': 2,
  'src/components/reporting/DocumentNumberGapsReportView.tsx': 1,
  'src/components/reporting/DunningLettersReportView.tsx': 2,
  'src/components/reporting/DuplicateBillsReviewView.tsx': 1,
  'src/components/reporting/DuplicateContactReviewReportView.tsx': 1,
  'src/components/reporting/ExpenseByEmployeeReportView.tsx': 1,
  'src/components/reporting/ExpenseReceiptChecklistReportView.tsx': 1,
  'src/components/reporting/IsraelMonthJourneyReportView.tsx': 2,
  'src/components/reporting/IsraelVatReportView.tsx': 1,
  'src/components/reporting/LandedCostPostPanel.tsx': 3,
  'src/components/reporting/PartyPeriodSummaryView.tsx': 1,
  'src/components/reporting/PickPackShipPanel.tsx': 1,
  'src/components/reporting/PurchaseItemTrendsView.tsx': 1,
  'src/components/reporting/PurchasePriceVarianceReportView.tsx': 1,
  'src/components/reporting/QuoteVersionsReportView.tsx': 1,
  'src/components/reporting/ReorderSuggestionsReportView.tsx': 1,
  'src/components/reporting/ReportProvenanceNote.tsx': 1,
  'src/components/reporting/RetentionReviewReportView.tsx': 1,
  'src/components/reporting/ReturnAuthorizationsPanel.tsx': 5,
  'src/components/reporting/SalesByTerritoryReportView.tsx': 1,
  'src/components/reporting/SerialLotLookupReportView.tsx': 1,
  'src/components/reporting/StandardCostReportView.tsx': 1,
  'src/components/reporting/TaxCodeSuggestionsReportView.tsx': 1,
  'src/components/reporting/TaxLiabilityView.tsx': 1,
  'src/components/reporting/UsQuarterJourneyReportView.tsx': 1,
  'src/components/reporting/Vendor1099ReadinessReportView.tsx': 1,
  'src/components/reporting/VendorQuotesCompareView.tsx': 2,
  'src/components/reporting/VendorTaxRecordsView.tsx': 2,
  'src/components/reporting/VendorWithholdingView.tsx': 1,
  'src/components/reporting/WarrantyRegisterPanel.tsx': 1,
  'src/components/reporting/reportPack/ReportPackDialog.tsx': 2,
};

test('Banking/Reports waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Banking/Reports scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-y-auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, {});
});

test('Banking/Reports dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Banking/Reports hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))).map(rel);
  assert.deepEqual(leftovers, []);
});

test('Banking write actions stay behind the shared writer role gate', () => {
  const reconciliation = read('src/components/ledger/ReconciliationView.tsx');
  assert.match(reconciliation, /const canWrite = hasRoleAtLeast\(useCurrentRole\(\), 'bookkeeper'\)/);
  assert.match(reconciliation, /\{canWrite && viewMode === 'pending' && \(/);
  const dialog = read('src/components/ledger/BankLineActionDialog.tsx');
  assert.match(dialog, /const canWrite = hasRoleAtLeast\(useCurrentRole\(\), 'bookkeeper'\)/);
  assert.match(dialog, /if \(!canWrite\) return null/);
});

test('Reports keep document amounts in their own currency and trim search text', () => {
  const policy = read('src/components/reporting/ExpensePolicyReportView.tsx');
  assert.match(policy, /csvMoneyForBook\(row\.currency\)\(row\.amountCents\), row\.currency/);
  assert.match(policy, /'Amount', 'Currency', 'Finding'/);
  assert.match(policy, /money\(row\.amountCents, row\.currency\)/);
  assert.ok(!/csvMoneyForBook\(currency\)\(row\.amountCents\)/.test(policy));
  const amountsView = read('src/components/reporting/ExpenseBillCategories.tsx');
  assert.match(amountsView, /formatCurrency\(bill\.amountCents, bill\.currency \|\| currency\)/);
  const partySearch = read('src/components/reporting/partyTransactionsShared.tsx');
  assert.match(partySearch, /const term = searchTerm\.trim\(\)\.toLowerCase\(\)/);
  const matches = read('src/components/ledger/BankMatchesPanel.tsx');
  assert.match(matches, /role="status" aria-label=\{t\('title'\)\} aria-busy="true" className="sr-only"/);
});
