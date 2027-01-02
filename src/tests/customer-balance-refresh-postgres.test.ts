/**
 * AI #3 / Shmuel's reproduced case: a $100 invoice, $30 received and a $20 credit leave the stored
 * customers.balanceCents at $50.00. The flow is checked through the legacy API and through commands,
 * then undone by reversing the payment; the credit remains. Also covered: an old invoice record with
 * a stale stored balance, a JPY book, and two concurrent payments for one customer.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

let sent = 0;
async function api(app: Companies, method: string, path: string, body?: Row, token = app.token): Promise<Row> {
  const answer = await callApi(app.base, method, path, {
    token,
    ...(body === undefined ? {} : { body }),
    headers: { 'Idempotency-Key': randomUUID(), 'X-Forwarded-For': `10.9.${sent >> 8 & 255}.${sent++ & 255}` },
  });
  assert.ok(answer.status < 300, `${method} ${path} answered ${answer.status}: ${JSON.stringify(answer.json)}`);
  return answer.json as Row;
}

async function storedBalance(c: Company): Promise<number> {
  const rows = await c.rows('customers');
  assert.equal(rows.length, 1, 'one customer row');
  return Number(rows[0].balanceCents) || 0;
}

function invoiceData(c: Company, customerId: string, customerName: string, number: string, date: string, amountCents: number, more: Row = {}): Row {
  return {
    number, customerId, customerName, date, dueDate: `${date.slice(0, 8)}28`, status: 'sent',
    currency: more.currency ?? 'USD', amountCents,
    items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: amountCents, amountCents, accountId: c.account('4000') }],
    ...more,
  };
}

async function withApp(label: string, run: (app: Companies) => Promise<void>): Promise<void> {
  const app = await startCompanies(label);
  try { await run(app); } finally { await app.stop(); }
}

describe('stored customer balance after money moves', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('through the API: $100 invoice, $30 payment, $20 credit, $50 saved; void payment restores the $100 invoice and keeps the credit', { timeout: 120_000 }, () => withApp('customer-balance-api', async app => {
    const c = await app.company({ name: 'Bright Side Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Bright Side Co' }]);
    const customerId = await c.idOf('customers', 'Bright Side Co');
    const invoiceId = `${c.id}_INV-1`;

    await api(app, 'POST', `/api/v1/documents/invoices/${invoiceId}/post`, {
      workspaceId: c.id, action: 'create', data: invoiceData(c, customerId, 'Bright Side Co', 'INV-1', '2026-01-10', 10_000),
    });
    assert.equal(await storedBalance(c), 10_000, 'invoice saved the $100.00 balance');

    const received = await api(app, 'POST', '/api/v1/payments', {
      workspaceId: c.id, amountCents: 3_000, paymentDate: '2026-12-20', cashAccountId: c.account('1010'),
      paymentMethod: 'bank_transfer', customerId, entityName: 'Bright Side Co',
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 3_000 }],
    });
    const paymentId = String(received.data?.paymentId ?? received.paymentId ?? '');
    assert.ok(paymentId, `payment answer names it: ${JSON.stringify(received)}`);
    assert.equal(await storedBalance(c), 7_000, 'the $30.00 payment moved the saved balance');

    const creditId = `${c.id}_CN-1`;
    await api(app, 'POST', `/api/v1/documents/creditNotes/${creditId}/post`, {
      workspaceId: c.id, action: 'create',
      data: {
        number: 'CN-1', customerId, customerName: 'Bright Side Co', date: '2026-12-21', status: 'open', currency: 'USD',
        amountCents: 2_000, reason: 'Returned goods',
        items: [{ id: 'l1', description: 'Returned goods', quantity: 1, rateCents: 2_000, amountCents: 2_000, accountId: c.account('4000') }],
      },
    });
    assert.equal(await storedBalance(c), 5_000, 'the $20.00 credit left the saved balance at $50.00');
    assert.equal((await c.run('customer.balance', { id: customerId })).balanceCents, 5_000, 'the command agrees');

    await api(app, 'POST', `/api/v1/payments/${paymentId}/void`, { workspaceId: c.id, date: '2026-12-22', reason: 'Undo the payment' });
    const invoice = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    const credit = (await c.rows('creditNotes')).find(row => row.id === creditId)!;
    assert.deepEqual([invoice.amountCents, Number(invoice.amountPaidCents) || 0], [10_000, 0], 'the invoice is open for its $100.00 again');
    assert.deepEqual([credit.status, Number(credit.amountCents), Number(credit.remainingCents ?? credit.amountCents)], ['open', 2_000, 2_000], 'the credit stays open');
    assert.equal(await storedBalance(c), 8_000, 'the credit still reduces the saved balance: $100.00 invoice less $20.00 credit');
    assert.equal((await c.run('customer.balance', { id: customerId })).balanceCents, 8_000, 'the command agrees after undo');
  }));

  test('through commands with an old invoice record and stale saved balance', { timeout: 120_000 }, () => withApp('customer-balance-commands', async app => {
    const c = await app.company({ name: 'Old Pine Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Old Pine Co' }]);
    const customerId = await c.idOf('customers', 'Old Pine Co');
    const invoiceId = `${c.id}_OLD-1`;
    // A record saved before this change: no newer settlement fields, an old date and a stale cached balance.
    await app.db.collection('customers').doc(customerId).set({
      id: customerId, uid: app.owner, workspaceId: c.id, name: 'Old Pine Co', balanceCents: 123_45,
    });
    await app.db.collection('invoices').doc(invoiceId).set({
      id: invoiceId, uid: app.owner, workspaceId: c.id, customerId, customerName: 'Old Pine Co', number: 'OLD-1',
      date: '2024-06-01', dueDate: '2024-07-01', status: 'sent', currency: 'USD', amountCents: 10_000, amountPaidCents: 0,
      items: [{ id: 'l1', description: 'Old work', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: c.account('4000') }],
    });
    assert.equal((await c.run('customer.balance', { id: customerId })).balanceCents, 10_000, 'the old record is refreshed');
    assert.equal(await storedBalance(c), 10_000);

    const received = await c.run('payment.receive', {
      amountCents: 3_000, paymentDate: '2024-06-10', cashAccountId: c.account('1010'), paymentMethod: 'bank_transfer',
      customerId, entityName: 'Old Pine Co', allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 3_000 }],
    });
    const paymentId = String(received.paymentId ?? received.data?.paymentId ?? '');
    assert.ok(paymentId, `payment answer names it: ${JSON.stringify(received)}`);
    assert.equal(await storedBalance(c), 7_000);

    const created = await c.run('creditnote.create', {
      creditNote: {
        number: 'OLD-CN-1', customerId, customerName: 'Old Pine Co', date: '2024-06-11', status: 'open', currency: 'USD',
        amountCents: 2_000, reason: 'Returned goods',
        items: [{ id: 'l1', description: 'Returned goods', quantity: 1, rateCents: 2_000, amountCents: 2_000, accountId: c.account('4000') }],
      },
    });
    const creditId = String(created.creditNoteId ?? created.id ?? (await c.rows('creditNotes'))[0]?.id ?? '');
    assert.ok(creditId, `credit answer names it: ${JSON.stringify(created)}`);
    assert.equal(await storedBalance(c), 5_000);

    await c.run('payment.void', { paymentId, date: '2024-06-12', reason: 'Undo the payment' });
    const invoice = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    const credit = (await c.rows('creditNotes')).find(row => row.id === creditId)!;
    assert.deepEqual([invoice.amountCents, Number(invoice.amountPaidCents) || 0], [10_000, 0], 'the old invoice is open for $100.00 again');
    assert.deepEqual([credit.status, Number(credit.amountCents), Number(credit.remainingCents ?? credit.amountCents)], ['open', 2_000, 2_000], 'the credit stays');
    assert.equal(await storedBalance(c), 8_000, '$100.00 invoice less the $20.00 credit that stays');
  }));

  test('a JPY book keeps the same figures in yen without a rate', { timeout: 120_000 }, () => withApp('customer-balance-jpy', async app => {
    const c = await app.company({ name: 'Kumo Books', kinds: ['multi_brand_ecommerce'], currency: 'JPY', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Kumo Co' }]);
    const customerId = await c.idOf('customers', 'Kumo Co');
    const invoiceId = await c.invoice('JP-1', 'Kumo Co', '2026-01-10', '2026-02-10', [['4000', 1_000]]);
    assert.equal((await c.rows('invoices')).find(row => row.id === invoiceId)?.currency, 'JPY');
    assert.equal(await storedBalance(c), 1_000, 'JPY 1,000 invoice');

    const received = await c.run('payment.receive', {
      amountCents: 300, paymentDate: '2026-12-20', cashAccountId: c.account('1010'), paymentMethod: 'bank_transfer',
      customerId, entityName: 'Kumo Co', allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 300 }],
    });
    assert.equal(await storedBalance(c), 700, 'JPY 700 left after JPY 300 received');

    const created = await c.run('creditnote.create', {
      creditNote: {
        number: 'JP-CN-1', customerId, customerName: 'Kumo Co', date: '2026-12-21', status: 'open',
        amountCents: 200, reason: 'Returned goods',
        items: [{ id: 'l1', description: 'Returned goods', quantity: 1, rateCents: 200, amountCents: 200, accountId: c.account('4000') }],
      },
    });
    const creditId = String(created.creditNoteId ?? created.id ?? (await c.rows('creditNotes'))[0]?.id ?? '');
    assert.ok(creditId);
    assert.equal(await storedBalance(c), 500, 'JPY 500 saved after JPY 200 credit');

    await c.run('payment.void', { paymentId: String(received.paymentId ?? received.data?.paymentId ?? ''), date: '2026-12-22', reason: 'Undo' });
    const invoice = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    const credit = (await c.rows('creditNotes')).find(row => row.id === creditId)!;
    assert.deepEqual([invoice.amountCents, Number(invoice.amountPaidCents) || 0, credit.currency ?? 'JPY', Number(credit.amountCents)], [1_000, 0, 'JPY', 200]);
    assert.equal(await storedBalance(c), 800, 'JPY 800 remains after reversing the payment; the credit stays');
  }));

  test('through the API: a foreign payment with unapplied cash uses the payment day rate, and undo restores the invoice', { timeout: 120_000 }, () => withApp('customer-balance-fx-unapplied', async app => {
    const c = await app.company({ name: 'Day Rate Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Euro Co' }]);
    const customerId = await c.idOf('customers', 'Euro Co');
    if (!(await c.rows('chartAccounts')).some(a => /exchange|rounding/i.test(`${a.name} ${a.category}`))) {
      await c.addAccount('7990', 'Exchange Gain/Loss', 'income', 'Rounding Differences');
    }
    const salesCode = String((await c.rows('chartAccounts')).find(a => a.type === 'income' && a.code !== '7990')!.code);
    const invoiceId = await c.invoice('FX-1', 'Euro Co', '2024-06-01', '2024-07-01', [[salesCode, 10_000]], { currency: 'EUR', exchangeRate: 1.25 });
    await expectSaved(c, customerId, 12_500, 'the old EUR 100.00 invoice is saved at 125.00');

    const received = await api(app, 'POST', '/api/v1/payments', {
      workspaceId: c.id, amountCents: 15_000, paymentDate: '2026-12-20', paymentExchangeRate: 1.12, paymentRateSource: 'typed',
      cashAccountId: c.account('1010'), paymentMethod: 'bank_transfer', customerId, entityName: 'Euro Co',
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 10_000 }],
    });
    const paymentId = String(received.data?.paymentId ?? received.paymentId ?? '');
    assert.ok(paymentId, `payment answer names it: ${JSON.stringify(received)}`);

    // EUR 100.00 cleared at the invoice rate 1.25 = 125.00; EUR 50.00 unapplied at the day rate 1.12 = 56.00.
    await expectSaved(c, customerId, -5_600, 'the unapplied part uses the payment day rate in the saved balance and ledger');
    const statement = await c.get('/api/v1/reports/statement', { type: 'customer', contactId: customerId, startDate: '2024-01-01', endDate: '2026-12-31' });
    assert.equal(statement.endingBalanceCents, -5_600, 'the customer statement agrees with the saved balance');

    await api(app, 'POST', `/api/v1/payments/${paymentId}/void`, { workspaceId: c.id, date: '2026-12-21', reason: 'Undo the foreign payment' });
    await expectSaved(c, customerId, 12_500, 'undoing the payment restores the old foreign invoice');
  }));

  test('two payments for one customer at once leave the newest total saved', { timeout: 120_000 }, () => withApp('customer-balance-concurrent', async app => {
    const c = await app.company({ name: 'Twin Payments Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Twin Pines Co' }]);
    const customerId = await c.idOf('customers', 'Twin Pines Co');
    const invoiceId = await c.invoice('TP-1', 'Twin Pines Co', '2026-01-10', '2026-02-10', [['4000', 10_000]]);
    const pay = (amountCents: number) => api(app, 'POST', '/api/v1/payments', {
      workspaceId: c.id, amountCents, paymentDate: '2026-12-20', cashAccountId: c.account('1010'),
      paymentMethod: 'bank_transfer', customerId, entityName: 'Twin Pines Co',
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents }],
    });
    await Promise.all([pay(3_000), pay(2_000)]);
    const invoice = (await c.rows('invoices')).find(row => row.id === invoiceId)!;
    assert.equal(Number(invoice.amountPaidCents) || 0, 5_000, 'both payments applied');
    assert.equal(await storedBalance(c), 5_000, 'the saved balance holds the newest total, not an older overwrite');
    assert.equal((await c.run('customer.balance', { id: customerId })).balanceCents, 5_000);
  }));
});

async function arBalance(c: Company): Promise<number> {
  const ar = (await c.rows('chartAccounts')).find(a => /receivable/i.test(String(a.name || '')));
  assert.ok(ar, 'the books have an Accounts Receivable account');
  const entries = await c.rows('transactions');
  return entries.filter(tx => tx.status === 'completed').reduce((sum, tx) => sum
    + (Array.isArray(tx.lines) ? tx.lines as Row[] : []).filter(line => line.accountId === ar.id)
      .reduce((lineSum, line) => lineSum + (Number(line.baseAmountCents ?? line.amountCents) || 0), 0), 0);
}

async function expectSaved(c: Company, customerId: string, expected: number, message: string, checkLedger = true): Promise<void> {
  assert.equal(await storedBalanceFor(c, customerId), expected, message);
  assert.equal((await c.run('customer.balance', { id: customerId })).balanceCents, expected, `${message}: the command agrees`);
  if (checkLedger) assert.equal(await arBalance(c), expected, `${message}: the ledger agrees`);
}

async function storedBalanceFor(c: Company, customerId: string): Promise<number> {
  const rows = await c.rows('customers');
  const row = rows.find(r => r.id === customerId);
  assert.ok(row, 'the customer row exists');
  return Number(row.balanceCents) || 0;
}

async function withCostsAccount(c: Company): Promise<void> {
  // the company setup carries an expense account for bad debts (5990)
  assert.ok((await c.rows('chartAccounts')).some(a => a.code === '5990' || a.code === '5200'), 'a bad-debt expense account exists');
}

describe('stored customer balance across every money path', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('through the API: invoice edit (amount, date, party) and delete, two payments on one invoice, payment apply and payment void', { timeout: 120_000 }, () => withApp('customer-balance-api-paths', async app => {
    const c = await app.company({ name: 'Path Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Alpha Co' }, { name: 'Beta Co' }]);
    const alpha = await c.idOf('customers', 'Alpha Co');
    const beta = await c.idOf('customers', 'Beta Co');
    const invoiceId = `${c.id}_EDIT-1`;
    const path = `/api/v1/documents/invoices/${invoiceId}/post`;
    const posted = (date: string, amountCents: number, more: Row = {}) => invoiceData(c, alpha, 'Alpha Co', 'EDIT-1', date, amountCents, more);

    await api(app, 'POST', path, { workspaceId: c.id, action: 'create', data: posted('2026-01-10', 10_000) });
    await expectSaved(c, alpha, 10_000, 'invoice created');

    await api(app, 'POST', path, { workspaceId: c.id, action: 'update', data: posted('2026-01-10', 12_000) });
    await expectSaved(c, alpha, 12_000, 'invoice amount edited');

    await api(app, 'POST', path, { workspaceId: c.id, action: 'update', data: posted('2026-02-01', 12_000) });
    await expectSaved(c, alpha, 12_000, 'invoice date edited');

    // moving the invoice to another customer moves the saved balance with it
    await api(app, 'POST', path, { workspaceId: c.id, action: 'update', data: invoiceData(c, beta, 'Beta Co', 'EDIT-1', '2026-02-01', 12_000) });
    assert.equal(await storedBalanceFor(c, alpha), 0, 'the old customer is cleared');
    assert.equal(await storedBalanceFor(c, beta), 12_000, 'the new customer carries the invoice');
    assert.equal((await c.run('customer.balance', { id: alpha })).balanceCents, 0);
    assert.equal((await c.run('customer.balance', { id: beta })).balanceCents, 12_000);

    // and back to Alpha, then delete the invoice
    await api(app, 'POST', path, { workspaceId: c.id, action: 'update', data: posted('2026-02-01', 12_000) });
    await expectSaved(c, alpha, 12_000, 'invoice moved back to Alpha');
    await api(app, 'POST', path, { workspaceId: c.id, action: 'delete', data: {} });
    await expectSaved(c, alpha, 0, 'invoice deleted');

    // a fresh invoice paid in two parts, then an unapplied payment applied to it, then that payment voided
    const payInvoice = `${c.id}_PAY-1`;
    await api(app, 'POST', `/api/v1/documents/invoices/${payInvoice}/post`, {
      workspaceId: c.id, action: 'create', data: invoiceData(c, alpha, 'Alpha Co', 'PAY-1', '2026-03-01', 10_000),
    });
    await expectSaved(c, alpha, 10_000, 'second invoice created');

    const receive = (amountCents: number, allocations: Row[]) => api(app, 'POST', '/api/v1/payments', {
      workspaceId: c.id, amountCents, paymentDate: '2026-12-20', cashAccountId: c.account('1010'),
      paymentMethod: 'bank_transfer', customerId: alpha, entityName: 'Alpha Co', allocations,
    });
    const first = await receive(3_000, [{ documentId: payInvoice, documentType: 'invoice', amountCents: 3_000 }]);
    assert.ok(first.data?.paymentId ?? first.paymentId);
    await expectSaved(c, alpha, 7_000, 'first part payment');

    const second = await receive(2_000, [{ documentId: payInvoice, documentType: 'invoice', amountCents: 2_000 }]);
    assert.ok(second.data?.paymentId ?? second.paymentId);
    await expectSaved(c, alpha, 5_000, 'second payment on the same invoice');

    // a payment received on account, then applied to the invoice
    const advance = await receive(2_500, []);
    const advanceId = String(advance.data?.paymentId ?? advance.paymentId ?? '');
    assert.ok(advanceId, `advance payment id: ${JSON.stringify(advance)}`);
    assert.equal(await storedBalanceFor(c, alpha), 2_500, 'the unapplied payment reduces what is owed');
    await api(app, 'POST', `/api/v1/payments/${advanceId}/apply`, {
      workspaceId: c.id, date: '2026-12-21',
      allocations: [{ documentId: payInvoice, documentType: 'invoice', amountCents: 2_500 }],
    });
    await expectSaved(c, alpha, 2_500, 'payment applied to the invoice', false);

    // voiding the applied payment reopens the invoice and removes the payment
    await api(app, 'POST', `/api/v1/payments/${advanceId}/void`, { workspaceId: c.id, date: '2026-12-22', reason: 'Undo' });
    await expectSaved(c, alpha, 5_000, 'applied payment voided', false);
  }));

  test('through commands: credit note applied, write-off and reversal, customer journal create/edit/reverse/delete', { timeout: 120_000 }, () => withApp('customer-balance-command-paths', async app => {
    const c = await app.company({ name: 'Ledger Books', kinds: ['multi_brand_ecommerce'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Gamma Co' }]);
    const customerId = await c.idOf('customers', 'Gamma Co');
    const invoiceId = await c.invoice('G-1', 'Gamma Co', '2026-01-10', '2026-02-10', [['4000', 10_000]]);
    const ar = (await c.rows('chartAccounts')).find(a => /receivable/i.test(String(a.name || '')))!;
    const sales = c.account('4000');
    await withCostsAccount(c);
    await expectSaved(c, customerId, 10_000, 'invoice created by command');

    const creditCreated = await c.run('creditnote.create', {
      creditNote: {
        number: 'GCN-1', customerId, customerName: 'Gamma Co', date: '2026-12-20', status: 'open', currency: 'USD',
        amountCents: 2_000, reason: 'Returned goods',
        items: [{ id: 'l1', description: 'Returned goods', quantity: 1, rateCents: 2_000, amountCents: 2_000, accountId: sales }],
      },
    });
    const creditId = String(creditCreated.creditNoteId ?? creditCreated.id ?? (await c.rows('creditNotes'))[0]?.id ?? '');
    assert.ok(creditId, `credit note id: ${JSON.stringify(creditCreated)}`);
    assert.equal(await storedBalanceFor(c, customerId), 8_000, 'an open credit reduces what is owed');
    await c.run('payment.creditapply', { kind: 'customer', creditId, documentId: invoiceId, amountCents: 2_000, date: '2026-12-21' });
    await expectSaved(c, customerId, 8_000, 'credit note applied to the invoice');

    const badDebt = (await c.rows('chartAccounts')).find(a => a.code === '5990')?.id || c.account('5200');
    await c.run('invoice.writeoff', { invoiceId, badDebtAccountId: badDebt, date: '2026-12-22', reason: 'Doubtful' });
    await expectSaved(c, customerId, 0, 'invoice written off');
    await c.run('invoice.writeoffreverse', { invoiceId, date: '2026-12-23', reason: 'Collectable again' });
    await expectSaved(c, customerId, 8_000, 'write-off reversed');

    const created = await c.run('journal.create', {
      transaction: {
        workspaceId: c.id, date: '2026-12-24', description: 'Customer adjustment', currency: 'USD', status: 'draft', type: 'actual',
        metadata: { customerId },
        lines: [{ accountId: ar.id, amountCents: 3_000 }, { accountId: sales, amountCents: -3_000 }],
      },
    });
    const journalId = String(created.transaction?.id ?? created.id ?? '');
    assert.ok(journalId, `journal created: ${JSON.stringify(created)}`);
    await expectSaved(c, customerId, 8_000, 'draft customer journal does not change the balance');

    const stored = (await c.rows('transactions')).find(tx => tx.id === journalId)!;
    await c.run('journal.edit', {
      id: journalId,
      transaction: {
        ...stored, id: journalId, status: 'completed',
        lines: [{ accountId: ar.id, amountCents: 1_000 }, { accountId: sales, amountCents: -1_000 }],
      },
    });
    await expectSaved(c, customerId, 9_000, 'customer journal edited to 10.00');

    await c.run('journal.reverse', { id: journalId, reversalDate: '2026-12-25' });
    await expectSaved(c, customerId, 8_000, 'customer journal reversed');

    const draft = await c.run('journal.create', {
      transaction: {
        workspaceId: c.id, date: '2026-12-26', description: 'Draft customer adjustment', currency: 'USD', status: 'draft', type: 'actual',
        metadata: { customerId },
        lines: [{ accountId: ar.id, amountCents: 1_500 }, { accountId: sales, amountCents: -1_500 }],
      },
    });
    const draftId = String(draft.transaction?.id ?? draft.id ?? '');
    assert.ok(draftId);
    assert.equal(await storedBalanceFor(c, customerId), 8_000, 'a draft journal does not change the balance');
    await c.run('journal.delete', { id: draftId });
    await expectSaved(c, customerId, 8_000, 'customer journal deleted');
  }));
});
