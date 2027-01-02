/**
 * APW-04: partial-paid invoice edits through the command API.
 *
 * The accounting guard is unchanged. A non-money edit saves without changing the payment-managed status,
 * applied money or ledger. A total or status change is refused with the guard's exact sentence, and the
 * API returns that sentence as the message. The same rules hold for a foreign-currency invoice and an
 * older record with no split settlement fields. Creating, editing, removing and undoing a payment are
 * checked through the same HTTP command surface.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { invoiceCreateCommand, invoiceDeleteCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { documentPostCommand } from '../server/commands/documentPost';
import { paymentReceiveCommand, paymentVoidCommand } from '../server/commands/payments';
import { commandHarness, MemoryDb, owner, seedBooks, type CommandHarness } from './helpers/commandTestUtils';

const OWNER = owner.uid;
const WS = 'ws-partial-edit';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [
  invoiceCreateCommand, invoiceUpdateCommand, invoiceDeleteCommand, documentPostCommand,
  paymentReceiveCommand, paymentVoidCommand,
];

const TOTAL_REFUSAL = 'Cannot change the total of a paid or partially paid invoice. Void or unapply payments, credits, or write-offs first.';
const STATUS_REFUSAL = 'Payment status changes only when a payment, credit, write-off or its reversal is recorded.';
const DELETE_REFUSAL = 'Cannot delete invoice with recorded payments or credit applications. Void or unapply settlements first.';

function seed(db: MemoryDb): void {
  seedBooks(db, WS, 'USD');
  const stored = db.read(`workspaces/${WS}`)!;
  db.seed(`workspaces/${WS}`, { ...stored, roles: { [OWNER]: 'owner' }, timezone: 'UTC' });
  db.seed(`chartAccounts/${id('fx')}`, {
    id: id('fx'), workspaceId: WS, uid: OWNER, name: 'Exchange gain or loss',
    type: 'income', category: 'Rounding Differences', code: '4990', balanceCents: 0,
  });
}

const harness = (): Promise<CommandHarness> => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const line = (amountCents: number, description = 'Line 1') => ({
  id: 'l1', description, quantity: 1, rateCents: amountCents, amountCents, accountId: id('sales'),
});

const invoiceData = (number: string, amountCents = 15_000, more: Record<string, unknown> = {}) => ({
  id: id(number), number, customerId: id('c1'), customerName: 'Bright Side Co',
  date: '2026-03-01', dueDate: '2026-03-15', status: 'sent',
  currency: 'USD', amountCents, lineSumCents: amountCents, taxAmountCents: 0,
  items: [line(amountCents)], ...more,
});

async function say(response: Response): Promise<{ status: number; code: string; message: string; body: Record<string, unknown> }> {
  const body = await response.json() as Record<string, unknown>;
  return {
    status: response.status,
    code: String(body.code || ''),
    message: String(body.message || body.error || ''),
    body,
  };
}

async function payPartial(h: CommandHarness, invoiceId: string, more: Record<string, unknown> = {}): Promise<string> {
  const answer = await say(await h.run(OWNER, 'payment.receive', {
    customerId: id('c1'), amountCents: 6_000, paymentDate: '2026-03-10', cashAccountId: id('cash'),
    allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 6_000 }], ...more,
  }));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const data = answer.body.data as Record<string, unknown> | undefined;
  const paymentId = String(data?.paymentId || (h.db.entries('payments').at(-1)?.data as { id?: string } | undefined)?.id || '');
  assert.ok(paymentId, 'the payment has an id');
  return paymentId;
}

const invoiceRow = (h: CommandHarness, invoiceId: string) => h.db.read(`invoices/${invoiceId}`) as Record<string, unknown> | undefined;
const ledgerSnapshot = (h: CommandHarness) => JSON.stringify(h.db.entries('transactions').map(entry => entry.data));

describe('APW-04 partial-paid invoice edits through the API', () => {
  test('allows non-money edits and refuses total/status changes with exact words, then undo and remove', async () => {
    const h = await harness();
    try {
      const created = await say(await h.run(OWNER, 'invoice.create', { invoice: invoiceData('INV-PART') }));
      assert.equal(created.status, 200, JSON.stringify(created.body));
      const invoiceId = String((created.body.data as Record<string, unknown>).documentId || id('INV-PART'));
      const paymentId = await payPartial(h, invoiceId);
      assert.deepEqual(
        [invoiceRow(h, invoiceId)?.status, invoiceRow(h, invoiceId)?.amountPaidCents],
        ['partially_paid', 6_000],
      );
      const beforeLedger = ledgerSnapshot(h);

      const allowed = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { dueDate: '2026-04-15', items: [line(15_000, 'Line wording revised')] },
      }));
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      const afterAllowed = invoiceRow(h, invoiceId)!;
      assert.equal(afterAllowed.dueDate, '2026-04-15');
      assert.equal((afterAllowed.items as Array<Record<string, unknown>>)[0].description, 'Line wording revised');
      assert.equal(afterAllowed.status, 'partially_paid', 'the payment-managed status stays');
      assert.equal(afterAllowed.amountPaidCents, 6_000, 'the applied money stays');
      assert.equal(afterAllowed.amountCents, 15_000, 'the total stays');
      assert.equal(ledgerSnapshot(h), beforeLedger, 'a wording and due-date edit does not rewrite the ledger');

      const raised = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { amountCents: 16_000, lineSumCents: 16_000, taxAmountCents: 0, items: [line(16_000)] },
      }));
      assert.equal(raised.status, 409, JSON.stringify(raised.body));
      assert.equal(raised.code, 'CONFLICT');
      assert.equal(raised.message, TOTAL_REFUSAL);
      assert.deepEqual(invoiceRow(h, invoiceId), afterAllowed, 'a refused total edit leaves the invoice unchanged');
      assert.equal(ledgerSnapshot(h), beforeLedger, 'a refused total edit leaves the ledger unchanged');

      const status = await say(await h.run(OWNER, 'invoice.update', { id: invoiceId, data: { status: 'draft' } }));
      assert.equal(status.status, 409, JSON.stringify(status.body));
      assert.equal(status.code, 'CONFLICT');
      assert.equal(status.message, STATUS_REFUSAL);
      assert.equal(invoiceRow(h, invoiceId)?.status, 'partially_paid');

      const removed = await say(await h.run(OWNER, 'invoice.delete', { id: invoiceId }));
      assert.equal(removed.status, 409, JSON.stringify(removed.body));
      assert.equal(removed.message, DELETE_REFUSAL);
      assert.ok(invoiceRow(h, invoiceId), 'the invoice stays while a payment is applied');

      const undone = await say(await h.run(OWNER, 'payment.void', { paymentId, date: '2026-03-20', reason: 'Edit after undo' }));
      assert.equal(undone.status, 200, JSON.stringify(undone.body));
      assert.deepEqual(
        [invoiceRow(h, invoiceId)?.status, invoiceRow(h, invoiceId)?.amountPaidCents, invoiceRow(h, invoiceId)?.settledByRecordsCents],
        ['sent', 0, 0],
        'undoing the payment restores the payment code status and clears the applied money',
      );
      const retried = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { amountCents: 16_000, lineSumCents: 16_000, taxAmountCents: 0, items: [line(16_000)] },
      }));
      assert.equal(retried.status, 200, JSON.stringify(retried.body));
      assert.deepEqual(
        [invoiceRow(h, invoiceId)?.status, invoiceRow(h, invoiceId)?.amountCents],
        ['sent', 16_000],
        'after the undo the total edit saves and the payment code status stays',
      );
      const deleted = await say(await h.run(OWNER, 'invoice.delete', { id: invoiceId }));
      assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
      assert.equal(invoiceRow(h, invoiceId), undefined, 'the invoice is removed after the undo and edit');
    } finally {
      await h.close();
    }
  });

  test('foreign-currency partially paid invoice keeps its applied money and refuses total changes with exact words', async () => {
    const h = await harness();
    try {
      const created = await say(await h.run(OWNER, 'invoice.create', {
        invoice: invoiceData('INV-FX', 20_000, { currency: 'EUR', exchangeRate: 1.1 }),
      }));
      assert.equal(created.status, 200, JSON.stringify(created.body));
      const invoiceId = String((created.body.data as Record<string, unknown>).documentId || id('INV-FX'));
      await payPartial(h, invoiceId, { paymentExchangeRate: 1.15, paymentRateSource: 'typed' });
      const paid = invoiceRow(h, invoiceId)!;
      assert.deepEqual([paid.currency, paid.status, paid.amountPaidCents], ['EUR', 'partially_paid', 6_000]);
      const beforeLedger = ledgerSnapshot(h);

      const allowed = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { dueDate: '2026-04-12', items: [line(20_000, 'EUR wording revised')] },
      }));
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      assert.deepEqual(
        [invoiceRow(h, invoiceId)?.currency, invoiceRow(h, invoiceId)?.status, invoiceRow(h, invoiceId)?.amountPaidCents],
        ['EUR', 'partially_paid', 6_000],
      );
      assert.equal(ledgerSnapshot(h), beforeLedger, 'the EUR edit keeps the ledger');

      const refused = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { amountCents: 20_800, lineSumCents: 20_800, taxAmountCents: 0, items: [line(20_800)] },
      }));
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.message, TOTAL_REFUSAL);
      assert.deepEqual(
        [invoiceRow(h, invoiceId)?.currency, invoiceRow(h, invoiceId)?.status, invoiceRow(h, invoiceId)?.amountPaidCents, invoiceRow(h, invoiceId)?.amountCents],
        ['EUR', 'partially_paid', 6_000, 20_000],
      );
      assert.equal(ledgerSnapshot(h), beforeLedger, 'the refused EUR edit keeps the ledger');
    } finally {
      await h.close();
    }
  });

  test('an old partially paid record with no split settlement fields or rate still edits safely and refuses total changes', async () => {
    const h = await harness();
    try {
      const invoiceId = id('INV-OLD-FX');
      h.db.seed(`invoices/${invoiceId}`, {
        id: invoiceId, workspaceId: WS, uid: OWNER, number: 'INV-OLD-FX', customerId: id('c1'), customerName: 'Bright Side Co',
        date: '2025-11-01', dueDate: '2025-11-15', status: 'partially_paid',
        currency: 'EUR', amountCents: 20_000, amountPaidCents: 6_000,
        items: [line(20_000)],
      });
      const before = invoiceRow(h, invoiceId)!;
      assert.equal(before.exchangeRate, undefined, 'the old foreign-currency record has no rate saved');

      const allowed = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { dueDate: '2025-12-01', items: [line(20_000, 'Old record wording revised')] },
      }));
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      const afterAllowed = invoiceRow(h, invoiceId)!;
      assert.equal(afterAllowed.dueDate, '2025-12-01');
      assert.equal(afterAllowed.status, 'partially_paid', 'the old status stays');
      assert.equal(afterAllowed.amountPaidCents, 6_000, 'the old applied money stays');
      assert.equal(afterAllowed.currency, 'EUR');
      assert.equal(afterAllowed.exchangeRate, undefined, 'no rate is invented');

      const refused = await say(await h.run(OWNER, 'invoice.update', {
        id: invoiceId,
        data: { amountCents: 20_500, lineSumCents: 20_500, taxAmountCents: 0, items: [line(20_500)] },
      }));
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.message, TOTAL_REFUSAL);
      assert.deepEqual(invoiceRow(h, invoiceId), afterAllowed, 'a refused old-record edit leaves it unchanged');
    } finally {
      await h.close();
    }
  });
});
