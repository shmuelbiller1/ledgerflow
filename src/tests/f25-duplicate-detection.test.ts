/**
 * F-8 / item 16: duplicate detection in one shared server detector.
 *
 * Covered here:
 * - each of the four duplicate kinds (invoice number, vendor bill, manual journal, imported bank line);
 * - the legitimate repeats that must stay allowed (same vendor different bill number, identical-looking
 *   invoices for different customers, same-amount payments on different days);
 * - a repeated invoice number is always refused, even with `confirmDuplicate: true`;
 * - a bill or journal duplicate is refused until the person confirms, and the override writes an audit row;
 * - a bank line already imported is skipped and counted, and the import result reports the skip with no money changed.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { invoiceCreateCommand, invoiceUpdateCommand, billCreateCommand, billUpdateCommand } from '../server/commands/documents';
import { journalCreateCommand } from '../server/commands/ledger';
import { documentPostCommand } from '../server/commands/documentPost';
import { ledgerBulkCommand } from '../server/commands/ledgerBulk';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';

const OWNER = 'owner-1';
const WS = 'ws-f25';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [
  invoiceCreateCommand, invoiceUpdateCommand, billCreateCommand, billUpdateCommand,
  journalCreateCommand, documentPostCommand, ledgerBulkCommand,
];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Duplicate Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' },
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), revenue: id('sales'), tax: id('tax') },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: id('tax'), name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('expense'), name: 'Office Supplies', type: 'expense', category: 'Expenses', code: '6000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Acme', status: 'active' });
  db.seed(`customers/${id('c2')}`, { workspaceId: WS, uid: OWNER, name: 'Bright Side', status: 'active' });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Paper Co', status: 'active' });
  db.seed(`vendors/${id('v2')}`, { workspaceId: WS, uid: OWNER, name: 'Ink Ltd', status: 'active' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), number: 'INV-1', date: '2026-04-10', dueDate: '2026-05-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
  ...extra,
});

const bill = (extra: Record<string, unknown> = {}) => ({
  vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-1', date: '2026-04-10', dueDate: '2026-05-10',
  status: 'pending', amountCents: 12000, taxAmountCents: 0, currency: TEST_CURRENCY,
  splits: [{ description: 'Supplies', amountCents: 12000, accountId: id('expense') }],
  ...extra,
});

const journal = (entryId: string, extra: Record<string, unknown> = {}) => ({
  transaction: {
    id: entryId, workspaceId: WS, date: '2026-04-10', description: 'Hand entry', currency: TEST_CURRENCY,
    totalAmountCents: 5000, status: 'completed', type: 'journal',
    lines: [{ accountId: id('expense'), amountCents: 5000 }, { accountId: id('bank'), amountCents: -5000 }],
    ...extra,
  },
});

const jsonOf = async <T>(answer: Response): Promise<T> => await answer.json() as T;

describe('F-8 duplicate detection', () => {
  test('1. the same invoice number twice is refused, with no override', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { documentId?: string } }>(first);

    const again = await h.run(OWNER, 'invoice.create', { invoice: invoice({ date: '2026-04-11', customerId: id('c2') }) });
    assert.equal(again.status, 409);
    const refused = await jsonOf<{ code?: string; message?: string; details?: { duplicateKind?: string; duplicateOf?: string; confirmDuplicate?: boolean; allowOverride?: boolean } }>(again);
    assert.equal(refused.code, 'DUPLICATE_RECORD');
    assert.match(String(refused.message), /Invoice number "INV-1" is already used by invoice/);
    assert.equal(refused.details?.duplicateKind, 'invoice');
    assert.equal(refused.details?.duplicateOf, firstBody.data?.documentId);
    assert.equal(refused.details?.confirmDuplicate, undefined, 'an invoice number never offers a confirmation');
    assert.equal(refused.details?.allowOverride, false);

    const forced = await h.run(OWNER, 'invoice.create', { invoice: invoice({ number: 'inv-1', date: '2026-04-12' }), confirmDuplicate: true });
    assert.equal(forced.status, 409, 'confirmDuplicate cannot override a repeated invoice number');
    assert.equal((await jsonOf<{ code?: string }>(forced)).code, 'DUPLICATE_RECORD');
    assert.equal(h.db.entries('invoices').length, 1);
  });

  test('2. the same vendor bill is refused until confirmed, and the override writes an audit row', async () => {
    const h = await harness();
    const audits: Array<{ action?: string; details?: Record<string, unknown> }> = [];
    h.dependencies.auditWriter = async entry => {
      audits.push(entry as { action?: string; details?: Record<string, unknown> });
      return 'audit-f25';
    };
    const first = await h.run(OWNER, 'bill.create', { bill: bill() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { documentId?: string } }>(first);

    const again = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-second') }) });
    assert.equal(again.status, 409);
    const refused = await jsonOf<{ code?: string; message?: string; details?: { confirmDuplicate?: boolean; duplicateKind?: string; duplicateOf?: string } }>(again);
    assert.equal(refused.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.message), /This bill matches bill/);
    assert.equal(refused.details?.confirmDuplicate, true);
    assert.equal(refused.details?.duplicateKind, 'bill');
    assert.equal(refused.details?.duplicateOf, firstBody.data?.documentId);
    assert.equal(h.db.entries('bills').length, 1, 'the refused duplicate did not save');

    const confirmed = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-second') }), confirmDuplicate: true });
    assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().json()));
    assert.equal(h.db.entries('bills').length, 2, 'the confirmed bill is saved, and the first bill is untouched');
    const overrideAudit = audits.find(entry => entry.details?.duplicateOverride === true);
    assert.ok(overrideAudit, 'the confirmation wrote an audit row');
    assert.equal(overrideAudit?.details?.duplicateKind, 'bill');
    assert.equal(overrideAudit?.details?.duplicateOf, firstBody.data?.documentId);
    assert.equal(overrideAudit?.details?.confirmDuplicate, true);
  });

  test('3. the same manual journal entry is refused until confirmed, and the override writes an audit row', async () => {
    const h = await harness();
    const audits: Array<{ action?: string; details?: Record<string, unknown> }> = [];
    h.dependencies.auditWriter = async entry => {
      audits.push(entry as { action?: string; details?: Record<string, unknown> });
      return 'audit-f25';
    };
    const first = await h.run(OWNER, 'journal.create', journal(id('journal-1')));
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { transaction?: { id?: string } } }>(first);
    const firstId = firstBody.data?.transaction?.id;

    const again = await h.run(OWNER, 'journal.create', journal(id('journal-2')));
    assert.equal(again.status, 409);
    const refused = await jsonOf<{ code?: string; message?: string; details?: { confirmDuplicate?: boolean; duplicateKind?: string; duplicateOf?: string } }>(again);
    assert.equal(refused.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.message), /This journal entry matches entry/);
    assert.equal(refused.details?.confirmDuplicate, true);
    assert.equal(refused.details?.duplicateKind, 'journal');
    assert.equal(refused.details?.duplicateOf, firstId);
    assert.equal(h.db.read(`transactions/${id('journal-2')}`), undefined, 'the refused duplicate was not saved');

    const confirmed = await h.run(OWNER, 'journal.create', { ...journal(id('journal-2')), confirmDuplicate: true });
    assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().json()));
    assert.ok(h.db.read(`transactions/${id('journal-2')}`), 'the confirmed journal entry is saved');
    const overrideAudit = audits.find(entry => entry.details?.duplicateOverride === true);
    assert.ok(overrideAudit, 'the confirmation wrote an audit row');
    assert.equal(overrideAudit?.details?.duplicateKind, 'journal');
    assert.equal(overrideAudit?.details?.duplicateOf, firstId);
  });

  test('4. a bank line imported twice is skipped and counted, and the import result reports it', async () => {
    const h = await harness();
    const line = (lineId: string) => ({
      id: lineId, accountId: id('bank'), date: '2026-04-10', amountCents: -4500,
      description: 'Coffee with client', status: 'pending' as const,
    });
    const first = await h.run(OWNER, 'journal.bulk', { bankLines: [line(id('line-1'))] });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    assert.equal(h.db.entries('bankLines').length, 1);

    const again = await h.run(OWNER, 'journal.bulk', { bankLines: [line(id('line-2'))] });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const body = await jsonOf<{ data?: { body?: { skippedDuplicates?: number; count?: number } } }>(again);
    assert.equal(body.data?.body?.skippedDuplicates, 1);
    assert.equal(body.data?.body?.count, 0);
    assert.equal(h.db.entries('bankLines').length, 1, 'the already-imported line was skipped, not added again');
  });

  test('legitimate repeat: the same vendor with a different bill number saves', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'bill.create', { bill: bill({ number: 'BILL-100' }) });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const second = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-legit'), number: 'BILL-101' }) });
    assert.equal(second.status, 200, JSON.stringify(await second.clone().json()));
    assert.equal(h.db.entries('bills').length, 2);
  });

  test('legitimate repeat: identical-looking invoices for different customers save', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: id('c1'), number: 'INV-C1' }) });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const second = await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: id('c2'), number: 'INV-C2' }) });
    assert.equal(second.status, 200, JSON.stringify(await second.clone().json()));
    assert.equal(h.db.entries('invoices').length, 2);
  });

  test('legitimate repeat: payments of the same amount on different days save', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'journal.create', journal(id('pay-day-1'), { date: '2026-04-10' }));
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const second = await h.run(OWNER, 'journal.create', journal(id('pay-day-2'), { date: '2026-04-11' }));
    assert.equal(second.status, 200, JSON.stringify(await second.clone().json()));
    assert.equal(h.db.entries('transactions').length, 2);
  });
});
