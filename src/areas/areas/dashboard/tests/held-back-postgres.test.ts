/**
 * BI-07: what a customer holds back until the work is done, in the real program. By hand: an invoice of 100.00 with 10.00
 * held back, due 30 June. Paid 90.00: 10.00 is owed and never late until its day is set to 15 September.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { remindersDue } from '../lib/reminders';
import { planMyDay } from '../server/services/floDayPlan';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('BI-07: the held-back part has its own day', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company, customerId = '', invoiceId = '';
  before(async () => {
    app = await startCompanies('held-back');
    c = await app.company({ name: 'Juniper Loom', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.addAccount('1190', 'Retainage Receivable', 'asset', 'Receivables');
    customerId = await c.idOf('customers', 'Acme');
    invoiceId = await c.invoice('I-1', 'Acme', '2026-06-01', '2026-06-30', [['4000', 10_000]], { retainageCents: 1_000 });
  });
  after(() => app?.stop());
  const aging = async (day: string) => { const { totals } = await c.report('registry/ar-aging-summary', { asOfDate: day }); return [totals.currentCents, totals.d1_30Cents, totals.d31_60Cents, totals.d61_90Cents, totals.d90PlusCents, totals.totalCents]; };
  const invoice = async () => (await c.rows('invoices')).find((row: Row) => row.id === invoiceId)!;
  const reminders = async (day: string) => remindersDue([await invoice() as never], { enabled: true, daysAfterDue: [3] }, day);
  const late = async (day: string) => (await planMyDay(app.db, c.id, day, 'USD')).overdueInvoices;

  test('unpaid: only the part that is not held back is late', async () => {
    assert.deepEqual(await aging('2026-07-10'), [1_000, 9_000, 0, 0, 0, 10_000]);
    assert.equal((await reminders('2026-07-10')).length, 1);
    assert.deepEqual((await late('2026-07-10')).totalsByCurrency, { USD: 9_000 });
  });

  test('the rest paid: owed, but nobody is chased, until the day is set', async () => {
    await c.run('payment.receive', { customerId, amountCents: 9_000, paymentDate: '2026-07-12', paymentMethod: 'check', cashAccountId: c.account('1010'), allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 9_000 }] });
    assert.deepEqual(await aging('2026-12-31'), [1_000, 0, 0, 0, 0, 1_000]);
    assert.deepEqual([await reminders('2026-12-31'), (await late('2026-12-31')).count], [[], 0]);
    assert.equal((await c.report('registry/open-invoices', { asOfDate: '2026-12-31' })).rows[0].cells.dueDate, null, 'no day is agreed yet');
    const before = await c.trialBalance('2026-12-31');
    assert.equal(before['1190'], 1_000, 'it stands on the account for it');

    await c.run('document.post', { action: 'update', collection: 'invoices', docId: invoiceId, data: { metadata: { retainageDueDate: '2026-09-15' } } });
    assert.deepEqual(await c.trialBalance('2026-12-31'), before, 'setting the day posts nothing');
    assert.deepEqual(await aging('2026-09-15'), [1_000, 0, 0, 0, 0, 1_000]);
    assert.deepEqual(await aging('2026-10-20'), [0, 0, 1_000, 0, 0, 1_000]);
    assert.deepEqual((await reminders('2026-10-20')).map(r => r.daysOverdue), [35]);
    const listed = async (asOfDate: string) => ((await c.report('registry/open-invoices', { asOfDate })).rows as Array<{ cells: Record<string, unknown> }>).map(({ cells }) => [cells.dueDate, cells.daysLate, cells.lateCents]);
    assert.deepEqual([await listed('2026-07-10'), await listed('2026-08-20'), await listed('2026-10-20')], [[['2026-06-30', 10, 9_000]], [['2026-09-15', 0, 0]], [['2026-09-15', 35, 1_000]]], 'the day shown is the day it is late from');
    const plan = await late('2026-10-20');
    assert.deepEqual([plan.count, plan.totalsByCurrency, plan.oldest[0]?.date], [1, { USD: 1_000 }, '2026-09-15']);
  });

  test('its payment closes the invoice and the account', async () => {
    await c.run('payment.receive', { customerId, amountCents: 1_000, paymentDate: '2026-10-21', paymentMethod: 'check', cashAccountId: c.account('1010'), allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 1_000 }] });
    assert.deepEqual(await aging('2026-12-31'), [0, 0, 0, 0, 0, 0]);
    assert.equal((await c.trialBalance('2026-12-31'))['1190'] ?? 0, 0);
  });
});
