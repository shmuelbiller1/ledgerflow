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
