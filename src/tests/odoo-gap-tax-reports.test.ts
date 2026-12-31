/**
 * Odoo-inspired tax + report-agreement gaps.
 *
 * Odoo references (concepts only; no Odoo code copied):
 * - `test_taxes_computation.py` — tax ordering (division/fixed/percent/group),
 *   price-included vs price-excluded, rounding.
 * - `test_taxes_tax_totals_summary.py` — tax totals summary agreement.
 * - `test_account_move_out_refund.py` / `test_account_move_in_refund.py` —
 *   refund tax reversal.
 * - `test_account_report.py` — report agreement.
 *
 * LedgerFlow design choices pinned here (not "fixed"):
 * - Tax is computed on the whole document, not per line. The 1-cent difference
 *   between the two models is pinned in T2 so a future per-line move must
 *   update this test deliberately.
 * - Discount is taken before tax (`documentTotals`).
 *
 * Hand-worked figures (independent arithmetic, not production calls):
 * - T1 inclusive: lines 100.00, discount 10.00 → gross base 90.00.
 *   Effective rate = 5% + 10% x 1.05 = 15.5%. Net = 90.00 / 1.155 = 77.9220…
 *   → 77.92 (half up). GST = 77.92 x 5% = 3.896 → 3.90.
 *   PST = (77.92 + 3.90) x 10% = 8.182 → 8.18. Tax = 12.08. Net + tax = 90.00.
 * - T1 exclusive: base 90.00 net. GST = 4.50. PST = 94.50 x 10% = 9.45.
 *   Tax = 13.95. Owed = 103.95.
 * - T2: two lines of 10.05 at 10% inclusive. Whole-document: gross 20.10,
 *   net = round(20.10 / 1.1) = round(18.2727) = 18.27, tax = 1.83.
 *   Per-line would be net round(10.05 / 1.1) = 9.14 x 2 = 18.28, tax 1.82.
 * - T3: invoice 120.00 with tax 20.00 (taxVersion 2). A 60.00 credit carries
 *   tax 60.00 x 20.00 / 120.00 = 10.00.
 */
import './helpers/dom';
// registers the browser's posting host (L-94): the app's posting code sends its entries through it
import '../services/ledgerPost/postingKit';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { computeTax, computeTaxReturn, creditTaxFrom, documentTotals, effectiveRate, type TaxCode } from '../areas/tax/domain/taxCodes';
import { calculateDocumentNet, calculateDocumentTax } from '../lib/documentMath';

const gstPst: TaxCode = {
  id: 'gst-pst', name: 'GST 5% + PST 10% (compound)', treatment: 'standard',
  components: [{ name: 'GST', rate: 5 }, { name: 'PST', rate: 10, compound: true }],
};

test('T1: tax-included + compound + discount, and tax-excluded — independent worked figures', () => {
  assert.equal(effectiveRate(gstPst.components), 0.155, '5% + 10% on 105% = 15.5%');
  const inclusive = computeTax(9000, gstPst, true);
  assert.deepEqual([inclusive.netCents, inclusive.taxCents], [7792, 1208], 'net 77.92 + tax 12.08 = 90.00');
  assert.deepEqual(inclusive.components.map(c => c.taxCents), [390, 818], 'GST 3.90, PST 8.18');
  assert.equal(inclusive.netCents + inclusive.taxCents, 9000, 'parts add up to the gross exactly');

  const totals = documentTotals(10000, 1000, gstPst, true);
  assert.deepEqual([totals.subtotalCents, totals.discountCents, totals.netCents, totals.taxCents, totals.amountCents],
    [10000, 1000, 7792, 1208, 9000], 'discount first, then tax inside the gross');

  const exclusive = computeTax(9000, gstPst, false);
  assert.deepEqual([exclusive.netCents, exclusive.taxCents], [9000, 1395], 'GST 4.50 + PST 9.45');
  assert.deepEqual(exclusive.components.map(c => c.taxCents), [450, 945]);
  assert.equal(9000 + exclusive.taxCents, 10395, 'owed 103.95');

  // the saved document (taxVersion 2) reads back the same tax and net
  const saved = { amountCents: 9000, taxAmountCents: 1208, taxVersion: 2 };
  assert.equal(calculateDocumentTax(saved), 1208);
  assert.equal(calculateDocumentNet(saved), 7792);
});

test('T2: whole-document rounding is pinned (per-line would differ by 1 cent)', () => {
  const vat10: TaxCode = { id: 'vat10', name: 'VAT 10%', treatment: 'standard', components: [{ name: 'VAT', rate: 10 }] };
  const whole = computeTax(2010, vat10, true);
  assert.deepEqual([whole.netCents, whole.taxCents], [1827, 183], 'whole-document: net 18.27 + tax 1.83 = 20.10');
  // per-line arithmetic, worked independently: each 10.05 → net round(9.136…) = 9.14, tax 0.91
  const perLineNet = Math.round(1005 / 1.1);
  assert.deepEqual([perLineNet, 1005 - perLineNet], [914, 91], 'per-line would be 9.14 + 0.91 per line');
  assert.notEqual(whole.netCents, perLineNet * 2, 'the models differ by 1 cent — this pin must change deliberately if per-line tax lands');
});

test('T3: a credit carries its proportional share of tax', () => {
  const doc = { amountCents: 12000, taxAmountCents: 2000, taxVersion: 2 as const };
  const credit = creditTaxFrom(6000, doc);
  assert.equal(credit.taxAmountCents, 1000, 'half the sale carries half the tax: 10.00');
  assert.equal(credit.taxVersion, 2);
  const full = creditTaxFrom(12000, doc);
  assert.equal(full.taxAmountCents, 2000, 'a full credit reverses the full tax');
  const untaxed = creditTaxFrom(6000, { amountCents: 12000, taxVersion: 2 as const });
  assert.equal(untaxed.taxAmountCents, 0, 'an untaxed document credits no tax');
});

test('T3b: the tax return agrees with the documents it counts', () => {
  const ret = computeTaxReturn({
    startDate: '2026-10-01', endDate: '2026-10-31',
    sales: [
      { id: 'i1', date: '2026-10-05', status: 'sent', currency: 'USD', exchangeRate: 1, taxTreatment: 'standard', netCents: 7792, taxCents: 1208 },
      { id: 'i2', date: '2026-10-06', status: 'sent', currency: 'USD', exchangeRate: 1, taxTreatment: 'zero_rated', netCents: 5000, taxCents: 0 },
    ],
    purchases: [
      { id: 'b1', date: '2026-10-07', status: 'approved', currency: 'USD', exchangeRate: 1, taxTreatment: 'standard', netCents: 9000, taxCents: 1395 },
    ],
  });
  assert.equal(ret.sales.standard.netCents, 7792);
  assert.equal(ret.sales.standard.taxCents, 1208);
  assert.equal(ret.sales.zero_rated.netCents, 5000, 'zero-rated sales are taxable sales at 0%');
  assert.equal(ret.purchases.standard.netCents, 9000);
  assert.equal(ret.purchases.standard.taxCents, 1395);
  assert.equal(ret.documentCount, 3);
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('Odoo gap: posted tax and report agreement on real PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_gaptax_${crypto.randomBytes(4).toString('hex')}`;
  const OWNER = 'owner-1';
  let server: import('node:http').Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  let svc: typeof import('../server/services/paymentService');
  let credits: typeof import('../server/services/creditService');
  let badDebt: typeof import('../server/services/badDebtService');
  let ledger: typeof import('../server/services/allocationLedger');
  const realFetch = globalThis.fetch;
  const id = (s: string) => `${ws}_${s}`;
  const all = async <T>(collection: string) => (await db.collection(collection).where('workspaceId', '==', ws).get()).docs.map(d => ({ ...d.data(), id: d.id }) as T);

  before(async () => {
    process.env.DATABASE_URL = url;
    svc = await import('../server/services/paymentService');
    credits = await import('../server/services/creditService');
    badDebt = await import('../server/services/badDebtService');
    ledger = await import('../server/services/allocationLedger');
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, name: 'GapTax', currency: 'USD', timezone: 'UTC', members: [OWNER] });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: OWNER, email: 'owner@gaptax.test' }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    app.use('/api/v1/transactions', transactionRouter);
    app.use('/api/v1/documents', (await import('../server/routes/documentPostRoutes')).documentPostRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    // the app's own posting code calls the API by path: send those calls to this server, as the owner
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (!target.startsWith('/')) return realFetch(input, init);
      return realFetch(`${base}${target}`, { ...init, headers: { ...(init?.headers as Record<string, string> || {}), 'x-test-uid': OWNER } });
    }) as typeof fetch;
    const account = (key: string, name: string, type: string, category = '') =>
      db.collection('chartAccounts').doc(id(key)).set({ workspaceId: ws, uid: OWNER, name, type, category });
    await account('bank', 'Bank', 'asset', 'Cash');
    await account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    await account('rev', 'Sales Revenue', 'income', 'Revenue');
    await account('tax', 'Sales Tax Payable', 'liability', 'Taxes');
    await account('bad', 'Bad Debt Expense', 'expense', 'Operating Expenses');
    const res = await realFetch(`${base}/api/v1/workspaces/${ws}/import-records`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': OWNER },
      body: JSON.stringify({ kind: 'customers', rows: [{ name: 'Acme' }] }),
    });
    assert.equal(res.status, 200, await res.text());
  });

  after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    for (const table of ['paymentAllocations', 'allocationOperations', 'idempotencyKeys', 'transactions', 'payments', 'invoices', 'creditNotes', 'customers', 'chartAccounts', 'auditLogs', 'numberingSeries', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
    }
    const { getSupabase } = await import('../lib/db/client');
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
    await db.terminate();
  });

  test('T4: the real invoice posting writes the document tax; the return over committed records agrees', async () => {
    const { postInvoiceLedger } = await import('../services/ledgerPost/invoicePosting');
    const accounts = await all<import('../types').ChartAccount>('chartAccounts');
    const customerId = (await all<{ id: string }>('customers'))[0].id;
    const revId = accounts.find(a => a.name === 'Sales Revenue')!.id;
    const invoiceId = id('INV-T');
    const invoiceData = {
      id: invoiceId, workspaceId: ws, uid: OWNER, number: 'INV-T', customerId, customerName: 'Acme',
      date: '2026-10-01', dueDate: '2026-10-31', status: 'sent' as const,
      amountCents: 12000, amountPaidCents: 0, currency: 'USD', taxVersion: 2, taxAmountCents: 2000,
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: revId }],
    };
    await postInvoiceLedger(invoiceId, invoiceData as never, ws, OWNER,
      { collection: 'invoices', docId: invoiceId, action: 'create', data: invoiceData },
      { accounts, lockDate: null, uid: OWNER, inventory: [], transactions: await all<import('../types').Transaction>('transactions'),
        workspaces: [{ id: ws, uid: OWNER, name: 'GapTax', currency: 'USD' } as import('../types').Workspace] });

    // 1. the invoice calculation: the committed document carries the tax
    const committed = (await db.collection('invoices').doc(invoiceId).get()).data()!;
    assert.equal(committed.taxAmountCents, 2000, 'the committed invoice carries 20.00 tax');
    assert.equal(committed.amountCents, 12000, 'the committed invoice owes 120.00');
    assert.equal(calculateDocumentTax(committed), 2000, 'the shared money rules read the same tax');
    assert.equal(calculateDocumentNet(committed), 10000, 'the shared money rules read the same net');

    // 2. the persisted journal tax: the accrual the posting wrote holds it
    const entries = await all<import('../types').Transaction>('transactions');
    const accrual = entries.find(t => t.metadata?.invoiceId === invoiceId && t.metadata?.type === 'invoice-accrual')!;
    assert.ok(accrual, 'the posting wrote an accrual entry');
    const taxLine = (accrual.lines || []).find(l => l.accountId === id('tax'))!;
    assert.equal(Math.abs(taxLine.amountCents), 2000, 'tax payable holds the document tax');
    assert.equal((accrual.lines || []).reduce((s, l) => s + l.amountCents, 0), 0, 'the accrual is balanced');

    // 3. the tax-report output over the committed records (not hand-fed figures)
    const committedInvoices = await all<Record<string, unknown>>('invoices');
    const ret = computeTaxReturn({
      startDate: '2026-10-01', endDate: '2026-10-31',
      sales: committedInvoices.map(inv => ({
        id: String(inv.id), date: String(inv.date), status: String(inv.status), currency: String(inv.currency || 'USD'),
        exchangeRate: Number(inv.exchangeRate || 1), taxTreatment: 'standard' as const,
        netCents: Number(inv.amountCents) - Number(inv.taxAmountCents || 0), taxCents: Number(inv.taxAmountCents || 0),
      })),
      purchases: [],
    });
    assert.equal(ret.sales.standard.netCents, 10000, 'the return counts the committed net');
    assert.equal(ret.sales.standard.taxCents, 2000, 'the return counts the committed tax');
    assert.equal(ret.documentCount, 1);

    // settle: pay 60.00, credit 30.00, write off 30.00 — the books still balance
    await svc.createPaymentAtomic(db, {
      workspaceId: ws, uid: OWNER, paymentDate: '2026-10-10', amountCents: 6000,
      cashAccountId: id('bank'), customerId, entityName: 'Acme',
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 6000 }],
    });
    // the credit as issuance writes it: DR Sales Returns 30.00 / CR A/R 30.00,
    // with the entry the server requires before a credit can be applied
    await db.collection('creditNotes').doc(id('CN-T')).set({
      workspaceId: ws, uid: OWNER, customerId, number: 'CN-T', date: '2026-10-05',
      status: 'open', currency: 'USD', amountCents: 3000, remainingCents: 3000,
    });
    await db.collection('transactions').doc(id('CN-T-posting')).set({
      workspaceId: ws, uid: OWNER, date: '2026-10-05', description: 'Credit CN-T', status: 'completed',
      type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 3000,
      metadata: { creditNoteId: id('CN-T'), type: 'credit-note-issuance' },
      lines: [
        { accountId: id('rev'), accountName: 'Sales Revenue', amountCents: 3000 },
        { accountId: id('ar'), accountName: 'Accounts Receivable', amountCents: -3000 },
      ],
    });
    await credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: OWNER, creditId: id('CN-T'), documentId: invoiceId, amountCents: 3000, date: '2026-10-12' });
    await badDebt.writeOffInvoice(db, { workspaceId: ws, uid: OWNER, invoiceId, date: '2026-10-15' });

    const inv = (await db.collection('invoices').doc(invoiceId).get()).data()!;
    assert.equal(inv.amountPaidCents, 9000, '60.00 paid + 30.00 credit; the 30.00 written off is separate');
    assert.equal(inv.writtenOffCents, 3000);
    assert.equal(inv.status, 'paid');
    const rows = await ledger.allocationsOf(db, null, ws, invoiceId);
    assert.equal(rows.reduce((s, r) => s + r.amountCents, 0), inv.amountPaidCents + inv.writtenOffCents, 'rows agree with paid plus written off');

    // every entry balanced; A/R nets to zero (120.00 − 60.00 − 30.00 − 30.00)
    const txs = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
    for (const t of txs) {
      assert.equal((t.lines as Array<{ amountCents: number }>).reduce((s, l) => s + l.amountCents, 0), 0, `entry ${t.id} is balanced`);
    }
    const arBalance = txs.flatMap(t => (t.lines as Array<{ accountId: string; amountCents: number }>))
      .filter(l => l.accountId === id('ar')).reduce((s, l) => s + l.amountCents, 0);
    assert.equal(arBalance, 0, 'receivables cleared: the invoice is fully settled');
    const badBalance = txs.flatMap(t => (t.lines as Array<{ accountId: string; amountCents: number }>))
      .filter(l => l.accountId === id('bad')).reduce((s, l) => s + l.amountCents, 0);
    assert.equal(badBalance, 3000, 'bad debt expense holds the written-off 30.00');
    const bankBalance = txs.flatMap(t => (t.lines as Array<{ accountId: string; amountCents: number }>))
      .filter(l => l.accountId === id('bank')).reduce((s, l) => s + l.amountCents, 0);
    assert.equal(bankBalance, 6000, 'cash holds the 60.00 received');
  });
});
