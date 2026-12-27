/**
 * Area walk #2 guard (#1333): Sales and Purchases real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender (or leaving a new screen with the old fault) fails.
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

const areaFiles = [
  ...walk('src/components/sales'),
  ...walk('src/components/purchases'),
  ...walk('src/areas/sales/ui'),
  'src/components/common/PartyDetailView.tsx',
  'src/components/common/PartyOpeningBalance.tsx',
  'src/components/common/RelatedRecordEditButton.tsx',
];

function countByFile(countIn: (source: string) => number): Record<string, number> {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    const count = countIn(read(file));
    if (count) leftovers[rel(file)] = count;
  }
  return leftovers;
}

function filesWhere(predicate: (source: string, file: string) => boolean): string[] {
  return areaFiles.filter(file => predicate(read(file), file)).map(rel);
}

/** Waiting controls in Sales/Purchases that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {
  'src/components/sales/CreditLimitRefusalPanel.tsx': 1,
  'src/components/sales/CustomerPortalLink.tsx': 3,
  'src/components/sales/EmailStatementsButton.tsx': 1,
  'src/components/sales/EstimateDepositDialog.tsx': 1,
  'src/components/sales/EstimateSignLink.tsx': 1,
  'src/components/sales/EstimatesView.tsx': 1,
  'src/components/sales/InvoiceEmailDialog.tsx': 1,
  'src/components/sales/OrderDeliveryDialog.tsx': 3,
  'src/components/sales/OrderInvoiceDialog.tsx': 1,
  'src/components/sales/PublicEstimatePage.tsx': 1,
  'src/components/sales/ReceivePaymentModal.tsx': 1,
  'src/components/sales/WriteOffModal.tsx': 1,
  'src/components/purchases/ExpenseClaims.tsx': 1,
  'src/components/purchases/PaymentRunDialog.tsx': 3,
  'src/components/purchases/PurchaseOrdersView.tsx': 3,
  'src/components/purchases/ReceiptEmailInboxModal.tsx': 2,
  'src/areas/sales/ui/ReturnedPaymentDialog.tsx': 1,
};

test('Sales/Purchases waiting controls: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(source => [...source.matchAll(/<button\b(?:=>|[^>])*>/g)]
    .filter(match => /disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(match[0]) && !/aria-busy/.test(match[0]))
    .length);
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Sales/Purchases clipped lists are keyboard regions: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(source => source.split('\n')
    .filter(line => /overflow-y-auto/.test(line) && /max-h/.test(line) && /divide-y/.test(line) && !/tabIndex=\{?0\}?/.test(line))
    .length);
  assert.deepEqual(leftovers, {});
});

test('Sales/Purchases dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(source => /role=["']dialog["']/.test(source) && !/useDialog\(/.test(source));
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key === 'Tab'[\s\S]*active !== node[\s\S]*focusables\(\)/, 'useDialog must recover Tab when focus drifted to the body');
});

test('Sales/Purchases hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(source => /placeholder="0\.00"/.test(source));
  assert.deepEqual(leftovers, [
    'src/components/sales/EstimatesView.tsx',
    'src/components/purchases/ExpenseClaims.tsx',
  ]);
});

test('View-only shared edit action: no screen bypasses the shared role gate', () => {
  const hardcoded = filesWhere((source, file) => /relatedRecordEditButton\.editDetails/.test(source) && !file.endsWith('RelatedRecordEditButton.tsx'));
  assert.deepEqual(hardcoded, []);
  const shared = read('src/components/common/RelatedRecordEditButton.tsx');
  assert.match(shared, /useCurrentRole\(/);
  assert.match(shared, /role === 'viewer'[\s\S]*return null/);
});

test('Payable bill lists keep pending bills payable', () => {
  const libs = walk('src/lib').filter(file => /(?:payment|payable|due|bulk|dashboard)/i.test(path.basename(file)));
  const bad: string[] = [];
  for (const file of libs) {
    const source = read(file);
    const list = source.match(/const NOT_(?:PAYABLE|ISSUED)\s*=\s*new Set\(\[[\s\S]*?\]\)/);
    if (list && /['"]pending['"]/.test(list[0])) bad.push(rel(file));
    if (/doc\.status === 'pending'|doc\.status === "pending"/.test(source)) bad.push(rel(file));
  }
  assert.deepEqual(bad, []);
});
