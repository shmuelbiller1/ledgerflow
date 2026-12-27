/**
 * Area walk #3 guard (#1333): Banking and Reports real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { countByFile, exists, filesWhere, read, readdir, walk } from './helpers/areaWalkGuard';

const ledgerBankFiles = readdir('src/components/ledger')
  .filter(name => /^(Bank|Reconciliation|useReconciliationModel|CreateFromBankLine)/.test(name) && /\.(tsx|ts)$/.test(name))
  .map(name => `src/components/ledger/${name}`)
  .filter(exists);

const areaFiles = [
  ...walk('src/components/banking'),
  ...walk('src/components/reporting'),
  ...walk('src/areas/reports/ui'),
  'src/areas/sales/ui/ReturnedPaymentDialog.tsx',
  ...ledgerBankFiles,
];

/** Waiting controls in Banking/Reports that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

test('Banking/Reports waiting controls: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(areaFiles, source => [...source.matchAll(/<button\b(?:=>|[^>])*>/g)]
    .filter(match => /disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(match[0]) && !/aria-busy/.test(match[0]))
    .length);
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Banking/Reports scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(areaFiles, source => source.split('\n')
    .filter(line => /overflow-y-auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)).length);
  assert.deepEqual(leftovers, {});
});

test('Banking/Reports dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(areaFiles, source => /role=["']dialog["']/.test(source) && !/useDialog\(/.test(source));
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Banking/Reports hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(areaFiles, source => /placeholder="0\.00"/.test(source));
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
