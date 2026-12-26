/**
 * SF-14 (#1620): bill.create and invoice.create refuse a header total that does not match the document's lines.
 * The refusal carries the machine-readable total, line sum and difference in whole minor units.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { billCreateCommand, invoiceCreateCommand } from '../server/commands/documents';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';

const OWNER = 'owner-1';
const WS = 'ws-sf14-header-total';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS = [invoiceCreateCommand, billCreateCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'SF-14 Co', currency: 'USD', members: [OWNER],
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), income: id('income'), expense: id('expense'), cash: id('cash') },
  });
  for (const [key, name, type, category] of [
    ['ar', 'Accounts Receivable', 'asset', 'Receivables'],
    ['cash', 'Cash', 'asset', 'Cash'],
    ['income', 'Sales', 'income', 'Revenue'],
    ['ap', 'Accounts Payable', 'liability', 'Payables'],
    ['expense', 'Office Expense', 'expense', 'Operating'],
  ] as const) {
    db.seed(`chartAccounts/${id(key)}`, { id: id(key), workspaceId: WS, name, type, category });
  }
}

const createHarness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (overrides: Record<string, unknown> = {}) => ({
  invoice: {
    id: 'inv-1', customerId: 'customer-1', customerName: 'Acme', number: 'INV-1',
    date: '2026-12-01', dueDate: '2026-12-31', status: 'sent', currency: 'USD',
    amountCents: 10_000, taxAmountCents: 0, taxVersion: 2,
    items: [{ id: 'line-1', description: 'Work', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: id('income') }],
    ...overrides,
  },
});

const bill = (overrides: Record<string, unknown> = {}) => ({
  bill: {
    id: 'bill-1', vendorId: 'vendor-1', vendorName: 'Paper Co', number: 'B-1',
    date: '2026-12-01', dueDate: '2026-12-31', status: 'pending', currency: 'USD',
    amountCents: 10_000, taxAmountCents: 0, taxVersion: 2,
    splits: [{ description: 'Paper', amountCents: 10_000, accountId: id('expense') }],
    ...overrides,
  },
});

test('SF-14: an invoice whose total matches its lines is saved', async () => {
  const h = await createHarness();
  try {
    const res = await h.run(OWNER, 'invoice.create', invoice());
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const saved = h.db.read('invoices/inv-1');
    assert.equal(saved?.amountCents, 10_000);
    assert.deepEqual((saved?.items as Array<{ amountCents: number }>).map(line => line.amountCents), [10_000]);
  } finally {
    await h.close();
  }
});

test('SF-14: a bill whose total is above its lines is refused with both numbers and the difference', async () => {
  const h = await createHarness();
  try {
    const res = await h.run(OWNER, 'bill.create', bill({ amountCents: 10_000, splits: [{ description: 'Paper', amountCents: 9_000, accountId: id('expense') }] }));
    assert.equal(res.status, 400);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.status, 'error');
    assert.equal(body.command, 'bill.create');
    assert.equal(body.code, 'INVALID_INPUT');
    assert.deepEqual(body.details, { totalCents: 10_000, linesCents: 9_000, differenceCents: 1_000 });
    assert.match(String(body.message), /does not match the sum of its lines/);
    assert.equal(h.db.read('bills/bill-1'), undefined, 'nothing is saved and no line is changed');
  } finally {
    await h.close();
  }
});

test('SF-14: an invoice whose total is below its lines is refused with both numbers and the difference', async () => {
  const h = await createHarness();
  try {
    const res = await h.run(OWNER, 'invoice.create', invoice({ amountCents: 9_000 }));
    assert.equal(res.status, 400);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.status, 'error');
    assert.equal(body.command, 'invoice.create');
    assert.equal(body.code, 'INVALID_INPUT');
    assert.deepEqual(body.details, { totalCents: 9_000, linesCents: 10_000, differenceCents: -1_000 });
    assert.match(String(body.message), /does not match the sum of its lines/);
    assert.equal(h.db.read('invoices/inv-1'), undefined, 'nothing is saved and no line is changed');
  } finally {
    await h.close();
  }
});

test('SF-14: a JPY document is compared in whole yen, with no minor unit to scale', async () => {
  const h = await createHarness();
  try {
    const res = await h.run(OWNER, 'bill.create', bill({
      currency: 'JPY', amountCents: 1_000, taxAmountCents: 0,
      splits: [{ description: 'Supplies', amountCents: 900, accountId: id('expense') }],
    }));
    assert.equal(res.status, 400);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.code, 'INVALID_INPUT');
    assert.deepEqual(body.details, { totalCents: 1_000, linesCents: 900, differenceCents: 100 });
    assert.match(String(body.message), /¥1,000/);
    assert.match(String(body.message), /¥900/);
    assert.match(String(body.message), /¥100/);
  } finally {
    await h.close();
  }
});
