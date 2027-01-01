/** Leftover money fixes from #2151: bill tax clearing, old mismatched totals, journal preview currency. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { billCreateCommand, billUpdateCommand, billDeleteCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { documentPostCommand } from '../server/commands/documentPost';
import { journalCreateCommand } from '../server/commands/ledger';
import { formatMoney } from '../lib/moneyFormat';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';

const OWNER = 'owner-1';
const WS = 'ws-leftovers';
const id = (name: string) => `${WS}_${name}`;

const COMMANDS = [billCreateCommand, billUpdateCommand, billDeleteCommand, invoiceUpdateCommand, documentPostCommand, journalCreateCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Leftover Books', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' },
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), revenue: id('sales'), tax: id('tax') },
    timezone: 'UTC',
  });
  for (const account of [
    { id: id('bank'), name: 'Bank', type: 'asset', category: 'Cash', code: '1000' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: id('tax'), name: 'Tax', type: 'liability', category: 'Taxes', code: '2200' },
    { id: id('sales'), name: 'Sales', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('expense'), name: 'Office Supplies', type: 'expense', category: 'Expenses', code: '5000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { id: id('c1'), workspaceId: WS, uid: OWNER, name: 'Bright Side', status: 'active' });
  db.seed(`vendors/${id('v1')}`, { id: id('v1'), workspaceId: WS, uid: OWNER, name: 'Tin Supply', status: 'active' });
  db.seed(`taxRates/${id('rc10')}`, {
    id: id('rc10'), workspaceId: WS, uid: OWNER, name: 'Reverse charge 10%', treatment: 'reverse_charge',
    components: [{ name: 'VAT', rate: 10 }],
  });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const bill = (extra: Record<string, unknown> = {}) => ({
  id: id('b1'), vendorId: id('v1'), vendorName: 'Tin Supply', number: 'B-1', date: '2026-12-20', dueDate: '2027-01-20',
  status: 'pending', amountCents: 10000, currency: 'USD', pricesIncludeTax: false,
  splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Service', taxCodeId: id('rc10') }],
  ...extra,
});

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T;
}

function allBillTransactions(db: MemoryDb, billId: string): Array<Record<string, unknown>> {
  return db.entries('transactions').map(entry => entry.data as Record<string, unknown>)
    .filter(tx => (tx.metadata as Record<string, unknown> | undefined)?.billId === billId);
}

function billTransactions(db: MemoryDb, billId: string): Array<Record<string, unknown>> {
  const all = allBillTransactions(db, billId);
  const reversedIds = new Set(all.map(tx => {
    const meta = tx.metadata as Record<string, unknown> | undefined;
    return meta?.isReversal === true ? String(meta.reversesTxId || meta.reversedTransactionId || '') : '';
  }).filter(Boolean));
  return all.filter(tx => {
    const meta = tx.metadata as Record<string, unknown> | undefined;
    return meta?.isReversal !== true && !tx.reversalEventId && !reversedIds.has(String(tx.id || ''));
  });
}

function sumLines(transactions: Array<Record<string, unknown>>): Record<string, number> {
  const net: Record<string, number> = {};
  for (const tx of transactions) {
    for (const line of (tx.lines as Array<{ accountId: string; amountCents: number; baseAmountCents?: number }>) || []) {
      const amount = Number(line.baseAmountCents ?? line.amountCents) || 0;
      if (!amount) continue;
      const key = line.accountId.replace(`${WS}_`, '');
      net[key] = (net[key] || 0) + amount;
    }
  }
  return Object.fromEntries(Object.entries(net).filter(([, value]) => value !== 0));
}

function netByAccount(db: MemoryDb, billId: string): Record<string, number> {
  return sumLines(billTransactions(db, billId));
}

function taxLines(db: MemoryDb, billId: string): Array<{ description?: string; amountCents: number }> {
  return billTransactions(db, billId).flatMap(tx => (tx.lines as Array<{ description?: string; amountCents: number }>) || [])
    .filter(line => Math.abs(Number(line.amountCents) || 0) > 0 && /reverse-charge|tax owed by the buyer/i.test(String(line.description || '')));
}

describe('#2151 item 1: clearing bill line tax posts no tax and removes the earlier tax', () => {
  test('reverse-charge 10%: create, clear with no tax fields, restore, and delete reverses it', async () => {
    const h = await harness();
    const create = await h.run(OWNER, 'bill.create', { bill: bill() });
    assert.equal(create.status, 200, JSON.stringify(await create.clone().json()));
    const created = h.db.read(`bills/${id('b1')}`)!;
    assert.deepEqual([created.taxCodeId, created.selfAssessedTaxCents, created.taxTreatment], [id('rc10'), 1000, 'reverse_charge']);
    assert.equal(taxLines(h.db, id('b1')).length > 0, true, 'the first save posted the reverse-charge tax');

    // The same edit an API client sends: the line is replaced and carries no tax fields.
    const cleared = await h.run(OWNER, 'bill.update', {
      id: id('b1'),
      data: { amountCents: 10000, splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Service' }] },
    });
    assert.equal(cleared.status, 200, JSON.stringify(await cleared.clone().json()));
    const stored = h.db.read(`bills/${id('b1')}`)!;
    for (const field of ['taxCodeId', 'selfAssessedTaxCents', 'taxTreatment', 'taxBreakdown', 'taxVersion', 'taxAmountCents']) {
      assert.equal(stored[field] ?? null, null, `${field} is removed from the bill`);
    }
    assert.deepEqual(netByAccount(h.db, id('b1')), { expense: 10000, ap: -10000 }, 'no tax remains in the live posting');
    assert.equal(taxLines(h.db, id('b1')).length, 0, 'the old tax lines are reversed, not kept or added on');

    // Undo the clearing edit: the line carries reverse-charge tax again.
    const restored = await h.run(OWNER, 'bill.update', {
      id: id('b1'),
      data: { amountCents: 10000, splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Service', taxCodeId: id('rc10') }] },
    });
    assert.equal(restored.status, 200, JSON.stringify(await restored.clone().json()));
    const again = h.db.read(`bills/${id('b1')}`)!;
    assert.deepEqual([again.taxCodeId, again.selfAssessedTaxCents, again.taxTreatment], [id('rc10'), 1000, 'reverse_charge']);
    assert.equal(taxLines(h.db, id('b1')).length > 0, true, 'restoring the line tax posts it again');

    const removed = await h.run(OWNER, 'bill.delete', { id: id('b1') });
    assert.equal(removed.status, 200, JSON.stringify(await removed.clone().json()));
    assert.equal(h.db.read(`bills/${id('b1')}`), undefined);
    assert.deepEqual(sumLines(allBillTransactions(h.db, id('b1'))), {}, 'all postings for the deleted bill net to zero');
  });

  test('works in foreign currency (EUR) through document.post as well as bill.update', async () => {
    const h = await harness();
    const create = await h.run(OWNER, 'document.post', {
      collection: 'bills', action: 'create', docId: id('b-eur'),
      data: bill({ id: id('b-eur'), number: 'B-EUR', currency: 'EUR', exchangeRate: 1.1 }),
    });
    assert.equal(create.status, 200, JSON.stringify(await create.clone().json()));
    assert.equal(h.db.read(`bills/${id('b-eur')}`)!.selfAssessedTaxCents, 1000);
    assert.deepEqual(netByAccount(h.db, id('b-eur')), { expense: 11000, ap: -11000 });

    const cleared = await h.run(OWNER, 'document.post', {
      collection: 'bills', action: 'update', docId: id('b-eur'),
      data: { amountCents: 10000, splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Service' }] },
    });
    assert.equal(cleared.status, 200, JSON.stringify(await cleared.clone().json()));
    const stored = h.db.read(`bills/${id('b-eur')}`)!;
    assert.equal(stored.selfAssessedTaxCents ?? null, null);
    assert.equal(stored.taxTreatment ?? null, null);
    assert.deepEqual(netByAccount(h.db, id('b-eur')), { expense: 11000, ap: -11000 });
    const liveLines = billTransactions(h.db, id('b-eur')).flatMap(tx => (tx.lines as Array<{ amountCents: number; baseAmountCents?: number; description?: string }>) || []);
    assert.equal(liveLines.some(line => /reverse-charge|tax owed by the buyer/i.test(String(line.description || ''))), false);
    assert.equal(liveLines.some(line => Math.abs(Number(line.baseAmountCents ?? line.amountCents)) === 1100), false, 'no 10% tax remains');
  });

  test('an older stored bill with line-tax figures clears when its lines are replaced without tax', async () => {
    const h = await harness();
    h.db.seed(`bills/${id('old-bill')}`, {
      id: id('old-bill'), workspaceId: WS, uid: OWNER, vendorId: id('v1'), vendorName: 'Tin Supply', number: 'B-OLD',
      date: '2026-12-01', dueDate: '2027-01-01', status: 'pending', currency: 'USD', amountCents: 10000,
      pricesIncludeTax: false, taxVersion: 2, taxTreatment: 'reverse_charge', taxBreakdown: [{ name: 'VAT', rate: 10, taxCents: 1000 }],
      taxCodeId: id('rc10'), selfAssessedTaxCents: 1000,
      splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Old service', taxCodeId: id('rc10'), taxTreatment: 'reverse_charge' }],
    });
    const cleared = await h.run(OWNER, 'bill.update', {
      id: id('old-bill'),
      data: { amountCents: 10000, splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Old service' }] },
    });
    assert.equal(cleared.status, 200, JSON.stringify(await cleared.clone().json()));
    const stored = h.db.read(`bills/${id('old-bill')}`)!;
    assert.equal(stored.selfAssessedTaxCents ?? null, null);
    assert.equal(stored.taxTreatment ?? null, null);
    assert.equal(stored.taxCodeId ?? null, null);
    assert.deepEqual(netByAccount(h.db, id('old-bill')), { expense: 10000, ap: -10000 });
  });
});

describe('#2151 item 2: an edit that changes no money figure leaves the entries unchanged', () => {
  const trialBalance = (db: MemoryDb) => sumLines(db.entries('transactions').map(entry => entry.data as Record<string, unknown>));
  const posted = (docId: string, suffix: string, metadata: Record<string, unknown>, lines: Array<[string, number]>, date = '2026-12-01') => ({
    id: id(`${docId}-${suffix}`), workspaceId: WS, uid: OWNER, date, description: 'Seeded posting', status: 'completed', type: 'actual',
    totalAmountCents: Math.abs(lines[0][1]), currency: 'USD', metadata,
    lines: lines.map(([account, amountCents]) => ({ accountId: id(account), amountCents })),
  });
  const oldInvoice = (docId: string, paid: boolean) => ({
    id: docId, workspaceId: WS, uid: OWNER, customerId: id('c1'), customerName: 'Bright Side', number: `INV-${docId}`,
    date: '2026-12-01', dueDate: '2027-01-01', status: paid ? 'paid' : 'sent', currency: 'USD',
    amountCents: 11000, amountPaidCents: paid ? 11000 : 0,
    items: [{ description: 'Work', quantity: 1, amountCents: 10000, accountId: id('sales') }],
  });
  const oldBill = (docId: string, paid: boolean) => ({
    id: docId, workspaceId: WS, uid: OWNER, vendorId: id('v1'), vendorName: 'Tin Supply', number: `B-${docId}`,
    date: '2026-12-01', dueDate: '2027-01-01', status: paid ? 'paid' : 'pending', currency: 'USD', amountCents: 11000,
    amountPaidCents: paid ? 11000 : 0, pricesIncludeTax: false,
    splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Work' }],
  });

  for (const paid of [false, true]) {
    test(`older ${paid ? 'paid' : 'unpaid'} invoice: due-date and note edits keep 110.00 and its trial balance`, async () => {
      const h = await harness();
      const invoiceId = id(`old-inv-${paid ? 'paid' : 'unpaid'}`);
      h.db.seed(`invoices/${invoiceId}`, oldInvoice(invoiceId, paid));
      h.db.seed(`transactions/${invoiceId}-accrual`, posted(`old-inv-${paid ? 'paid' : 'unpaid'}`, 'accrual', { invoiceId, customerId: id('c1'), type: 'invoice-accrual' }, [['ar', 11000], ['sales', -11000]]));
      if (paid) h.db.seed(`transactions/${invoiceId}-payment`, posted(`old-inv-paid`, 'payment', { invoiceId, customerId: id('c1'), type: 'invoice-payment' }, [['bank', 11000], ['ar', -11000]], '2026-12-15'));
      const before = trialBalance(h.db);
      assert.deepEqual(before, paid ? { bank: 11000, sales: -11000 } : { ar: 11000, sales: -11000 });

      const due = await h.run(OWNER, 'invoice.update', { id: invoiceId, data: { dueDate: '2027-02-01' } });
      assert.equal(due.status, 200, JSON.stringify(await due.clone().json()));
      assert.equal(h.db.read(`invoices/${invoiceId}`)!.amountCents, 11000, 'a due-date edit keeps the stored 110.00');
      assert.deepEqual(trialBalance(h.db), before, 'a due-date edit leaves the trial balance exactly as it was');

      const note = await h.run(OWNER, 'invoice.update', { id: invoiceId, data: { notes: 'Checked' } });
      assert.equal(note.status, 200, JSON.stringify(await note.clone().json()));
      const stored = h.db.read(`invoices/${invoiceId}`)!;
      assert.equal(stored.notes, 'Checked');
      assert.equal(stored.amountCents, 11000, 'a note edit keeps the stored 110.00');
      if (paid) assert.equal(trialBalance(h.db).ar ?? 0, 0, 'the paid invoice leaves no receivables short');
      assert.deepEqual(trialBalance(h.db), before, 'a note edit leaves the trial balance exactly as it was');
    });

    test(`older ${paid ? 'paid' : 'unpaid'} bill: due-date and number edits keep 110.00 and its trial balance`, async () => {
      const h = await harness();
      const billId = id(`old-bill-${paid ? 'paid' : 'unpaid'}`);
      h.db.seed(`bills/${billId}`, oldBill(billId, paid));
      h.db.seed(`transactions/${billId}-accrual`, posted(`old-bill-${paid ? 'paid' : 'unpaid'}`, 'accrual', { billId, vendorId: id('v1'), type: 'bill-accrual' }, [['expense', 11000], ['ap', -11000]]));
      if (paid) h.db.seed(`transactions/${billId}-payment`, posted(`old-bill-paid`, 'payment', { billId, vendorId: id('v1'), type: 'bill-payment' }, [['ap', 11000], ['bank', -11000]], '2026-12-15'));
      const before = trialBalance(h.db);
      assert.deepEqual(before, paid ? { expense: 11000, bank: -11000 } : { expense: 11000, ap: -11000 });

      const due = await h.run(OWNER, 'bill.update', { id: billId, data: { dueDate: '2027-02-01' } });
      assert.equal(due.status, 200, JSON.stringify(await due.clone().json()));
      assert.equal(h.db.read(`bills/${billId}`)!.amountCents, 11000, 'a due-date edit keeps the stored 110.00');
      assert.deepEqual(trialBalance(h.db), before, 'a due-date edit leaves the trial balance exactly as it was');

      const number = await h.run(OWNER, 'bill.update', { id: billId, data: { number: 'B-CHECKED' } });
      assert.equal(number.status, 200, JSON.stringify(await number.clone().json()));
      const stored = h.db.read(`bills/${billId}`)!;
      assert.equal(stored.number, 'B-CHECKED');
      assert.equal(stored.amountCents, 11000, 'a number edit keeps the stored 110.00');
      if (paid) assert.equal(trialBalance(h.db).ap ?? 0, 0, 'the paid bill leaves no payables short');
      assert.deepEqual(trialBalance(h.db), before, 'a number edit leaves the trial balance exactly as it was');
    });
  }

  test('a money edit on the same old bill still refuses a mismatched total', async () => {
    const h = await harness();
    h.db.seed(`bills/${id('old-bill-3')}`, {
      id: id('old-bill-3'), workspaceId: WS, uid: OWNER, vendorId: id('v1'), vendorName: 'Tin Supply', number: 'B-OLD-3',
      date: '2026-12-01', dueDate: '2027-01-01', status: 'pending', currency: 'USD', amountCents: 12000,
      pricesIncludeTax: false, splits: [{ accountId: id('expense'), amountCents: 10000, description: 'Work' }],
    });
    const refused = await h.run(OWNER, 'bill.update', { id: id('old-bill-3'), data: { amountCents: 13000 } });
    assert.equal(refused.status, 400, JSON.stringify(await refused.clone().json()));
    assert.match(JSON.stringify(await refused.json()), /does not equal its lines plus tax/);
  });
});

describe('#2151 item 3: journal.create preview carries the entry currency', () => {
  for (const [currency, rate] of [['EUR', 1.1], ['JPY', 0.0067], ['KWD', 3.25]] as const) {
    test(`${currency}: the total and every preview line show ${currency}`, async () => {
      const h = await commandHarness({ commands: [journalCreateCommand], workspaceId: WS, seed });
      const input = {
        transaction: {
          id: id(`j-${currency}`), workspaceId: WS, date: '2026-12-20', description: 'Foreign entry',
          currency, exchangeRate: rate, status: 'completed', type: 'journal', totalAmountCents: 20000,
          lines: [{ accountId: id('expense'), amountCents: 20000 }, { accountId: id('bank'), amountCents: -20000 }],
        },
      };
      const response = await h.preview(OWNER, 'journal.create', input);
      const body = await json<{ preview?: { lines?: string[]; accounts?: Array<{ currency?: string; amountCents?: number }> } }>(response);
      assert.equal(response.status, 200, JSON.stringify(body));
      const preview = body.preview!;
      assert.ok((preview.accounts || []).length > 0);
      assert.equal((preview.accounts || []).every(line => line.currency === currency), true, JSON.stringify(preview.accounts));
      assert.ok((preview.lines || []).includes(`Total ${formatMoney(20000, currency)}`), JSON.stringify(preview.lines));
    });
  }
});
