/**
 * Provisional invoice numbers are taken in the save transaction itself: a preview or refused/abandoned save burns no
 * number, create/edit/remove keep one number per invoice, an old record keeps its number, and a foreign-currency
 * invoice uses the same series.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { invoiceCreateCommand, invoiceDeleteCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { workspaceNextNumberCommand } from '../server/commands/workspaceSettings';
import { PROVISIONAL_INVOICE_NUMBER } from '../lib/provisionalInvoiceNumber';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';

const OWNER = 'owner-1';
const WS = 'ws-provisional-save';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [
  invoiceCreateCommand, invoiceUpdateCommand, invoiceDeleteCommand, workspaceNextNumberCommand,
];
const year = new Date().getUTCFullYear();
const number = (value: number) => `INV-${year}-${String(value).padStart(4, '0')}`;

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Provisional Books', currency: TEST_CURRENCY, timezone: 'UTC',
    members: [OWNER], roles: { [OWNER]: 'owner' },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, {
    workspaceId: WS, uid: OWNER, name: 'Alder Studio',
    metadata: { creditLimitCents: 5000 },
  });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), customerName: 'Alder Studio', number: PROVISIONAL_INVOICE_NUMBER,
  date: '2026-03-10', dueDate: '2026-04-10', status: 'draft',
  amountCents: 10000, currency: TEST_CURRENCY,
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
  ...extra,
});

const values = (db: MemoryDb) => db.entries('invoices').map(row => row.data as { id: string; number: string; currency?: string });

describe('provisional invoice numbers are reserved by the save', () => {
  test('abandoned form and refused save burn no number; preview is not a reservation', async () => {
    const h = await harness();
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`), undefined, 'an opened and abandoned form takes no number');

    const refused = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ status: 'sent', number: PROVISIONAL_INVOICE_NUMBER }),
    });
    assert.equal(refused.status, 409, await refused.clone().text());
    assert.equal(h.db.entries('invoices').length, 0, 'the refused invoice was not saved');
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`), undefined, 'the refused save burned no number');

    const preview = await h.run(OWNER, 'workspace.nextnumber', { type: 'invoice', previewOnly: true });
    assert.equal(preview.status, 200, await preview.clone().text());
    const previewBody = await preview.json() as { data?: { number?: string }; number?: string };
    assert.equal(previewBody.data?.number ?? previewBody.number, number(1));
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`), undefined, 'preview does not reserve');

    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice({ number: PROVISIONAL_INVOICE_NUMBER }) });
    assert.equal(first.status, 200, await first.clone().text());
    assert.deepEqual(values(h.db).map(row => row.number), [number(1)]);
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`)?.nextNumber, 2, 'the save took the first number once');
  });

  test('create, edit, remove and a replacement keep one number per invoice and continue cleanly', async () => {
    const h = await harness();
    const created = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-one') }) });
    assert.equal(created.status, 200, await created.clone().text());
    assert.deepEqual(values(h.db).map(row => row.number), [number(1)]);

    const edited = await h.run(OWNER, 'invoice.update', {
      id: id('inv-one'), data: { number: number(1), dueDate: '2026-05-10' },
    });
    assert.equal(edited.status, 200, await edited.clone().text());
    assert.deepEqual(values(h.db).map(row => row.number), [number(1)], 'editing keeps the same number');
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`)?.nextNumber, 2, 'editing takes no new number');

    const removed = await h.run(OWNER, 'invoice.delete', { id: id('inv-one') });
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.equal(h.db.entries('invoices').length, 0);
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`)?.nextNumber, 2, 'removing takes no new number');

    const replacement = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-two') }) });
    assert.equal(replacement.status, 200, await replacement.clone().text());
    assert.deepEqual(values(h.db).map(row => row.number), [number(2)], 'the next saved invoice continues after the removed one');
  });

  test('an old record keeps its number, and a foreign-currency invoice uses the same series', async () => {
    const h = await harness();
    const old = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ id: id('old'), number: 'INV-2025-0042', date: '2025-03-02', dueDate: '2025-04-01' }),
    });
    assert.equal(old.status, 200, await old.clone().text());

    const foreign = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ id: id('eur'), currency: 'EUR', exchangeRate: 1.1 }),
    });
    assert.equal(foreign.status, 200, await foreign.clone().text());
    const rows = values(h.db);
    assert.ok(rows.some(row => row.number === 'INV-2025-0042'), 'the old record kept its number');
    assert.ok(rows.some(row => row.number === number(1) && row.currency === 'EUR'), 'the foreign-currency invoice got the next free series number');
    assert.equal(h.db.read(`numberingSeries/${WS}_invoice`)?.nextNumber, 2);
  });
});
