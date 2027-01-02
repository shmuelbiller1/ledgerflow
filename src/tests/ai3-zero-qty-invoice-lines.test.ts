/**
 * APW-14: the zero-quantity invoice line rule (owner's money rules).
 *
 * One shared validator refuses quantity 0 and negative quantities in every path (screen, invoice commands, Flo record
 * checks and API writes), allows quantity 1 at price 0 and 0.5 on ordinary invoice lines, allows an empty draft, and
 * refuses posting an invoice with no meaningful line (a description, item or amount) and no non-zero header amount.
 * Old records stay editable for unrelated fields, and EUR/JPY rounded zero lines can post as corrections to zero.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { invoiceCreateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { documentPostCommand } from '../server/commands/documentPost';
import { recordSaveCommand } from '../server/commands/plainRecords';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { INVOICE_LINE_NEGATIVE_MESSAGE, INVOICE_LINE_ZERO_MESSAGE, INVOICE_POSTING_NO_LINE_MESSAGE, invoiceLineProblem } from '../areas/accounting/domain/invoiceLineRules';

const OWNER = 'owner-1';
const WS = 'ws-apw14';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [invoiceCreateCommand, invoiceUpdateCommand, documentPostCommand, recordSaveCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, { uid: OWNER, name: 'Appwalk Fictional Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' } });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Alder Studio' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), number: 'INV-APW', date: '2026-03-10', dueDate: '2026-04-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
  ...extra,
});

const refusal = async (answer: Response) => {
  const body = await answer.json() as { message?: string; code?: string; error?: string };
  return { status: answer.status, message: String(body.message || body.error || ''), code: String(body.code || '') };
};

describe('APW-14 the shared zero-quantity invoice line rule', () => {
  test('the shared validator refuses quantity 0 and a posting with no line rows and no header amount', () => {
    assert.deepEqual(invoiceLineProblem([{ quantity: 0, rateCents: 100 }]), { code: 'zero-quantity', lineIndex: 0 });
    assert.deepEqual(invoiceLineProblem([{ quantity: '0.00', unitPriceCents: 100 }]), { code: 'zero-quantity', lineIndex: 0 });
    assert.deepEqual(invoiceLineProblem([{ quantity: -1, rateCents: 100 }]), { code: 'negative-quantity', lineIndex: 0 }, 'a negative line goes to a credit note');
    assert.equal(invoiceLineProblem([{ quantity: 0.5, rateCents: 100 }]), null);
    assert.equal(invoiceLineProblem([{ quantity: 1, rateCents: 0 }]), null, 'a draft free line is allowed');
    assert.equal(invoiceLineProblem([{ description: 'Free sample', quantity: 1, rateCents: 0 }], { posting: true }), null, 'a real zero-price line can post');
    assert.equal(invoiceLineProblem([{ quantity: 0.4, rateCents: 1 }], { posting: true }), null, 'a rounded zero amount can post');
    assert.equal(invoiceLineProblem([], { posting: true })?.code, 'no-lines');
    assert.equal(invoiceLineProblem([{ description: '', quantity: 1, rateCents: 0 }], { posting: true })?.code, 'no-lines', 'a blank row cannot post');
    assert.equal(invoiceLineProblem([], { posting: true, headerAmounts: [12345] }), null, 'an imported header amount can post');
    assert.equal(invoiceLineProblem([], { posting: true, headerAmounts: [0, 12345] }), null, 'lineSumCents can carry the header amount');
    assert.equal(invoiceLineProblem([], { posting: true, headerAmounts: [0, '0'] })?.code, 'no-lines');
    assert.equal(invoiceLineProblem([{ quantity: 0, rateCents: 100 }], { posting: true, headerAmounts: [12345] })?.code, 'zero-quantity', 'a zero line is refused even with a header amount');
    assert.equal(invoiceLineProblem([{ quantity: -1, rateCents: 100 }], { posting: true, headerAmounts: [12345] })?.code, 'negative-quantity', 'a negative line is refused even with a header amount');
  });

  test('API create refuses quantity 0 and negative quantities, allows 0.5 and 1 at price 0 on a draft', async () => {
    const h = await harness();
    const zero = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-ZERO', lines: [{ description: 'Zero line', quantity: 0, unitPriceCents: 10000, amountCents: 0, accountId: id('sales') }], amountCents: 0 }),
    }));
    assert.equal(zero.status, 400, zero.message);
    assert.equal(zero.message, INVOICE_LINE_ZERO_MESSAGE);
    assert.equal(h.db.entries('invoices').length, 0, 'nothing was saved');

    const half = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-HALF', lines: [{ description: 'Half hour', quantity: 0.5, unitPriceCents: 10000, amountCents: 5000, accountId: id('sales') }], amountCents: 5000 }),
    });
    assert.equal(half.status, 200, await half.clone().text());
    const freeDraft = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-FREE', lines: [{ description: 'Free sample', quantity: 1, unitPriceCents: 0, amountCents: 0, accountId: id('sales') }], amountCents: 0 }),
    });
    assert.equal(freeDraft.status, 200, await freeDraft.clone().text());
    const negative = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-NEG', amountCents: 10000, lines: [
        { description: 'Work', quantity: 2, unitPriceCents: 10000, amountCents: 20000, accountId: id('sales') },
        { description: 'Returned work', quantity: -1, unitPriceCents: 10000, amountCents: -10000, accountId: id('sales') },
      ] }),
    }));
    assert.equal(negative.status, 400, negative.message);
    assert.equal(negative.message, INVOICE_LINE_NEGATIVE_MESSAGE);
    const saved = h.db.entries('invoices').map(row => row.data as { number: string });
    assert.deepEqual(saved.map(row => row.number).sort(), ['INV-FREE', 'INV-HALF']);
  });

  test('API edit refuses changing a line to quantity 0 and leaving the saved line untouched', async () => {
    const h = await harness();
    const docId = id('inv-edit');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-EDIT', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 5000, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10',
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: id('sales') }],
    });
    const refused = await refusal(await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { items: [{ id: 'l1', description: 'Work', quantity: 0, rateCents: 5000, amountCents: 0, accountId: id('sales') }] },
    }));
    assert.equal(refused.status, 400, refused.message);
    assert.match(refused.message, /quantity greater than zero/);
    const stored = h.db.read(`invoices/${docId}`) as { items?: Array<{ quantity: number }> };
    assert.equal(stored.items?.[0]?.quantity, 1, 'the stored invoice is unchanged');
  });

  test('API remove and undo: removing the zero line saves, adding it back with quantity 0 is refused', async () => {
    const h = await harness();
    const docId = id('inv-remove');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-REMOVE', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 5000, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10',
      items: [
        { id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: id('sales') },
        { id: 'l2', description: 'Old zero line', quantity: 0, rateCents: 5000, amountCents: 0, accountId: id('sales') },
      ],
    });
    const removed = await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: id('sales') }] },
    });
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.equal((h.db.read(`invoices/${docId}`) as { items: unknown[] }).items.length, 1);
    const restored = await refusal(await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { items: [
        { id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: id('sales') },
        { id: 'l2', description: 'Old zero line', quantity: 0, rateCents: 5000, amountCents: 0, accountId: id('sales') },
      ] },
    }));
    assert.equal(restored.status, 400, restored.message);
    assert.match(restored.message, /quantity greater than zero/);
    assert.equal((h.db.read(`invoices/${docId}`) as { items: unknown[] }).items.length, 1, 'the restore was not saved');
  });

  test('an old record still saves an unrelated field, and still refuses a touched zero line', async () => {
    const h = await harness();
    const docId = id('inv-old');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-OLD', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'pending', amountCents: 0, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10',
      lines: [{ description: 'Import row', quantity: 0, unitPriceCents: 0, amountCents: 0 }],
    });
    const notes = await h.run(OWNER, 'invoice.update', { id: docId, data: { notes: 'Called the customer' } });
    assert.equal(notes.status, 200, await notes.clone().text());
    const refused = await refusal(await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { lines: [{ description: 'Import row', quantity: 0, unitPriceCents: 100, amountCents: 0 }] },
    }));
    assert.equal(refused.status, 400, refused.message);
    assert.match(refused.message, /quantity greater than zero/);
  });

  test('a full-record save that repeats an old zero line still saves an unrelated field, and a changed line is judged', async () => {
    const h = await harness();
    const docId = id('inv-old-full');
    const items = [{ id: 'l1', description: 'Import row', quantity: 0, rateCents: 5000, amountCents: 0, accountId: id('sales') }];
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-OLD-FULL', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 0, lineSumCents: 0, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10', items,
    });
    const notes = await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { notes: 'Called the customer', amountCents: 0, lineSumCents: 0, items },
    });
    assert.equal(notes.status, 200, await notes.clone().text());
    const touched = await refusal(await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: { notes: 'Called again', amountCents: 0, lineSumCents: 0, items: [{ ...items[0], description: 'Edited old zero line' }] },
    }));
    assert.equal(touched.status, 400, touched.message);
    assert.match(touched.message, /quantity greater than zero/);
  });

  test('an empty draft saves and posting it is refused with the shared reason', async () => {
    const h = await harness();
    const draft = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-EMPTY-DRAFT', lines: [], amountCents: 0 }),
    });
    assert.equal(draft.status, 200, await draft.clone().text());
    const docId = id('inv-empty');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-EMPTY', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 0, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10', lines: [], items: [],
    });
    const posted = await refusal(await h.run(OWNER, 'document.post', { collection: 'invoices', docId, action: 'update', data: { status: 'pending' } }));
    assert.equal(posted.status, 400, posted.message);
    assert.equal(posted.message, INVOICE_POSTING_NO_LINE_MESSAGE);
  });

  test('a legacy header-amount invoice posts without usable lines, and a zero line beside it is still refused', async () => {
    const h = await harness();
    const docId = id('inv-header');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-HEADER', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 12345, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10', lines: [], items: [],
    });
    const posted = await h.run(OWNER, 'document.post', { collection: 'invoices', docId, action: 'update', data: { status: 'pending' } });
    assert.equal(posted.status, 200, await posted.clone().text());
    const stored = h.db.read(`invoices/${docId}`) as { status?: string; amountCents?: number };
    assert.deepEqual([stored.status, stored.amountCents], ['pending', 12345]);
    const zeroLine = await refusal(await h.run(OWNER, 'document.post', {
      collection: 'invoices', docId, action: 'update', data: { lines: [{ description: 'Zero line', quantity: 0, unitPriceCents: 100, amountCents: 0 }] },
    }));
    assert.equal(zeroLine.status, 400, zeroLine.message);
    assert.match(zeroLine.message, /quantity greater than zero/);
  });

  test('foreign currency rounding: JPY 0.4 × 1 rounds to 0 and can post as a correction, while quantity 0 is still refused', async () => {
    const h = await harness();
    // On JPY books a JPY invoice is the home currency, so its rate is 1; on USD books it is foreign at 0.01.
    const jpyRate = TEST_CURRENCY === 'JPY' ? 1 : 0.01;
    const jpyDraftId = id('inv-jpy-zero');
    h.db.seed(`invoices/${jpyDraftId}`, {
      id: jpyDraftId, workspaceId: WS, uid: OWNER, number: 'INV-JPY-ROUND', customerId: id('c1'), customerName: 'Alder Studio',
      status: 'draft', amountCents: 0, currency: 'JPY', exchangeRate: jpyRate, date: '2026-03-10', dueDate: '2026-04-10',
      items: [{ description: 'Tiny rounded line', quantity: 0.4, rateCents: 1, amountCents: 0, accountId: id('sales') }],
    });
    const posted = await h.run(OWNER, 'document.post', { collection: 'invoices', docId: jpyDraftId, action: 'update', data: { status: 'pending' } });
    assert.equal(posted.status, 200, await posted.clone().text());
    const zeroInJpy = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-JPY-ZERO', currency: 'JPY', exchangeRate: jpyRate, amountCents: 0, lines: [{ description: 'Zero in yen', quantity: 0, unitPriceCents: 1, amountCents: 0, accountId: id('sales') }] }),
    }));
    assert.equal(zeroInJpy.status, 400, zeroInJpy.message);
    assert.match(zeroInJpy.message, /quantity greater than zero/);

    const jpyDraftWithHalf = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-JPY-HALF', currency: 'JPY', exchangeRate: jpyRate, amountCents: 1, status: 'draft', lines: [{ description: 'Half yen', quantity: 0.5, unitPriceCents: 1, amountCents: 1, accountId: id('sales') }] }),
    });
    assert.equal(jpyDraftWithHalf.status, 200, await jpyDraftWithHalf.clone().text());
    const jpySaved = h.db.entries('invoices').find(row => (row.data as { number: string }).number === 'INV-JPY-HALF')?.data as { id: string };
    const jpyPosted = await h.run(OWNER, 'document.post', { collection: 'invoices', docId: jpySaved.id, action: 'update', data: { status: 'pending' } });
    assert.equal(jpyPosted.status, 200, await jpyPosted.clone().text());

    const eurDraft = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-EUR-ROUND', currency: 'EUR', exchangeRate: 1.1, amountCents: 51, status: 'draft', lines: [{ description: 'Half cent rounded up', quantity: 0.5, unitPriceCents: 101, amountCents: 51, accountId: id('sales') }] }),
    });
    assert.equal(eurDraft.status, 200, await eurDraft.clone().text());
    const eurSaved = h.db.entries('invoices').find(row => (row.data as { number: string }).number === 'INV-EUR-ROUND')?.data as { id: string };
    const eurPosted = await h.run(OWNER, 'document.post', { collection: 'invoices', docId: eurSaved.id, action: 'update', data: { status: 'pending' } });
    assert.equal(eurPosted.status, 200, await eurPosted.clone().text());
  });

  test('Flo/API record.save refuses quantity 0 and negative quantities on a recurring invoice template and allows 0.5', async () => {
    const h = await harness();
    const recurring = (items: Array<Record<string, unknown>>, amountCents: number) => ({
      collection: 'recurring',
      data: {
        description: 'Care plan', amountCents, isActive: true, frequency: 'monthly', nextOccurrence: '2026-04-01', type: 'invoice',
        invoiceTemplate: { customerId: id('c1'), customerName: 'Alder Studio', amountCents, items },
      },
    });
    const zero = await refusal(await h.run(OWNER, 'record.save', recurring([{ description: 'Care plan', quantity: 0, rateCents: 12000, amountCents: 12000 }], 12000)));
    assert.equal(zero.status, 400, zero.message);
    assert.equal(zero.message, INVOICE_LINE_ZERO_MESSAGE);
    assert.equal(h.db.entries('recurring').length, 0, 'the zero-line schedule was not saved');
    const negative = await refusal(await h.run(OWNER, 'record.save', recurring([{ description: 'Credit care plan', quantity: -1, rateCents: 12000, amountCents: 12000 }], 12000)));
    assert.equal(negative.status, 400, negative.message);
    assert.equal(negative.message, INVOICE_LINE_NEGATIVE_MESSAGE);
    const half = await h.run(OWNER, 'record.save', recurring([{ description: 'Half care plan', quantity: 0.5, rateCents: 12000, amountCents: 6000 }], 6000));
    assert.equal(half.status, 200, await half.clone().text());
  });
});
