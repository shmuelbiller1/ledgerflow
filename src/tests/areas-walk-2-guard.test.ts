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

test('Sales/Purchases clipped lists are keyboard regions: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const line of read(file).split('\n')) {
      if (/overflow-y-auto/.test(line) && /max-h/.test(line) && /divide-y/.test(line) && !/tabIndex=\{?0\}?/.test(line)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, {});
});

test('Sales/Purchases dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key === 'Tab'[\s\S]*active !== node[\s\S]*focusables\(\)/, 'useDialog must recover Tab when focus drifted to the body');
});

test('Sales/Purchases hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))).map(rel);
  assert.deepEqual(leftovers, [
    'src/components/sales/EstimatesView.tsx',
    'src/components/purchases/ExpenseClaims.tsx',
  ]);
});

test('View-only shared edit action: no screen bypasses the shared role gate', () => {
  const hardcoded = areaFiles
    .filter(file => /relatedRecordEditButton\.editDetails/.test(read(file)) && !file.endsWith('RelatedRecordEditButton.tsx'))
    .map(rel);
  assert.deepEqual(hardcoded, []);
  const shared = read('src/components/common/RelatedRecordEditButton.tsx');
  assert.match(shared, /useCurrentRole\(/);
  assert.match(shared, /role === 'viewer'[\s\S]*return null/);
});

test('Payable bill lists leave out pending bills: exact leftovers that can only shrink', () => {
  const libs = walk('src/lib').filter(file => /(?:payment|payable|due|bulk|dashboard)/i.test(path.basename(file)));
  const leftovers: string[] = [];
  for (const file of libs) {
    const source = read(file);
    const list = source.match(/const NOT_(?:PAYABLE|ISSUED)\s*=\s*new Set\(\[[\s\S]*?\]\)/);
    if (!list) continue;
    const at = list.index ?? 0;
    const near = source.slice(at, at + 600);
    if (!/pending/.test(near)) leftovers.push(rel(file));
  }
  assert.deepEqual(leftovers, []);
});
