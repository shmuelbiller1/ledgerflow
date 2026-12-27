/**
 * Area walk #6 guard: Estimates/Orders and Tax/Compliance real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

const areaFiles = [
  'src/components/sales/EstimatesView.tsx',
  'src/components/sales/EstimateDepositDialog.tsx',
  'src/components/sales/EstimateSignLink.tsx',
  'src/components/sales/PublicEstimatePage.tsx',
  'src/components/sales/OrderDeliveryDialog.tsx',
  'src/components/sales/OrderInvoiceDialog.tsx',
  'src/components/sales/MilestoneSchedule.tsx',
  'src/components/sales/CustomerTaxCertificatesButton.tsx',
  'src/components/purchases/PurchaseOrdersView.tsx',
  'src/components/purchases/VendorTaxRecordsButton.tsx',
  'src/components/finance/TaxManager.tsx',
  'src/components/reporting/TaxLiabilityView.tsx',
  'src/components/reporting/IsraelVatReportView.tsx',
  'src/components/reporting/TaxCodeSuggestionsReportView.tsx',
  'src/components/reporting/Vendor1099ReadinessReportView.tsx',
  'src/components/reporting/VendorWithholdingView.tsx',
  'src/components/reporting/CustomerTaxCertificatesView.tsx',
  'src/components/reporting/VendorTaxRecordsView.tsx',
  'src/areas/purchases/ui/WithholdingRatesPanel.tsx',
  'src/components/platform/settings/TaxProfilesSettings.tsx',
];

/** Waiting controls in the area walk #6 screens that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

test('Estimates/Orders/Tax waiting controls say they are busy: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[file] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Estimates/Orders/Tax scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-y-auto/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[file] = count;
  }
  assert.deepEqual(leftovers, {});
});

test('Estimates/Orders/Tax dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)));
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Estimates/Orders/Tax hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  assert.deepEqual(areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))), []);
});

test('a quote marked expired stays closed, while a past-date quote warns before accept, convert or deposit', () => {
  const signature = read('src/lib/estimateSignature.ts');
  assert.match(signature, /export function isQuoteExpired\(/);
  assert.match(signature, /if \(est\.orderedAt\) return false;/, 'an accepted order is never an expired quote');
  assert.match(signature, /est\.expiryDate.*< today/, 'the customer signing page stays closed after the last day');
  assert.match(read('src/lib/estimateConverter.ts'), /estimate\.status === 'expired'/, 'only a marked expired quote is refused');
  assert.match(read('src/lib/salesOrders.ts'), /isQuoteExpired\(est, today\)/);
  const command = read('src/server/commands/estimates.ts');
  assert.match(command, /status === 'declined' \|\| status === 'expired'/, 'only a marked expired quote is refused in the books');
  assert.match(command, /todayIn\(/, 'the server uses the books own day');
  const view = read('src/components/sales/EstimatesView.tsx');
  assert.match(view, /quoteEndedAcceptAnyway/, 'accepting a past-date quote warns first');
  assert.match(view, /quoteEndedConvertAnyway/, 'converting a past-date quote warns first');
  assert.match(view, /quoteEndedDepositAnyway/, 'taking a deposit on a past-date quote warns first');
  assert.match(view, /est\.status !== 'expired'/, 'a marked expired quote stays closed');
});

test('Estimate write actions stay behind the shared writer role gate and keep each amount currency', () => {
  const view = read('src/components/sales/EstimatesView.tsx');
  assert.match(view, /const canTakeDeposit = role === 'owner' \|\| role === 'accountant' \|\| role === 'bookkeeper'/);
  assert.match(view, /const canWrite = canTakeDeposit/);
  assert.match(view, /placeholder=\{formatDecimal\(0, workspaceCurrency\)\}/);
  assert.match(view, /formatCurrency\(deposit\.unappliedCents, est\.currency \|\| workspaceCurrency\)/);
  const deposit = read('src/components/sales/EstimateDepositDialog.tsx');
  assert.match(deposit, /readAmountCents\(amount, \{ currency \}\)/);
  assert.match(deposit, /formatCurrency\(estimate\.amountCents, currency\)/);
  const publicPage = read('src/components/sales/PublicEstimatePage.tsx');
  assert.match(publicPage, /formatCurrency\(cents, view\.currency\)/);
  assert.ok(!/unitCost|costCents|markup|providerPrice/i.test(publicPage), 'the public estimate page carries no internal cost or markup field');
  const quoteOffer = read('src/areas/sales/ui/QuoteOffer.tsx');
  assert.ok(!/unitCost|costCents|markup|providerPrice/i.test(quoteOffer), 'customer quote extras carry no internal cost or markup field');
});

test('dialogs cannot close or submit twice while saving', () => {
  assert.match(read('src/components/sales/EstimateDepositDialog.tsx'), /const requestClose = \(\) => \{ if \(saving\) return;/);
  assert.match(read('src/components/sales/OrderDeliveryDialog.tsx'), /const requestClose = \(\) => \{ if \(busy\) return;/);
  assert.match(read('src/components/sales/OrderInvoiceDialog.tsx'), /const close = \(\) => \{ if \(saving\) return;/);
  assert.match(read('src/components/sales/PublicEstimatePage.tsx'), /if \(!view \|\| busy\) return;/);
  const purchaseOrders = read('src/components/purchases/PurchaseOrdersView.tsx');
  assert.match(purchaseOrders, /const closeNewPo = \(\) => \{ if \(saving\) return;/);
  assert.match(purchaseOrders, /const closeReceive = \(\) => \{ if \(saving \|\| goods\.saving\) return;/);
  const taxManager = read('src/components/finance/TaxManager.tsx');
  assert.match(taxManager, /if \(savingRef\.current \|\| !name\.trim\(\)/);
  assert.match(taxManager, /const requestCloseTaxModal = \(\) => \{ if \(taxFormSaving\) return;/);
  assert.match(taxManager, /<AsyncButton type="submit" loading=\{saving\}/);
});
