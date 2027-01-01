/**
 * TB-3 + TB-24 (issue #2086): one invented set of books in USD.
 *
 *   INV-1  USD 359.13 open, due 2026-06-30
 *   INV-2  EUR 100.00 at 1.10 = USD 110.00, due 2026-06-30
 *   Payment on 2026-06-10: EUR 150.00 on the day's rate 1.12 = USD 168.00;
 *     EUR 100.00 clears INV-2 (USD 110.00 at the invoice rate), EUR 50.00 = USD 56.00 stays unapplied on A/R
 *     (the chart has no deposit account)
 *   CN-1   open credit note USD 15.00
 *
 * Ledger A/R = 359.13 + 110.00 - 110.00 - 56.00 - 15.00 = 288.13.
 * Statement customer balance = 359.13 + 110.00 - 166.00 - 15.00 = 288.13
 *   (the payment's effect on the customer balance is 110.00 cleared at the invoice rate + 56.00 unapplied at the day's rate).
 * Open credit note CN-1 is a USD 15.00 outflow in the cash forecast on its date.
 * The unapplied line carries the payment's rate (1.12), the cleared line the invoice's (1.10).
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { runCheckBooks } from '../areas/reports/server/checkBooksTool';
import { runCashForecast } from '../areas/reports/server/cashForecastTool';
import type { BooksToolsContext } from '../areas/reports/server/booksTools';

describe('TB-3 + TB-24 receivables agree', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId = '';
  let receivable = '';
  let receivableId = '';
  let ctx: BooksToolsContext;

  const row = (report: Row, id: string) => (report.rows as Row[]).find(r => r.id === id);

  before(async () => {
    app = await startCompanies('tb3-receivables');
    c = await app.company({ name: 'Linden Works', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    const chart = await c.rows('chartAccounts');
    for (const account of chart.filter(a => a.category !== 'Cash' && /deposit|prepay|prepaid|advance/i.test(String(a.name)))) await app.db.collection('chartAccounts').doc(account.id).delete();
    if (!chart.some(a => /exchange|rounding/i.test(`${a.name} ${a.category}`))) await c.importRows('accounts', [{ code: '7990', name: 'Exchange Gain/Loss', type: 'income', category: 'Rounding Differences' }]);
    await c.readChart();
    receivable = c.codeOf('Receivables');
    receivableId = c.account(receivable);
    await c.importRows('customers', [{ name: 'Acme', currency: 'USD' }]);
    customerId = await c.idOf('customers', 'Acme');
    const salesCode = String((await c.rows('chartAccounts')).find(a => a.type === 'income' && a.code !== '7990')!.code);

    await c.invoice('INV-1', 'Acme', '2026-06-01', '2026-06-30', [[salesCode, 35_913]]);
    const invoice2 = await c.invoice('INV-2', 'Acme', '2026-06-02', '2026-06-30', [[salesCode, 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    await c.run('payment.receive', {
      paymentDate: '2026-06-10', amountCents: 15_000, paymentExchangeRate: 1.12, paymentRateSource: 'typed',
      customerId, cashAccountId: c.account('1010'),
      allocations: [{ documentId: invoice2, documentType: 'invoice', amountCents: 10_000 }],
    });

    await c.run('creditnote.create', { creditNote: {
      customerId, customerName: 'Acme', number: 'CN-1', date: '2026-06-11', status: 'open', currency: 'USD', amountCents: 1_500, remainingCents: 1_500,
      items: [{ id: 'l1', description: 'Credit', quantity: 1, rateCents: 1_500, amountCents: 1_500, accountId: c.account(salesCode) }],
    } });
    const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Record<string, unknown>;
    ctx = { workspaceId: c.id, workspace, currency: 'USD' };
  });
  after(() => app?.stop());

  test('ledger, aging, statement and check_the_books say the same customer balance', { timeout: 120_000 }, async () => {
    const ledger = (await c.trialBalance('2026-06-30'))[receivable] ?? 0;
    assert.equal(ledger, 28_813, 'the ledger receivable balance');

    const aging = await c.report('registry/ar-aging-summary', { asOfDate: '2026-06-30' });
    const acme = row(aging, `party:${customerId}`);
    const statement = await c.get('/api/v1/reports/statement', { type: 'customer', contactId: customerId, startDate: '2026-06-01', endDate: '2026-06-30' });
    const paymentEntry = (statement.entries as Row[]).find(e => e.type === 'Payment');
    const check = await runCheckBooks(app.db, ctx, { asOfDate: '2026-06-30' });
    const mismatch = check.checks.filter(f => f.id === 'control-balance');
    const paymentTx = (await c.rows('transactions')).find(t => (t.lines as Row[]).some(l => l.accountId === receivableId && l.amountCents === -5_600));
    const arLines = (paymentTx?.lines as Row[]).filter(l => l.accountId === receivableId);
    const openInvoices = await c.report('registry/open-invoices', { asOfDate: '2026-06-30' });
    assert.equal(openInvoices.totals.openCents, 28_813, 'open-invoices adds up to the receivables aging and the ledger');
    assert.deepEqual({
      ledger,
      acmeTotal: acme?.cells.totalCents,
      agingTotal: aging.metadata.totalCents,
      openCredits: row(aging, 'open-credits')?.cells.totalCents,
      statementPayment: paymentEntry?.creditCents,
      statementEnding: statement.endingBalanceCents,
      controlFinding: mismatch.length,
      controlText: String(mismatch[0]?.description || ''),
      arLines: arLines.map(l => [l.amountCents, l.rateUsedId]),
    }, {
      ledger: 28_813,
      acmeTotal: 30_313,
      agingTotal: 28_813,
      openCredits: -1_500,
      statementPayment: 16_600,
      statementEnding: 28_813,
      controlFinding: 0,
      controlText: '',
      arLines: [
        [-11_000, 'EUR>USD@2026-06-02:document:1.1'],
        [-5_600, 'EUR>USD@2026-06-10:typed:1.12'],
      ],
    }, 'ledger, aging, statement, check_the_books and the unapplied rate agree');
  });

  test('statement in the customer currency, cash forecast with open credit notes, health blocks month end', { timeout: 120_000 }, async () => {
    // a customer whose own currency is EUR: the statement is stated in EUR, each payment at its own rate
    await c.importRows('customers', [{ name: 'Euro Customer', currency: 'EUR' }]);
    const euroId = await c.idOf('customers', 'Euro Customer');
    const salesCode = String((await c.rows('chartAccounts')).find(a => a.type === 'income' && a.code !== '7990')!.code);
    const euroInv = await c.invoice('INV-E', 'Euro Customer', '2026-06-03', '2026-06-30', [[salesCode, 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    await c.run('payment.receive', {
      paymentDate: '2026-06-12', amountCents: 10_000, paymentExchangeRate: 1.12, paymentRateSource: 'typed',
      customerId: euroId, cashAccountId: c.account('1010'),
      allocations: [{ documentId: euroInv, documentType: 'invoice', amountCents: 10_000 }],
    });
    const euroStatement = await c.get('/api/v1/reports/statement', { type: 'customer', contactId: euroId, startDate: '2026-06-01', endDate: '2026-06-30' });
    const forecast = await runCashForecast(app.db, ctx, { asOfDate: '2026-06-01', openingCashCents: 0, weeks: 13 });
    const before = await c.report('registry/month-end-checklist', { asOfDate: '2026-06-30' });
    const health = await runCheckBooks(app.db, ctx, { asOfDate: '2026-06-30' });
    assert.deepEqual({
      euroCurrency: euroStatement.currency,
      euroEnding: euroStatement.endingBalanceCents,
      forecastOutflow: forecast.totalOutflowCents,
      agreement: (before.metadata.agreements as Row[]).find(a => a.id === 'receivables')?.recordsCents,
      health: health.verdict,
      ready: before.metadata.readyToClose,
    }, {
      euroCurrency: 'EUR', euroEnding: 0, forecastOutflow: 1_500, agreement: 28_813, health: 'all-clear', ready: true,
    }, 'customer currency, cash forecast credit notes, checklist agreement and health agree');

    // a hand entry breaks A/R: health fails, open count is 1 (not the paid invoice), and month end is blocked
    await c.entry('2026-06-25', 'Straight on A/R', [[receivable, 100], [salesCode, -100]]);
    const check = await runCheckBooks(app.db, ctx, { asOfDate: '2026-06-30' });
    const mismatch = check.checks.find(f => f.id === 'control-balance');
    assert.ok(mismatch, 'health check flags the difference');
    assert.match(mismatch.description, /over 1 open invoice/, 'count only actually open invoices');
    const after = await c.report('registry/month-end-checklist', { asOfDate: '2026-06-30' });
    assert.equal(after.metadata.readyToClose, false, 'month end is not ready while the health check fails');
    assert.ok((after.metadata.stepsLeft as string[]).includes('health'), 'health is a blocking step');
    assert.equal(row(after, 'health')?.cells.state, 'blocks closing');
  });
});
