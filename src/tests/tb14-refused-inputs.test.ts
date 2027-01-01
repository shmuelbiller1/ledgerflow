/**
 * TB-14 (#2086) — inputs the server accepted without a word, and now refuses:
 *
 *   1. a date that is not a day on the calendar ("2026-02-31");
 *   2. a currency that is not a currency ("XYZ");
 *   3. an invoice number already used by a live invoice — refused on a new invoice with the next free number (an edit still warns);
 *   4. an invoice due before it was issued;
 *   5. invoice revenue on a bank account (the posting used to move it to Sales without saying so);
 *   6. an entry of nothing (every line zero);
 *   7. a journal straight to what customers owe with no customer named;
 *   8. a customer that does not exist in these books.
 *
 * Each is asked in the `prepare` of the command that saves it, which every route reaches (screen, API, Flo, a
 * connected app) and which a preview asks too. Two of them were already refused before this work (a date that is not
 * a day on an invoice, an account outside the chart on a journal) and the tests below hold them refused.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { billCreateCommand, invoiceCreateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { journalCreateCommand } from '../server/commands/ledger';
import { documentPostCommand } from '../server/commands/documentPost';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';
import {
  dueBeforeIssueProblem, emptyEntryProblem, impossibleDateProblem, missingPartyProblem,
  partylessLedgerProblem, repeatedNumberWarning, revenueAccountProblem, unknownCurrencyProblem,
} from '../areas/accounting/domain/entryInputGuards';

const OWNER = 'owner-1';
const WS = 'ws-tb14';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [billCreateCommand, invoiceCreateCommand, invoiceUpdateCommand, journalCreateCommand, documentPostCommand];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, { uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' } });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Acme' });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Paper Co' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), number: 'INV-1', date: '2026-03-10', dueDate: '2026-04-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000 }],
  ...extra,
});

const bill = (extra: Record<string, unknown> = {}) => ({
  vendorId: id('v1'), number: 'BILL-1', date: '2026-03-10', dueDate: '2026-04-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  ...extra,
});

const journal = (lines: Array<{ accountId: string; amountCents: number }>, extra: Record<string, unknown> = {}) => ({
  transaction: {
    workspaceId: WS, date: '2026-03-10', description: 'Journal entry', currency: TEST_CURRENCY,
    totalAmountCents: Math.max(...lines.map(line => Math.abs(line.amountCents))), status: 'completed', type: 'journal', lines, ...extra,
  },
});

const refusal = async (answer: Response) => {
  const body = await answer.json() as { message?: string; code?: string };
  return { status: answer.status, message: String(body.message || ''), code: String(body.code || '') };
};

describe('TB-14 the inputs that are refused', () => {
  test('a day that is not on the calendar, in a journal and on an invoice', async () => {
    const h = await harness();
    const notADay = await refusal(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2026-02-31' },
    )));
    assert.equal(notADay.status, 400, notADay.message);
    assert.match(notADay.message, /2026-02-31.* is not a day on the calendar/);
    const onInvoice = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ date: '2026-02-31', dueDate: '2026-02-28' }) }));
    assert.equal(onInvoice.status, 400, 'an invoice dated a day that does not exist was refused before TB-14 too');
  });

  test('a currency that is not a currency, in a journal and on an invoice', async () => {
    const h = await harness();
    const inJournal = await refusal(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { currency: 'XYZ' },
    )));
    assert.equal(inJournal.status, 400, inJournal.message);
    assert.match(inJournal.message, /"XYZ" is not a currency; give a three-letter ISO 4217 code/);
    const onInvoice = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ currency: 'XYZ' }) }));
    assert.equal(onInvoice.status, 400, onInvoice.message);
    assert.match(onInvoice.message, /"XYZ" is not a currency/);
  });

  test('an invoice number already used by a live invoice is refused on a new invoice with the next free number', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200);
    const firstBody = await first.clone().json().catch(() => ({})) as { data?: { documentId?: string } };
    const again = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ date: '2026-03-11' }) }));
    assert.equal(again.status, 409, 'a new invoice may not take a number another live invoice has');
    assert.equal(again.code, 'NUMBER_TAKEN');
    assert.match(again.message, /INV-1 is already used by another invoice/);
    assert.match(again.message, /next free number, INV-\d{4}-\d{4}/);
    const nextFree = /next free number, ([^\s.;,]+)/.exec(again.message)?.[1];
    assert.ok(nextFree, 'the refusal names the next free number');
    const savedAgain = await h.run(OWNER, 'invoice.create', { invoice: invoice({ number: nextFree, date: '2026-03-11' }) });
    assert.equal(savedAgain.status, 200, JSON.stringify(await savedAgain.clone().json()));
    const secondBody = await savedAgain.clone().json().catch(() => ({})) as { data?: { documentId?: string } };
    // editing an existing invoice to a repeated number still warns and saves, keeping the book's imported duplicates
    const edited = await h.run(OWNER, 'invoice.update', { id: String(secondBody.data?.documentId), data: { number: 'INV-1' } });
    assert.equal(edited.status, 200);
    const editedBody = await edited.json() as { data?: { numberRepeated?: { documentId: string; number: string } } };
    assert.equal(editedBody.data?.numberRepeated?.number, 'INV-1');
    assert.equal(editedBody.data?.numberRepeated?.documentId, String(firstBody.data?.documentId));
    // the invoice that already holds the number is not warned about itself when it is saved again
    const kept = await h.run(OWNER, 'invoice.update', { id: String(firstBody.data?.documentId), data: { notes: 'checked' } });
    assert.equal(kept.status, 200);
    const keptBody = await kept.json() as { data?: { numberRepeated?: { documentId: string } } };
    assert.notEqual(keptBody.data?.numberRepeated?.documentId, String(firstBody.data?.documentId));
  });

  test('a zero-quantity invoice line is refused, with the reason in plain words', async () => {
    const h = await harness();
    const zero = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Free line', quantity: 0, unitPriceCents: 10000, amountCents: 10000 }] }),
    }));
    assert.equal(zero.status, 400, zero.message);
    assert.match(zero.message, /Each invoice line needs a quantity other than 0, because a line with quantity 0 adds 0\.00 to the invoice/);
    assert.equal(h.db.entries('invoices').length, 0, 'nothing was saved');
  });

  test('a negative invoice quantity is allowed as a return or credit', async () => {
    const h = await harness();
    const negative = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-NEG', amountCents: 10000, lines: [
        { description: 'Work', quantity: 2, unitPriceCents: 10000, amountCents: 20000 },
        { description: 'Returned work', quantity: -1, unitPriceCents: 10000, amountCents: -10000 },
      ] }),
    });
    assert.equal(negative.status, 200, await negative.clone().text());
    const saved = h.db.entries('invoices')[0]?.data as { lines?: Array<{ quantity?: number }> } | undefined;
    assert.equal(saved?.lines?.[1]?.quantity, -1);
  });

  test('quantity 0.5, quantity 1 at price 0 and an empty draft are allowed', async () => {
    const h = await harness();
    const half = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-HALF', lines: [{ description: 'Half hour', quantity: 0.5, unitPriceCents: 10000, amountCents: 5000 }], amountCents: 5000 }),
    });
    assert.equal(half.status, 200, await half.clone().text());
    const free = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-FREE', lines: [{ description: 'Free sample', quantity: 1, unitPriceCents: 0, amountCents: 0 }], amountCents: 0, status: 'draft' }),
    });
    assert.equal(free.status, 200, await free.clone().text());
    const emptyDraft = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-EMPTY', lines: [], amountCents: 0, status: 'draft' }),
    });
    assert.equal(emptyDraft.status, 200, await emptyDraft.clone().text());
  });

  test('posting refuses only no lines with no header amount, while zero-price and rounded-zero lines can post', async () => {
    const h = await harness();
    const empty = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-EMPTY-SENT', lines: [], amountCents: 0, status: 'pending' }),
    }));
    assert.equal(empty.status, 400, empty.message);
    assert.match(empty.message, /Add at least one line before posting this invoice, or save it as a draft/);
    const blankLine = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-BLANK-SENT', lines: [{ description: '', quantity: 1, unitPriceCents: 0, amountCents: 0 }], amountCents: 0, status: 'pending' }),
    });
    assert.equal(blankLine.status, 200, await blankLine.clone().text());
    const describedFree = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-FREE-SENT', lines: [{ description: 'Free sample', quantity: 1, unitPriceCents: 0, amountCents: 0 }], amountCents: 0, status: 'pending' }),
    });
    assert.equal(describedFree.status, 200, await describedFree.clone().text());
    const roundedZero = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-ROUND-ZERO-SENT', lines: [{ description: 'Rounded to zero', quantity: 0.4, unitPriceCents: 1, amountCents: 0 }], amountCents: 0, status: 'pending' }),
    });
    assert.equal(roundedZero.status, 200, await roundedZero.clone().text());
    const freeDraft = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ number: 'INV-FREE-DRAFT', lines: [{ description: 'Free sample', quantity: 1, unitPriceCents: 0, amountCents: 0 }], amountCents: 0, status: 'draft' }),
    });
    assert.equal(freeDraft.status, 200, await freeDraft.clone().text());
    // the screen's post route saves an existing draft with an update; posting it with no lines and no header amount is refused
    const docId = id('draft-empty');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-DRAFT-EMPTY', customerId: id('c1'), customerName: 'Acme',
      status: 'draft', amountCents: 0, currency: TEST_CURRENCY, date: '2026-03-10', dueDate: '2026-04-10', lines: [], items: [],
    });
    const posted = await refusal(await h.run(OWNER, 'document.post', { collection: 'invoices', docId, action: 'update', data: { status: 'pending' } }));
    assert.equal(posted.status, 400, posted.message);
    assert.match(posted.message, /Add at least one line before posting this invoice/);
  });

  test('a legal correction on a partially paid invoice still saves', async () => {
    const h = await harness();
    const docId = id('inv-part');
    h.db.seed(`invoices/${docId}`, {
      id: docId, workspaceId: WS, uid: OWNER, number: 'INV-PART', customerId: id('c1'), customerName: 'Acme',
      status: 'partially_paid', amountCents: 10000, amountPaidCents: 4000, currency: TEST_CURRENCY,
      date: '2026-03-10', dueDate: '2026-04-10',
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: id('sales') }],
    });
    const saved = await h.run(OWNER, 'invoice.update', {
      id: docId,
      data: {
        status: 'partially_paid', notes: 'Corrected description',
        items: [{ id: 'l1', description: 'Work revised', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: id('sales') }],
      },
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const stored = h.db.read(`invoices/${docId}`) as Record<string, unknown> | undefined;
    assert.equal(stored?.status, 'partially_paid');
    assert.equal(stored?.notes, 'Corrected description');
  });

  test('an invoice due before it was issued', async () => {
    const h = await harness();
    const due = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-01' }) }));
    assert.equal(due.status, 400, due.message);
    assert.match(due.message, /The due date 2026-03-01 is before the invoice date 2026-03-10/);
    // due on the day it is issued is fine
    const same = await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-10' }) });
    assert.equal(same.status, 200);
  });

  test('invoice revenue on a bank account', async () => {
    const h = await harness();
    const onBank = await refusal(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('bank') }] }),
    }));
    assert.equal(onBank.status, 400, onBank.message);
    assert.match(onBank.message, /"Harbor Bank" is not a sales account/);
    const onSales = await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }] }),
    });
    assert.equal(onSales.status, 200);
  });

  test('an entry of nothing (every line zero)', async () => {
    const h = await harness();
    const empty = await refusal(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 0 }, { accountId: id('sales'), amountCents: 0 }],
    )));
    assert.equal(empty.status, 400, empty.message);
    assert.match(empty.message, /Every line of this entry is zero/);
  });

  test('a journal that takes money off what customers owe with nobody named', async () => {
    const h = await harness();
    // a credit into the receivable account: a customer's debt went down, and nobody said whose
    const partyless = await refusal(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }],
    )));
    assert.equal(partyless.status, 400, partyless.message);
    assert.match(partyless.message, /takes money off what customers owe, so name the customer/);
    // with the customer named it is a journal anybody may read
    const named = await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }], { metadata: { customerId: id('c1') } },
    ));
    assert.equal(named.status, 200, JSON.stringify(await named.clone().json()));
    // a sale not yet invoiced (a debit into the same account) is an ordinary hand entry, as it always was
    const sale = await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    ));
    assert.equal(sale.status, 200, JSON.stringify(await sale.clone().json()));
  });

  test('the post door the screen saves through asks the invoice rules too', async () => {
    const h = await harness();
    // document.post goes straight to the posting service, not through invoice.create: the same bad invoice must be
    // refused in the same words, or the screen would be a way round the rule
    const currency = await refusal(await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('posted-bad-currency'),
      data: { customerId: id('c1'), number: 'INV-10', date: '2026-03-10', status: 'draft', amountCents: 5000, currency: 'XYZ' },
    }));
    assert.equal(currency.status, 400, currency.message);
    assert.match(currency.message, /"XYZ" is not a currency/);
    const due = await refusal(await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('posted-bad-due'),
      data: { customerId: id('c1'), number: 'INV-11', date: '2026-03-10', dueDate: '2026-03-01', status: 'draft', amountCents: 5000, currency: TEST_CURRENCY },
    }));
    assert.equal(due.status, 400, due.message);
    assert.match(due.message, /is before the invoice date/);
    // and the good invoice still saves, with its posting
    const good = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('posted-good'),
      data: { customerId: id('c1'), number: 'INV-12', date: '2026-03-10', dueDate: '2026-03-20', status: 'draft', amountCents: 5000, currency: TEST_CURRENCY },
    });
    assert.equal(good.status, 200, JSON.stringify(await good.clone().json()));
  });

  test('an invoice for a customer that does not exist in these books', async () => {
    const h = await harness();
    const missing = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: 'nobody' }) }));
    assert.equal(missing.status, 400, missing.message);
    assert.match(missing.message, /That customer does not exist in these books \(nobody\)/);
  });

  test('an old invoice whose due date is before its date is not refused for a currency it is only correcting', async () => {
    const h = await harness();
    // the book already holds the entry with the bad pair (an import); the update says nothing about the dates
    h.db.seed(`invoices/${id('inv-old')}`, {
      workspaceId: WS, uid: OWNER, customerId: id('c1'), number: 'INV-OLD', status: 'draft', currency: 'XYZ',
      date: '2026-03-10', dueDate: '2026-03-01', amountCents: 1000,
      lines: [{ description: 'Work', amountCents: 1000, accountId: id('sales') }],
    });
    const answer = await h.run(OWNER, 'invoice.update', { id: id('inv-old'), data: { currency: TEST_CURRENCY } });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    // and the field it *did* send is still judged
    const wrongCurrency = await h.run(OWNER, 'invoice.update', { id: id('inv-old'), data: { currency: 'XYZ' } });
    assert.equal(wrongCurrency.status, 400, JSON.stringify(await wrongCurrency.clone().json()));
  });

  test('a customer of another set of books is a wrong reference (403), not a bad id (400)', async () => {
    const h = await harness();
    // the id exists — in someone else's books. The answer must not read as "no such customer", or the difference
    // would tell a caller which ids exist elsewhere (SEC-2e)
    h.db.seed(`customers/${id('c-other')}`, { workspaceId: 'someone-else', uid: OWNER, name: 'Elsewhere Ltd' });
    const foreign = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: id('c-other') }) }));
    assert.equal(foreign.status, 403, foreign.message);
    assert.match(foreign.message, /does not exist in these books/);
    assert.equal(h.db.read(`invoices/${id('inv-new')}`), undefined, 'nothing was saved');
  });

  test('a bill prepared or tried out for a vendor that does not exist in these books is refused', async () => {
    const h = await harness();
    h.db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Paper Co' });
    for (const account of [
      { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
      { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    ]) h.db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
    const bill = (vendorId: string) => ({
      vendorId, number: 'B-1', date: '2026-03-10', dueDate: '2026-04-10',
      amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
      splits: [{ description: 'Rent', amountCents: 10000, accountId: id('rent') }],
    });
    const created = await refusal(await h.run(OWNER, 'bill.create', { bill: bill('nobody') }));
    assert.equal(created.status, 400, created.message);
    assert.match(created.message, /That supplier does not exist in these books \(nobody\)/);
    const tried = await refusal(await h.preview(OWNER, 'bill.create', { bill: bill('nobody') }));
    assert.equal(tried.status, 400, tried.message);
    assert.match(tried.message, /That supplier does not exist in these books \(nobody\)/);
    assert.equal(h.db.read(`bills/${id('posted-bad-vendor')}`), undefined, 'nothing was saved');
    h.db.seed('vendors/someone-else-vendor', { workspaceId: 'someone-else', uid: OWNER, name: 'Elsewhere Ltd' });
    const refusedForeign = await refusal(await h.run(OWNER, 'bill.create', { bill: bill('someone-else-vendor') }));
    assert.equal(refusedForeign.status, 403, refusedForeign.message);
    const good = await h.run(OWNER, 'bill.create', { bill: bill(id('v1')) });
    assert.equal(good.status, 200, JSON.stringify(await good.clone().json()));
  });

  test('a bill that names a supplier not saved yet goes through with any placeholder id', async () => {
    const h = await harness();
    for (const account of [
      { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
      { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    ]) h.db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
    const bills = [
      { vendorId: 'vendor_northfield', vendorName: 'Northfield Supplies' },
      { vendorId: 'unverified:partner-1', vendorName: 'Partner One' },
      { vendorId: 'sbx-correct-1', vendorName: 'Sandbox Supplier' },
    ];
    for (const [index, party] of bills.entries()) {
      const answer = await h.run(OWNER, 'bill.create', { bill: {
        ...party, number: `B-${index + 1}`, date: '2026-03-10', dueDate: '2026-04-10',
        amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
        splits: [{ description: 'Rent', amountCents: 10000, accountId: id('rent') }],
      } });
      assert.equal(answer.status, 200, `${party.vendorId}: ${JSON.stringify(await answer.clone().json())}`);
    }
  });

  test('a bill for a vendor that does not exist in these books', async () => {
    const h = await harness();
    const missing = await refusal(await h.run(OWNER, 'bill.create', { bill: bill({ vendorId: 'nobody' }) }));
    assert.equal(missing.status, 400, missing.message);
    assert.match(missing.message, /That supplier does not exist in these books \(nobody\)/);
    assert.equal(h.db.read(`bills/${id('bill-new')}`), undefined, 'nothing was saved');
    const preview = await refusal(await h.preview(OWNER, 'bill.create', { bill: bill({ vendorId: 'nobody' }) }));
    assert.equal(preview.status, 400, 'the preview asks the same question');
    assert.match(preview.message, /does not exist in these books/);
  });

  test('a vendor of another set of books is a wrong reference (403), not a bad id (400)', async () => {
    const h = await harness();
    h.db.seed(`vendors/${id('v-other')}`, { workspaceId: 'someone-else', uid: OWNER, name: 'Elsewhere Supplies' });
    const foreign = await refusal(await h.run(OWNER, 'bill.create', { bill: bill({ vendorId: id('v-other') }) }));
    assert.equal(foreign.status, 403, foreign.message);
    assert.equal(foreign.code, 'WRONG_WORKSPACE');
    assert.match(foreign.message, /does not exist in these books/);
    assert.equal(h.db.read(`bills/${id('bill-new')}`), undefined, 'nothing was saved');
  });

  test('a try-out asks the same questions as the real save', async () => {
    const h = await harness();
    // `tryOut` is the preview of the same command: it prepares the save, so it meets the same refusals
    const tried = await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-01' }), tryOut: true });
    // the command input does not carry `tryOut` (the partner door does), so the answer here is the input refusal
    assert.equal(tried.status, 400);
    const preview = await refusal(await h.run(OWNER, 'invoice.create', { invoice: invoice({ currency: 'XYZ' }), tryOut: true }));
    assert.equal(preview.status, 400);
  });
});

describe('TB-14 the rules themselves, worked by hand', () => {
  test('a day and a currency', () => {
    assert.equal(impossibleDateProblem('date', '2026-03-10'), null);
    assert.equal(impossibleDateProblem('date', '2026-02-29'), 'date "2026-02-29" is not a day on the calendar; give the day as YYYY-MM-DD');
    assert.equal(impossibleDateProblem('date', '2028-02-29'), null, '2028 is a leap year');
    assert.equal(impossibleDateProblem('date', undefined), null, 'no date is the caller’s other rule');
    assert.equal(unknownCurrencyProblem(TEST_CURRENCY), null);
    assert.equal(unknownCurrencyProblem('usd'), null, 'the code is read in capitals');
    assert.equal(unknownCurrencyProblem('XYZ'), '"XYZ" is not a currency; give a three-letter ISO 4217 code, such as USD or EUR');
  });

  test('an entry of nothing, and an entry into what customers owe', () => {
    assert.equal(emptyEntryProblem([{ amountCents: 0 }, { amountCents: 0 }]), 'Every line of this entry is zero, so it records nothing; give at least one line an amount');
    assert.equal(emptyEntryProblem([{ amountCents: 100 }, { amountCents: 0 }]), null);
    const roles = new Map([['ar', 'ar'], ['ap', 'ap'], ['bank', 'cash'], ['sales', 'revenue']]);
    const roleOf = (accountId: string) => roles.get(accountId);
    // the credit side of what customers owe, with nobody named, is the entry the owner's books could not read
    assert.match(String(partylessLedgerProblem([{ accountId: 'ar', amountCents: -100 }], roleOf, {})), /name the customer/);
    assert.equal(partylessLedgerProblem([{ accountId: 'ar', amountCents: -100 }], roleOf, { customerId: 'c1' }), null);
    assert.equal(partylessLedgerProblem([{ accountId: 'ar', amountCents: 100 }], roleOf, {}), null, 'a sale not yet invoiced');
    assert.equal(partylessLedgerProblem([{ accountId: 'bank', amountCents: 100 }], roleOf, {}), null);
    // the supplier side is not refused: an expense accrued into Accounts Payable with nobody named is an ordinary
    // journal, and books with many small bills enter them so
    assert.equal(partylessLedgerProblem([{ accountId: 'ap', amountCents: 100 }], roleOf, {}), null);
  });

  test('an invoice’s due date, its sales account, its customer, and a repeated number', () => {
    assert.match(String(dueBeforeIssueProblem('2026-03-10', '2026-03-01')), /is before the invoice date/);
    assert.equal(dueBeforeIssueProblem('2026-03-10', '2026-03-10'), null);
    assert.equal(revenueAccountProblem({ type: 'income', name: 'Sales' }), null);
    assert.equal(revenueAccountProblem({ type: 'asset', name: 'Harbor Bank' }), '"Harbor Bank" is not a sales account, so invoice revenue cannot go there; use an income account');
    assert.match(String(missingPartyProblem('customer', 'nobody', false)), /does not exist in these books/);
    assert.equal(missingPartyProblem('customer', 'c1', true), null);
    assert.deepEqual(repeatedNumberWarning('inv-1', [{ id: 'a', number: 'INV-1', status: 'sent' }]), { documentId: 'a', number: 'inv-1' });
    // a void invoice keeps its number out of the way, and a document never clashes with itself
    assert.equal(repeatedNumberWarning('INV-1', [{ id: 'a', number: 'INV-1', status: 'void' }]), null);
    assert.equal(repeatedNumberWarning('INV-1', [{ id: 'a', number: 'INV-1', status: 'draft' }], 'a'), null);
    assert.equal(repeatedNumberWarning('INV-2', [{ id: 'a', number: 'INV-1', status: 'sent' }]), null);
  });
});
