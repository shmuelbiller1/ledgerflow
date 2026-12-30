/**
 * #2086 TB-2: the realised exchange gain/loss line on a payment belongs to the money applied to documents,
 * never to the part that stayed unapplied. Each figure below is worked by hand in two currencies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payeeLabels } from '../server/services/paymentOffsetLines';
import { createPaymentAtomic } from '../server/services/paymentService';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';

interface L { accountId: string; amountCents: number; dimensions?: Record<string, string> }

const labelOf = (l: { dimensions?: Record<string, string> }) =>
  l.dimensions && Object.keys(l.dimensions).length ? Object.keys(l.dimensions).sort().map(k => `${k}=${l.dimensions![k]}`).join(',') : '';
const byLabel = (lines: L[]) => {
  const out = new Map<string, number>();
  for (const l of lines) out.set(labelOf(l), (out.get(labelOf(l)) || 0) + l.amountCents);
  return out;
};
const byAccount = (lines: L[]) => {
  const out = new Map<string, number>();
  for (const l of lines) out.set(l.accountId, (out.get(l.accountId) || 0) + l.amountCents);
  return out;
};
const entrySum = (lines: Array<{ amountCents: number }>) => lines.reduce((s, l) => s + l.amountCents, 0);

const seedLabelledPayment = (db: MemoryDb, ws: string, books: string, invoiceCurrency: string, invoiceRate: number) => {
  seedWorkspace(db, ws, { currency: books, members: [owner.uid], timezone: 'UTC' });
  const account = (key: string, name: string, type: string, category: string) =>
    db.seed(`chartAccounts/${ws}_${key}`, { workspaceId: ws, uid: owner.uid, name, type, category });
  account('bank', 'Bank', 'asset', 'Cash');
  account('ar', 'Accounts Receivable', 'asset', 'Receivables');
  account('fx', 'Exchange gain/loss', 'income', 'Rounding Differences');
  account('deposits', 'Customer Deposits', 'liability', 'Current Liabilities');
  db.seed(`customers/${ws}_c1`, { id: `${ws}_c1`, workspaceId: ws, uid: owner.uid, name: 'Acme' });
  db.seed(`invoices/${ws}_inv`, {
    workspaceId: ws, uid: owner.uid, customerId: `${ws}_c1`, customerName: 'Acme', number: 'INV-TB2',
    date: '2026-10-01', dueDate: '2026-10-31', status: 'sent', currency: invoiceCurrency, exchangeRate: invoiceRate,
    amountCents: 2, amountPaidCents: 0,
    items: [
      { description: 'Alpha', amountCents: 1, dimensions: { project: 'Alpha' } },
      { description: 'Beta', amountCents: 1, dimensions: { project: 'Beta' } },
    ],
  });
};

test('TB-2 USD books, EUR invoice 400.00 at 1.10 paid 450.00 at 1.12: the 8.00 gain stays on Project A and not on the 50.00 unapplied', () => {
  // Invoice EUR 400.00 at 1.10 = USD 440.00 (base 44,000 cents), all Project A.
  // Payment EUR 450.00 at 1.12 = USD 504.00 (cash 50,400).
  // Applied EUR 400.00 = USD 448.00 (44,800), unapplied EUR 50.00 = USD 56.00 (5,600).
  // Exchange gain = 50,400 - 44,000 - 5,600 = 800 cents (USD 8.00), a credit (negative line).
  const weights = [{ cents: 40_000, dimensions: { project: 'A' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -44_000, dimensions: { project: 'A' } };
  const offsetE: L = { accountId: 'ar', amountCents: -5_600 };
  const fx: L = { accountId: 'fx', amountCents: -800 };
  const lines = payeeLabels(weights, 45_000, [
    { accountId: 'cash', amountCents: 50_400 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=A', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 50_400], ['ar', -49_600], ['fx', -800]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=A', 'all of the gain is Project A');
  assert.equal(fxLines[0].amountCents, -800, 'all 8.00 stays on Project A');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 5_600], ['ar', -5_600]]), 'unapplied cash has no FX line');
});

test('TB-2 USD books, KWD invoice 100.000 at 3.25 paid 120.000 at 3.30: the 5.00 gain stays on Project B and not on the 20.000 unapplied', () => {
  // Invoice KWD 100.000 (100,000 fils) at 3.25 USD/KWD = USD 325.00 (base 32,500 cents), all Project B.
  // Payment KWD 120.000 (120,000 fils) at 3.30 = USD 396.00 (cash 39,600).
  // Applied KWD 100.000 = USD 330.00 (33,000); unapplied KWD 20.000 = USD 66.00 (6,600).
  // Exchange gain = 39,600 - 32,500 - 6,600 = 500 cents (USD 5.00), a credit.
  const weights = [{ cents: 100_000, dimensions: { project: 'B' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -32_500, dimensions: { project: 'B' } };
  const offsetE: L = { accountId: 'ar', amountCents: -6_600 };
  const fx: L = { accountId: 'fx', amountCents: -500 };
  const lines = payeeLabels(weights, 120_000, [
    { accountId: 'cash', amountCents: 39_600 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=B', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 39_600], ['ar', -39_100], ['fx', -500]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=B', 'all of the gain is Project B');
  assert.equal(fxLines[0].amountCents, -500, 'all 5.00 stays on Project B');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 6_600], ['ar', -6_600]]), 'unapplied cash has no FX line');
});

test('TB-2 two project labels on one EUR invoice 0.02 at 1.00 paid at 1.50: the 0.01 gain and the cash balance each project', () => {
  // Invoice EUR 0.02 (2 cents), one cent on Project A and one on Project B, booked at 1.00 USD/EUR
  // = USD 0.01 each (base 1 cent each). Payment EUR 0.02 at 1.50 = USD 0.03 (cash 3 cents).
  // Exchange gain = 3 - 2 = 1 cent, a credit (FX line -1).
  const weights = [{ cents: 1, dimensions: { project: 'A' } }, { cents: 1, dimensions: { project: 'B' } }];
  const offsetA: L = { accountId: 'ar', amountCents: -1, dimensions: { project: 'A' } };
  const offsetB: L = { accountId: 'ar', amountCents: -1, dimensions: { project: 'B' } };
  const fx: L = { accountId: 'fx', amountCents: -1 };
  const lines = payeeLabels(weights, 2, [
    { accountId: 'cash', amountCents: 3 },
    offsetA,
    offsetB,
    fx,
  ], [offsetA, offsetB], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  const labels = byLabel(lines);
  assert.equal(labels.get('project=A'), 0, 'Project A balances');
  assert.equal(labels.get('project=B'), 0, 'Project B balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 3], ['ar', -2], ['fx', -1]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line, carrying the whole 1 cent gain on one applied project');
  assert.equal(labelOf(fxLines[0]), 'project=B');
});

test('TB-2 createPaymentAtomic: the saved cash, advance, offset and gain lines balance per project label (USD books, EUR invoice)', async () => {
  // Invoice EUR 0.02 split Project Alpha/Beta, booked at 1.00 USD/EUR = 1 cent each (base 2 cents).
  // Payment EUR 0.04 at 1.50 = USD 0.06 (cash 6 cents); EUR 0.02 applied, EUR 0.02 unapplied.
  // Advance = 2 cents at 1.50 = 3 cents; applied settled = 2 at 1.50 = 3 cents, booked 2, FX gain 1 cent.
  const ws = 'ws_tb2_prod_usd';
  const db = new MemoryDb();
  seedLabelledPayment(db, ws, 'USD', 'EUR', 1);
  const paid = await createPaymentAtomic(db as never, {
    workspaceId: ws, uid: owner.uid, paymentDate: '2026-10-15', amountCents: 4,
    cashAccountId: `${ws}_bank`, customerId: `${ws}_c1`, entityName: 'Acme', paymentExchangeRate: 1.5,
    allocations: [{ documentId: `${ws}_inv`, documentType: 'invoice', amountCents: 2 }],
  });
  const saved = (await db.collection('transactions').doc(paid.transactionId).get()).data()!;
  const lines = saved.lines as L[];

  assert.equal(entrySum(lines), 0, 'entry balances');
  const labels = byLabel(lines);
  assert.equal(labels.get('project=Alpha'), 0, 'Project Alpha balances');
  assert.equal(labels.get('project=Beta'), 0, 'Project Beta balances');
  assert.equal(labels.get(''), 0, 'the unapplied slice balances');
  assert.deepEqual(byAccount(lines), new Map([
    [`${ws}_bank`, 6], [`${ws}_ar`, -2], [`${ws}_deposits`, -3], [`${ws}_fx`, -1],
  ]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_bank`)), new Map([['project=Alpha', 1], ['project=Beta', 2], ['', 3]]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_ar`)), new Map([['project=Alpha', -1], ['project=Beta', -1]]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_deposits`)), new Map([['', -3]]), 'the advance has no project label');
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_fx`)), new Map([['project=Beta', -1]]), 'the gain stays on an applied project');
});

test('TB-2 createPaymentAtomic: the saved cash, advance, offset and gain lines balance per project label (KWD books, USD invoice)', async () => {
  // Books KWD (3 decimals). Invoice USD 0.02 split Project Alpha/Beta at 0.300 KWD/USD = 3 fils each
  // (base 6 fils). Payment USD 0.04 at 0.3501 KWD/USD = 14 fils (cash 14); USD 0.02 applied, USD 0.02
  // unapplied. Advance = 2 cents at 0.3501 = 7 fils; applied settled = 7 fils, booked 6, FX gain 1 fil.
  const ws = 'ws_tb2_prod_kwd';
  const db = new MemoryDb();
  seedLabelledPayment(db, ws, 'KWD', 'USD', 0.3);
  const paid = await createPaymentAtomic(db as never, {
    workspaceId: ws, uid: owner.uid, paymentDate: '2026-10-15', amountCents: 4,
    cashAccountId: `${ws}_bank`, customerId: `${ws}_c1`, entityName: 'Acme', paymentExchangeRate: 0.3501,
    allocations: [{ documentId: `${ws}_inv`, documentType: 'invoice', amountCents: 2 }],
  });
  const saved = (await db.collection('transactions').doc(paid.transactionId).get()).data()!;
  const lines = saved.lines as L[];

  assert.equal(entrySum(lines), 0, 'entry balances');
  const labels = byLabel(lines);
  assert.equal(labels.get('project=Alpha'), 0, 'Project Alpha balances');
  assert.equal(labels.get('project=Beta'), 0, 'Project Beta balances');
  assert.equal(labels.get(''), 0, 'the unapplied slice balances');
  assert.deepEqual(byAccount(lines), new Map([
    [`${ws}_bank`, 14], [`${ws}_ar`, -6], [`${ws}_deposits`, -7], [`${ws}_fx`, -1],
  ]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_bank`)), new Map([['project=Alpha', 3], ['project=Beta', 4], ['', 7]]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_ar`)), new Map([['project=Alpha', -3], ['project=Beta', -3]]));
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_deposits`)), new Map([['', -7]]), 'the advance has no project label');
  assert.deepEqual(byLabel(lines.filter(l => l.accountId === `${ws}_fx`)), new Map([['project=Beta', -1]]), 'the 1 fil gain stays on an applied project');
});

test('TB-2 JPY books, USD invoice 10.00 at 150 paid 12.00 at 152: the 20 yen gain stays on Project C and not on the unapplied 2.00', () => {
  // Books in JPY (no minor unit). Invoice USD 10.00 (1,000 cents) at 150 JPY/USD = 1,500 yen (base 1,500), Project C.
  // Payment USD 12.00 (1,200 cents) at 152 = 1,824 yen (cash 1,824).
  // Applied USD 10.00 = 1,500 yen; unapplied USD 2.00 at 152 = 304 yen.
  // Exchange gain = 1,824 - 1,500 - 304 = 20 yen, a credit.
  const weights = [{ cents: 1_000, dimensions: { project: 'C' } }];
  const offsetF: L = { accountId: 'ar', amountCents: -1_500, dimensions: { project: 'C' } };
  const offsetE: L = { accountId: 'ar', amountCents: -304 };
  const fx: L = { accountId: 'fx', amountCents: -20 };
  const lines = payeeLabels(weights, 1_200, [
    { accountId: 'cash', amountCents: 1_824 },
    offsetF,
    offsetE,
    fx,
  ], [offsetF, offsetE], 'fx');

  assert.equal(entrySum(lines), 0, 'entry balances');
  assert.deepEqual(byLabel(lines), new Map([['project=C', 0], ['', 0]]), 'each label balances');
  assert.deepEqual(byAccount(lines), new Map([['cash', 1_824], ['ar', -1_804], ['fx', -20]]));
  const fxLines = lines.filter(l => l.accountId === 'fx');
  assert.equal(fxLines.length, 1, 'one FX line');
  assert.equal(labelOf(fxLines[0]), 'project=C', 'all of the gain is Project C');
  assert.equal(fxLines[0].amountCents, -20, 'all 20 yen stays on Project C');
  const unlabelled = lines.filter(l => labelOf(l) === '');
  assert.deepEqual(byAccount(unlabelled), new Map([['cash', 304], ['ar', -304]]), 'unapplied cash has no FX line');
});
