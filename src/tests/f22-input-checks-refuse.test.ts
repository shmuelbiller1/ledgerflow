/**
 * F-22: one shared input-check layer refuses impossible or dangerous input before anything is saved, on every
 * door. These planted books (Cedar Quill Studio, neutral names) cover each rule, all bad rows at once with
 * nothing imported, each way in, and a party from another workspace.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { billCreateCommand, invoiceCreateCommand } from '../server/commands/documents';
import { journalCreateCommand } from '../server/commands/ledger';
import { ledgerBulkCommand } from '../server/commands/ledgerBulk';
import { documentPostCommand } from '../server/commands/documentPost';
import { paymentReceiveCommand } from '../server/commands/payments';
import { workspaceImportRecordsCommand } from '../server/commands/workspaceAdmin';
import { TransactionValidator } from '../kernel/validation/TransactionValidator';
import { prepareImport } from '../lib/recordImport';
import { dateInSaneRangeProblem, paymentBeforeDocumentDateProblem } from '../areas/accounting/domain/inputChecks';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { serverAnswer, serverAnswersReady } from '../locales/serverAnswer';
import { serverAnswerRows } from '../locales/serverAnswerMatch';
import { setChosenLanguage } from '../locales/table';

const OWNER = 'owner-1';
const WS = 'ws-f22-cedar';
const OTHER = 'ws-f22-maple';
const id = (name: string) => `${WS}_${name}`;

const COMMANDS: AnyCommandDefinition[] = [
  journalCreateCommand, ledgerBulkCommand, invoiceCreateCommand, billCreateCommand,
  documentPostCommand, paymentReceiveCommand, workspaceImportRecordsCommand,
];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Cedar Quill Studio', currency: TEST_CURRENCY, timezone: 'UTC',
    members: [OWNER], roles: { [OWNER]: 'owner' },
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), revenue: id('sales'), tax: id('tax-payable') },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    { id: id('tax-payable'), name: 'Sales Tax Payable', type: 'liability', category: 'Tax', code: '2200' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Juniper Lane' });
  db.seed(`customers/${id('c-other')}`, { workspaceId: OTHER, uid: OWNER, name: 'Maple Grove' });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Linden Paper' });
  db.seed(`vendors/${id('v-other')}`, { workspaceId: OTHER, uid: OWNER, name: 'Birch Supply' });
  db.seed(`inventory/${id('item-1')}`, { workspaceId: WS, uid: OWNER, name: 'Sketch Pad' });
  db.seed(`taxRates/${id('tax-1')}`, { workspaceId: WS, uid: OWNER, name: 'VAT', rate: 10 });
  db.seed(`invoices/${id('inv-1')}`, {
    id: id('inv-1'), workspaceId: WS, uid: OWNER, number: 'INV-1', customerId: id('c1'), customerName: 'Juniper Lane',
    date: '2026-03-10', dueDate: '2026-04-10', status: 'sent', currency: TEST_CURRENCY,
    amountCents: 10000, amountPaidCents: 0, items: [{ id: 'l1', description: 'Design', amountCents: 10000 }],
  });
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
  const body = await answer.json() as { message?: string; code?: string; details?: unknown };
  return { status: answer.status, message: String(body.message || ''), code: String(body.code || ''), details: body.details };
};

describe('F-22 shared input checks refuse bad input before save', () => {
  test('calendar-impossible date and out-of-range dates are refused', async () => {
    const h = await harness();
    const impossible = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2026-02-30' },
    )));
    assert.equal(impossible.status, 400, impossible.message);
    assert.match(impossible.message, /not a day on the calendar/);

    const before1900 = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '1899-12-31' },
    )));
    assert.equal(before1900.status, 400, before1900.message);
    assert.match(before1900.message, /before 1900/);

    const tooFar = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { date: '2099-01-01' },
    )));
    assert.equal(tooFar.status, 400, tooFar.message);
    assert.match(tooFar.message, /more than 10 years in the future/);
    assert.equal(h.db.entries('transactions').length, 0, 'nothing was saved');
  });

  test('a currency that is not real and a currency that does not match single-currency books are refused', async () => {
    const h = await harness();
    const fake = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }], { currency: 'XYZ' },
    )));
    assert.equal(fake.status, 400, fake.message);
    assert.match(fake.message, /not a currency/);

    const foreign = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
      { currency: TEST_CURRENCY === 'USD' ? 'EUR' : 'USD' },
    )));
    assert.equal(foreign.status, 400, foreign.message);
    assert.match(foreign.message, /does not match the books' currency/);
    assert.equal(h.db.entries('transactions').length, 0);
  });

  test('an invoice or bill due date before its own date is refused', async () => {
    const h = await harness();
    const invoiceDue = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ dueDate: '2026-03-01' }) }));
    assert.equal(invoiceDue.status, 400, invoiceDue.message);
    assert.match(invoiceDue.message, /before the invoice date/);

    const billDue = await say(await h.run(OWNER, 'bill.create', { bill: bill({ dueDate: '2026-03-01' }) }));
    assert.equal(billDue.status, 400, billDue.message);
    assert.match(billDue.message, /before the bill date/);
    assert.equal(h.db.entries('invoices').filter(row => row.id !== id('inv-1')).length, 0);
    assert.equal(h.db.entries('bills').length, 0);
  });

  test('a payment date before its invoice date is refused and nothing is written', async () => {
    const h = await harness();
    const before = await say(await h.run(OWNER, 'payment.receive', {
      amountCents: 1000, paymentDate: '2026-03-09', cashAccountId: id('bank'), customerId: id('c1'),
      allocations: [{ documentId: id('inv-1'), documentType: 'invoice', amountCents: 1000 }],
    }));
    assert.equal(before.status, 409, before.message);
    assert.match(before.message, /The payment date 2026-03-09 is before INV-1's date 2026-03-10/);
    assert.equal(h.db.entries('payments').length, 0);
    assert.equal(h.db.entries('transactions').length, 0);
    // the pure rule also knows the bill wording
    assert.match(String(paymentBeforeDocumentDateProblem('2026-03-09', 'bill', '2026-03-10', 'BILL-9')), /before BILL-9's date/);
  });

  test('an all-zero entry, an unnecessary zero line, and the tax zero line exception', async () => {
    const h = await harness();
    const empty = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 0 }, { accountId: id('sales'), amountCents: 0 }],
    )));
    assert.equal(empty.status, 400, empty.message);
    assert.match(empty.message, /Every line of this entry is zero/);

    const unnecessary = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }, { accountId: id('rent'), amountCents: 0 }],
    )));
    assert.equal(unnecessary.status, 400, unnecessary.message);
    assert.match(unnecessary.message, /Line 3 has a zero amount and is not needed for tax/);

    const taxZero = await h.run(OWNER, 'journal.create', journal([
      { accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 },
      { accountId: id('tax-payable'), amountCents: 0, taxCodeId: id('tax-1') },
    ]));
    assert.equal(taxZero.status, 200, JSON.stringify(await taxZero.clone().json()));
  });

  test('revenue on a bank account and a bank line on a sales document are refused', async () => {
    const h = await harness();
    const revenueOnBank = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', quantity: 1, amountCents: 10000, accountId: id('bank') }] }),
    }));
    assert.equal(revenueOnBank.status, 400, revenueOnBank.message);
    assert.match(revenueOnBank.message, /not a sales account/);

    const salesBankLine = await say(await h.run(OWNER, 'document.post', {
      collection: 'creditNotes', action: 'create', docId: id('cn-bank'),
      data: {
        number: 'CN-1', customerId: id('c1'), invoiceId: id('inv-1'), date: '2026-03-11', status: 'open',
        currency: TEST_CURRENCY, amountCents: 1000, lines: [{ description: 'Refund', amountCents: 1000, accountId: id('bank') }],
      },
    }));
    assert.equal(salesBankLine.status, 400, salesBankLine.message);
    assert.match(salesBankLine.message, /bank, cash or card account/);
    assert.equal(h.db.read(`invoices/${id('cn-bank')}`), undefined);
  });

  test('a receivable or payable line with no customer or vendor is refused', async () => {
    const h = await harness();
    const receivable = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ar'), amountCents: -100 }, { accountId: id('bank'), amountCents: 100 }],
    )));
    assert.equal(receivable.status, 400, receivable.message);
    assert.match(receivable.message, /name the customer it belongs to/);

    const payable = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ap'), amountCents: -100 }, { accountId: id('rent'), amountCents: 100 }],
    )));
    assert.equal(payable.status, 400, payable.message);
    assert.match(payable.message, /name the vendor it belongs to/);
    assert.equal(h.db.entries('transactions').length, 0);
  });

  test('a party, account, item or tax code that is missing or belongs to another workspace is refused', async () => {
    const h = await harness();
    const missingCustomer = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: id('nobody') }) }));
    assert.equal(missingCustomer.status, 400, missingCustomer.message);
    assert.match(missingCustomer.message, /That customer does not exist in these books/);

    const foreignCustomer = await say(await h.run(OWNER, 'invoice.create', { invoice: invoice({ customerId: id('c-other') }) }));
    assert.equal(foreignCustomer.status, 403, foreignCustomer.message);
    assert.match(foreignCustomer.message, /does not exist in these books/);

    const foreignVendor = await say(await h.run(OWNER, 'bill.create', { bill: bill({ vendorId: id('v-other') }) }));
    assert.equal(foreignVendor.status, 403, foreignVendor.message);

    const missingAccount = await say(await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('ghost-account'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    )));
    assert.equal(missingAccount.status, 400, missingAccount.message);
    assert.match(missingAccount.message, /does not exist or does not belong/);

    const missingItem = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', amountCents: 10000, itemId: id('no-such-item') }] }),
    }));
    assert.equal(missingItem.status, 400, missingItem.message);
    assert.match(missingItem.message, /item .*does not exist in this workspace/);

    const foreignItem = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', amountCents: 10000, itemId: id('item-other') }] }),
    }));
    assert.equal(foreignItem.status, 400, foreignItem.message); // no item in another workspace is seeded here, so it is missing
    h.db.seed(`inventory/${id('item-other')}`, { workspaceId: OTHER, uid: OWNER, name: 'Foreign Sketch Pad' });
    const foreignItem2 = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', amountCents: 10000, itemId: id('item-other') }] }),
    }));
    assert.equal(foreignItem2.status, 403, foreignItem2.message);
    assert.match(foreignItem2.message, /belongs to another workspace/);

    const missingTax = await say(await h.run(OWNER, 'invoice.create', {
      invoice: invoice({ lines: [{ description: 'Work', amountCents: 10000, taxCodeId: id('no-such-tax') }] }),
    }));
    assert.equal(missingTax.status, 400, missingTax.message);
    assert.match(missingTax.message, /tax code .*does not exist in this workspace/);
    assert.equal(h.db.entries('transactions').length, 0);
  });

  test('good data still saves on the same rules', async () => {
    const h = await harness();
    const goodJournal = await h.run(OWNER, 'journal.create', journal(
      [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    ));
    assert.equal(goodJournal.status, 200, JSON.stringify(await goodJournal.clone().json()));
    const goodInvoice = await h.run(OWNER, 'invoice.create', { invoice: invoice({ status: 'sent' }) });
    assert.equal(goodInvoice.status, 200, JSON.stringify(await goodInvoice.clone().json()));
    const goodBill = await h.run(OWNER, 'bill.create', { bill: bill({ status: 'pending' }) });
    assert.equal(goodBill.status, 200, JSON.stringify(await goodBill.clone().json()));
    assert.ok(h.db.entries('transactions').length >= 1, 'the good journal saved');
    assert.ok(h.db.entries('transactions').some(row => row.data.metadata && typeof row.data.metadata === 'object'), 'posting entries saved too');
    assert.equal(h.db.entries('invoices').length, 2, 'seed invoice and new invoice');
    assert.equal(h.db.entries('bills').length, 1);
  });

  test('bulk reports every bad row at once and imports nothing, including the good row', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.bulk', {
      transactions: [
        { workspaceId: WS, date: '2026-02-30', currency: TEST_CURRENCY, lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }] },
        { workspaceId: WS, date: '2026-03-10', currency: 'XYZ', lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }] },
        { workspaceId: WS, date: '2026-03-10', currency: TEST_CURRENCY, lines: [{ accountId: id('bank'), amountCents: 200 }, { accountId: id('sales'), amountCents: -200 }] },
      ],
    });
    const refused = await say(answer);
    assert.equal(refused.status, 400, refused.message);
    assert.match(refused.message, /Entry 1 of 3:/);
    assert.match(refused.message, /not a day on the calendar/);
    assert.match(refused.message, /Entry 2 of 3:/);
    assert.match(refused.message, /not a currency/);
    assert.match(refused.message, /Nothing was imported/);
    const issues = (refused.details as { issues?: Array<{ row: number }> }).issues || [];
    assert.deepEqual(issues.map(issue => issue.row), [1, 2], 'both bad rows are named, not only the first');
    assert.equal(h.db.entries('transactions').length, 0, 'the good row was not imported either');
  });

  test('the importer reports every bad row at once and saves nothing', async () => {
    const h = await harness();
    const pure = prepareImport('customers', [
      { name: 'Alder Works', currency: 'XYZ' },
      { name: 'Briar Works', currency: 'ZZZ' },
      { name: 'Cedar Works', currency: 'USD' },
    ]);
    assert.deepEqual(pure.errors.map(error => [error.row, error.field]), [[2, 'currency'], [3, 'currency']]);
    assert.match(pure.errors[0].message, /not a currency/);

    const imported = await say(await h.run(OWNER, 'workspace.importrecords', {
      kind: 'customers',
      rows: [{ name: 'Alder Works', currency: 'XYZ' }, { name: 'Briar Works', currency: 'ZZZ' }, { name: 'Cedar Works' }],
    }));
    assert.equal(imported.status, 400, imported.message);
    assert.deepEqual((imported.details as Array<{ row: number }>).map(error => error.row), [2, 3]);
    assert.equal(h.db.entries('customers').filter(row => String(row.data.workspaceId) === WS).length, 1, 'only the seeded customer remains');

    const mismatch = await say(await h.run(OWNER, 'workspace.importrecords', {
      kind: 'customers',
      rows: [{ name: 'Alder Works', currency: TEST_CURRENCY === 'USD' ? 'EUR' : 'USD' }, { name: 'Briar Works', currency: 'GBP' }],
    }));
    assert.equal(mismatch.status, 400, mismatch.message);
    assert.deepEqual((mismatch.details as Array<{ row: number }>).map(error => error.row), [2, 3]);
    assert.equal(h.db.entries('customers').filter(row => String(row.data.workspaceId) === WS).length, 1);

    const badOpening = await say(await h.run(OWNER, 'workspace.importrecords', {
      kind: 'items', rows: [{ name: 'Sketch Pad', quantityAtHand: '1', unitCostCents: '2' }], openingDate: '2026-02-30',
    }));
    assert.equal(badOpening.status, 400, badOpening.message);
    assert.match(badOpening.message, /not a day on the calendar/);
  });

  test('each way in is refused: command, post route, bulk, importer, and the ledger core REST/batch calls', async () => {
    const h = await harness();
    const baseTransaction = {
      workspaceId: WS, date: '2026-03-10', description: 'Shared core', currency: TEST_CURRENCY, exchangeRate: 1,
      totalAmountCents: 100, status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
    };
    assert.equal((await say(await h.run(OWNER, 'journal.create', journal(baseTransaction.lines, { date: '2026-02-30' })))).status, 400, 'command');
    assert.equal((await say(await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('post-bad'),
      data: { customerId: id('c1'), number: 'INV-BAD', date: '2026-03-10', dueDate: '2026-03-01', amountCents: 1000, currency: TEST_CURRENCY, status: 'draft' },
    }))).status, 400, 'form post route');
    assert.equal((await say(await h.run(OWNER, 'journal.bulk', { transactions: [{ ...baseTransaction, date: '2026-02-30' }] }))).status, 400, 'bulk');
    assert.equal((await say(await h.run(OWNER, 'workspace.importrecords', { kind: 'customers', rows: [{ name: 'Nora', currency: 'XYZ' }] }))).status, 400, 'importer');

    // The ledger core behind POST /api/v1/transactions and /batch-create and the connector path also refuses.
    await assert.rejects(
      () => TransactionValidator.validateAndPrepare({ ...baseTransaction, date: '2026-02-30', type: 'journal', id: id('rest-bad') } as never, {
        workspaceId: WS, user: { uid: OWNER }, wsData: h.db.read(`workspaces/${WS}`) as never, db: h.db as never,
      }),
      /not a day on the calendar/,
    );
    assert.equal(h.db.read(`transactions/${id('rest-bad')}`), undefined);
    assert.equal(h.db.entries('transactions').length, 0);
  });

  test('F-22 answers reach Hebrew and Spanish through the normal answer path', async () => {
    setChosenLanguage('he');
    await serverAnswersReady();
    await serverAnswerRows('he');
    assert.match(serverAnswer('Line 1 is on Accounts Payable, so name the vendor it belongs to'), /[\u05d0-\u05ea]/);
    assert.match(serverAnswer('date "2026-02-30" is not a day on the calendar; give the day as YYYY-MM-DD'), /[\u05d0-\u05ea]/);
    assert.match(serverAnswer('Currency EUR does not match the books\' currency USD; choose USD or set the exchange rate for EUR'), /[\u05d0-\u05ea]/);
    setChosenLanguage('es');
    await serverAnswerRows('es');
    assert.match(serverAnswer('Nothing was imported. Fix or drop these 2 rows: Entry 1 of 3: bad date; Entry 2 of 3: bad currency'), /No se importó nada/);
    assert.match(serverAnswer('Line 3 has a zero amount and is not needed for tax; remove it or give it an amount'), /La línea 3 tiene importe cero/);
    setChosenLanguage('en');
  });

  test('the shared date rules allow past dates and refuse impossible or out-of-range days', () => {
    assert.equal(dateInSaneRangeProblem('date', '1950-06-15'), null);
    assert.equal(dateInSaneRangeProblem('date', '2026-02-30'), 'date "2026-02-30" is not a day on the calendar; give the day as YYYY-MM-DD');
    assert.match(String(dateInSaneRangeProblem('date', '1899-12-31')), /before 1900/);
    assert.match(String(dateInSaneRangeProblem('date', '2099-01-01')), /more than 10 years in the future/);
  });
});
