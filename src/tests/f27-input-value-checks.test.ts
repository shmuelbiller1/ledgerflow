/**
 * F-27: impossible input is refused with one stable code and one plain sentence from every door.
 * Each of the seven checks has a refusal and a good record that still saves.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { billCreateCommand, invoiceCreateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { journalCreateCommand } from '../server/commands/ledger';
import { documentPostCommand } from '../server/commands/documentPost';
import { paymentReceiveCommand } from '../server/commands/payments';
import { prepareDraftStep } from '../server/commands/sandboxStepCommands';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { serverAnswerIn } from '../server/services/serverAnswers';
import { describeRefusalCode, loadRefusalWords } from '../lib/refusalCodes';
import { INPUT_CHECK_CODES, type InputCheckCode } from '../areas/accounting/domain/entryInputGuards';

const OWNER = 'owner-1';
const WS = 'ws-f27-books';
const id = (name: string) => `${WS}_${name}`;

const COMMANDS: AnyCommandDefinition[] = [
  invoiceCreateCommand, invoiceUpdateCommand, billCreateCommand, journalCreateCommand,
  documentPostCommand, paymentReceiveCommand,
];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Juniper Books', currency: TEST_CURRENCY, timezone: 'UTC',
    members: [OWNER], roles: { [OWNER]: 'owner' },
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), revenue: id('sales') },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Juniper Lane' });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Linden Paper' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), number: 'INV-100', date: '2026-03-10', dueDate: '2026-04-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
  ...extra,
});

const bill = (extra: Record<string, unknown> = {}) => ({
  vendorId: id('v1'), vendorName: 'Linden Paper', number: 'BILL-100', date: '2026-03-10', dueDate: '2026-04-10',
  amountCents: 5000, currency: TEST_CURRENCY, status: 'draft',
  items: [{ description: 'Paper', amountCents: 5000, accountId: id('rent') }],
  ...extra,
});

const journal = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  transaction: {
    workspaceId: WS, date: '2026-03-10', description: 'Journal entry', currency: TEST_CURRENCY,
    totalAmountCents: Math.max(...lines.map(line => Math.abs(Number(line.amountCents) || 0))),
    status: 'completed', type: 'journal', lines, ...extra,
  },
});

const say = async (answer: Response) => {
  const body = await answer.json() as { message?: string; code?: string; error?: string };
  return { status: answer.status, message: String(body.message || body.error || ''), code: String(body.code || '') };
};

describe('F-27 input value checks', () => {
  test('an impossible date is refused, and a real day still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2026-02-31' },
    )));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.invalidDate);
    assert.match(refused.message, /2026-02-31.* is not a day on the calendar/);

    const onInvoice = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ date: '2026-02-31' }) }));
    assert.equal(onInvoice.code, INPUT_CHECK_CODES.invalidDate, 'the invoice door returns the same code');

    const good = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2026-02-28' },
    )));
    assert.equal(good.status, 200, good.message);
  });

  test('an unknown currency is refused, and a real currency still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { currency: 'XYZ' },
    )));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.unknownCurrency);
    assert.match(refused.message, /"XYZ" is not a currency/);

    const onInvoice = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ currency: 'XYZ' }) }));
    assert.equal(onInvoice.code, INPUT_CHECK_CODES.unknownCurrency);

    const good = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice() }));
    assert.equal(good.status, 200, good.message);
  });

  test('a due date before the invoice date is refused, and a due date on the invoice day still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-01' }) }));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.dueBeforeInvoiceDate);
    assert.match(refused.message, /before the invoice date 2026-03-10/);

    const onBill = await say(await h.run(OWNER, 'bill.create', { bill: bill({ dueDate: '2026-03-01' }) }));
    assert.equal(onBill.code, INPUT_CHECK_CODES.dueBeforeInvoiceDate, 'a bill follows the same due-date rule');

    const good = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-10' }) }));
    assert.equal(good.status, 200, good.message);
  });

  test('a journal entry with every line zero is refused, and an entry with an amount still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 0 }, { accountId: id('sales'), amountCents: 0 }],
    )));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.emptyJournalEntry);
    assert.match(refused.message, /Every line of this entry is zero/);

    const good = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('rent'), amountCents: 250 }, { accountId: id('bank'), amountCents: -250 }],
    )));
    assert.equal(good.status, 200, good.message);
  });

  test('revenue posted to a bank account is refused, and revenue on an income account still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('bank') }] }),
    }));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.revenueAccountInvalid);
    assert.match(refused.message, /"Harbor Bank" is not a sales account/);

    const good = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }] }),
    }));
    assert.equal(good.status, 200, good.message);
  });

  test('a receivable with no customer is refused, and the same entry with a customer still saves', async () => {
    const h = await harness();
    const refused = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }],
    )));
    assert.equal(refused.status, 400, refused.message);
    assert.equal(refused.code, INPUT_CHECK_CODES.customerRequired);
    assert.match(refused.message, /name the customer/);

    const good = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }],
      { metadata: { customerId: id('c1') } },
    )));
    assert.equal(good.status, 200, good.message);

    const plain = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }],
      { type: undefined },
    )));
    assert.equal(plain.status, 200, plain.message);
  });

  test('an invoice with a customer name and no saved customer saves, stays editable and can change status', async () => {
    const h = await harness();
    const invoiceWithName = { ...invoice({ number: 'INV-NAME', status: 'draft' }), customerName: 'Old Books Customer' } as Record<string, unknown>;
    delete invoiceWithName.customerId;
    const created = await h.run(OWNER, 'invoice.create', { invoice: invoiceWithName });
    assert.equal(created.status, 200, JSON.stringify(await created.clone().json()));
    const id = String(((await created.json()) as { data?: { documentId?: string } }).data?.documentId);

    // A later status change and an edit must both still save.
    const issued = await h.run(OWNER, 'invoice.update', { id, data: { status: 'sent' } });
    assert.equal(issued.status, 200, JSON.stringify(await issued.clone().json()));
    const edited = await h.run(OWNER, 'invoice.update', { id, data: { notes: 'still editable' } });
    assert.equal(edited.status, 200, JSON.stringify(await edited.clone().json()));

    // The same customer name through the post door also saves.
    const posted = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'update', docId: id, data: { customerName: 'Old Books Customer', notes: 'posted edit' },
    });
    assert.equal(posted.status, 200, JSON.stringify(await posted.clone().json()));
  });

  test('a customer, vendor or account that does not exist in these books is refused, and real ones still save', async () => {
    const h = await harness();
    const missingCustomer = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: 'nobody' }) }));
    assert.equal(missingCustomer.status, 400, missingCustomer.message);
    assert.equal(missingCustomer.code, INPUT_CHECK_CODES.partyNotFound);
    assert.match(missingCustomer.message, /That customer does not exist in these books \(nobody\)/);

    const missingVendor = await say(await h.run(OWNER, 'bill.create', { bill: bill({ vendorId: 'nobody' }) }));
    assert.equal(missingVendor.code, INPUT_CHECK_CODES.partyNotFound);
    assert.match(missingVendor.message, /That supplier does not exist in these books \(nobody\)/);

    const missingAccount = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: 'ghost-account', amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    )));
    assert.equal(missingAccount.code, 'INVALID_INPUT');
    assert.match(missingAccount.message, /does not exist in these books \(ghost-account\)/);

    const goodInvoice = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice() }));
    assert.equal(goodInvoice.status, 200, goodInvoice.message);
    const goodBill = await say(await h.run(OWNER, 'bill.create', { bill: bill() }));
    assert.equal(goodBill.status, 200, goodBill.message);
    const goodJournal = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('rent'), amountCents: 100 }, { accountId: id('bank'), amountCents: -100 }],
    )));
    assert.equal(goodJournal.status, 200, goodJournal.message);
  });

  test('a draft being filled in and a document being voided are not refused', async () => {
    const h = await harness();
    const draftEntry = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 0 }, { accountId: id('sales'), amountCents: 0 }],
      { status: 'draft' },
    )));
    assert.equal(draftEntry.status, 200, draftEntry.message);

    h.db.seed(`invoices/${id('old-invoice')}`, {
      id: id('old-invoice'), workspaceId: WS, uid: OWNER, customerId: id('c1'), number: 'INV-OLD',
      date: '2026-03-10', dueDate: '2026-03-01', amountCents: 1000, currency: TEST_CURRENCY,
      status: 'sent', lines: [{ description: 'Old work', amountCents: 1000, accountId: id('sales') }],
    });
    const voided = await say(await h.run(OWNER, 'invoice.update', { id: id('old-invoice'), data: { status: 'void' } }));
    assert.equal(voided.status, 200, voided.message);
  });

  test('the same code and sentence reach the post door, Flo and the other languages', async () => {
    const h = await harness();
    const posted = await say(await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('posted-bad'),
      data: { customerId: id('c1'), number: 'INV-10', date: '2026-03-10', dueDate: '2026-03-01', status: 'draft', amountCents: 5000, currency: TEST_CURRENCY },
    }));
    assert.equal(posted.code, INPUT_CHECK_CODES.dueBeforeInvoiceDate, posted.message);

    const payment = await say(await h.run(OWNER, 'payment.receive', {
      amountCents: 1000, paymentDate: '2026-03-10', cashAccountId: id('bank'), customerId: 'nobody',
    }));
    assert.equal(payment.code, INPUT_CHECK_CODES.partyNotFound, payment.message);

    const badPaymentDate = await say(await h.run(OWNER, 'payment.receive', {
      amountCents: 1000, paymentDate: '2026-02-30', cashAccountId: id('bank'), customerId: id('c1'),
    }));
    assert.equal(badPaymentDate.code, INPUT_CHECK_CODES.invalidDate, badPaymentDate.message);

    const unverified = await say(await h.run(OWNER, 'bill.create', {
      bill: bill({ vendorId: 'unverified:pool-limit-app:pool-inv-0' }),
    }));
    assert.equal(unverified.status, 200, unverified.message);

    h.db.seed(`invoices/${id('placeholder-draft')}`, {
      id: id('placeholder-draft'), workspaceId: WS, uid: OWNER, customerId: 'new-123', number: 'INV-NEW',
      date: '2026-03-10', dueDate: '2026-04-10', amountCents: 1000, currency: TEST_CURRENCY,
      status: 'draft', lines: [{ description: 'Work', amountCents: 1000, accountId: id('sales') }],
    });
    const issued = await say(await h.run(OWNER, 'invoice.update', { id: id('placeholder-draft'), data: { status: 'sent' } }));
    assert.equal(issued.code, INPUT_CHECK_CODES.customerRequired, issued.message);

    const db = new MemoryDb();
    (db as unknown as { sandboxId?: string }).sandboxId = 'sbx-f27';
    seed(db);
    const actor = { user: { uid: OWNER, email: 'owner@example.test', aal: 'aal2' as const }, workspaceId: WS, workspace: db.read(`workspaces/${WS}`)! };
    await assert.rejects(
      () => db.runTransaction(tx => prepareDraftStep(actor as never, db as never, tx as never, journalCreateCommand, journal(
        [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2026-02-31' },
      ))),
      (error: unknown) => error instanceof CommandRefusal && error.code === INPUT_CHECK_CODES.invalidDate,
      'Flo proposed drafts ask the same checks',
    );
    const drafted = await db.runTransaction(tx => prepareDraftStep(actor as never, db as never, tx as never, journalCreateCommand, journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    )));
    assert.ok(drafted.preview.title.length > 0, 'a good Flo draft is still prepared');

    const samples: Array<[InputCheckCode, string]> = [
      [INPUT_CHECK_CODES.invalidDate, 'date "2026-02-31" is not a day on the calendar; give the day as YYYY-MM-DD'],
      [INPUT_CHECK_CODES.unknownCurrency, '"XYZ" is not a currency; give a three-letter ISO 4217 code, such as USD or EUR'],
      [INPUT_CHECK_CODES.dueBeforeInvoiceDate, 'The due date 2026-03-01 is before the invoice date 2026-03-10; a due date is on or after the day the invoice is issued'],
      [INPUT_CHECK_CODES.emptyJournalEntry, 'Every line of this entry is zero, so it records nothing; give at least one line an amount'],
      [INPUT_CHECK_CODES.revenueAccountInvalid, '"Harbor Bank" is not a sales account, so invoice revenue cannot go there; use an income account'],
      [INPUT_CHECK_CODES.customerRequired, 'This entry takes money off what customers owe, so name the customer it belongs to'],
      [INPUT_CHECK_CODES.partyNotFound, 'That customer does not exist in these books (nobody); choose one from the customer list'],
    ];
    await loadRefusalWords();
    for (const [code, english] of samples) {
      assert.notEqual(serverAnswerIn(english, 'he'), english, `${code}: Hebrew answer`);
      assert.notEqual(serverAnswerIn(english, 'es'), english, `${code}: Spanish answer`);
      const words = (locale: 'en' | 'he' | 'es') => {
        const wordsForCode = describeRefusalCode(code, english, locale)!;
        return wordsForCode.title + wordsForCode.remedy;
      };
      assert.match(words('he'), /[\u05d0-\u05ea]/, `${code}: Hebrew code words`);
      assert.notEqual(words('es'), words('en'), `${code}: Spanish code words`);
    }
  });

  test('issuing a draft with a placeholder customer through document.post is refused', async () => {
    const h = await harness();
    h.db.seed(`invoices/${id('placeholder-post')}`, {
      id: id('placeholder-post'), workspaceId: WS, uid: OWNER, customerId: 'new-123', number: 'INV-NEW2',
      date: '2026-03-10', dueDate: '2026-04-10', amountCents: 1000, currency: TEST_CURRENCY,
      status: 'draft', lines: [{ description: 'Work', amountCents: 1000, accountId: id('sales') }],
    });
    const answer = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'update', docId: id('placeholder-post'), data: { status: 'sent' },
    });
    const body = await answer.json() as { message?: string; code?: string };
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(body.code, INPUT_CHECK_CODES.customerRequired);
  });

  test('a foreign stored document is refused without revealing its values', async () => {
    const h = await harness();
    h.db.seed('invoices/foreign-invoice', {
      id: 'foreign-invoice', workspaceId: 'other-books', customerId: 'other-customer', number: 'FOREIGN-1',
      date: '2026-01-01', dueDate: '2099-12-31', amountCents: 5000, currency: TEST_CURRENCY,
      status: 'sent', lines: [{ description: 'Foreign secret', amountCents: 5000, accountId: 'other-sales' }],
    });
    const answer = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'update', docId: 'foreign-invoice', data: { date: '2026-03-10' },
    });
    const body = await answer.json() as Record<string, unknown>;
    assert.equal(answer.status, 403);
    const text = JSON.stringify(body);
    assert.equal(text.includes('2099-12-31'), false);
    assert.equal(text.includes('FOREIGN-1'), false);
    assert.equal(text.includes('Foreign secret'), false);
  });
});
