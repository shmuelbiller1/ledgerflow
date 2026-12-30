/**
 * TB-20: purchase tax stays in a bill's cost when the books' setting says it cannot be reclaimed (US sales tax),
 * but the tax summary still shows it as tax on purchases and the net tax owed is not lowered. Where VAT/GST can
 * be reclaimed, tax is a separate tax line and the cost leaves it out.
 *
 * Worked figures, USD books, invoice net 100.00 + tax 8.00, bill net 50.00 + tax 4.00:
 * - US sales tax: bill expense 54.00, no input tax line, summary output 8.00, purchase tax 4.00, tax in cost 4.00,
 *   recoverable 0.00, net tax owed 8.00; return box 4 = 0.00, box 5 = 8.00, box 7 = 50.00.
 * - VAT: bill expense 50.00 and a separate tax line 4.00, summary output 8.00, purchase tax 4.00, recoverable 4.00,
 *   tax in cost 0.00, net tax owed 4.00; return box 4 = 4.00, box 5 = 4.00, box 7 = 50.00.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { executeRegisteredReport } from '../server/services/registeredReportsService';
import { computeWorkspaceTaxReturn } from '../areas/tax/server/taxReturnService';
import { buildTaxReturn, taxByRate, type TaxableDocument } from '../lib/taxReturnDocs';
import { shapeAgentToolResult } from '../server/services/assistantFieldPolicy';
import { documentLabelShares } from '../areas/reports/server/documentLabelShares';
import { MemoryDb } from './helpers/commandTestUtils';
import type { ResolvedLabelExpression } from '../lib/labelExpression';

const US = { taxProfiles: { books: { place: { country: 'US', state: 'OH' }, registrations: [{ kind: 'sales_tax', number: '1', place: { country: 'US', state: 'OH' }, filing: 'quarterly' }] } } };
const VAT = { taxProfiles: { books: { place: { country: 'IE' }, registrations: [{ kind: 'vat', number: 'IE1', place: { country: 'IE' }, filing: 'bimonthly' }] } } };
const DAY = '2026-10-21';

const billDoc = { id: 'b', status: 'pending', date: '2026-10-05', currency: 'USD', amountCents: 5_400, taxAmountCents: 400, taxVersion: 2 } as unknown as TaxableDocument;
const period = { startDate: '2026-10-01', endDate: '2026-10-31', baseCurrency: 'USD' };
const box = (boxes: Array<{ key: string; cents: number }>, key: string) => boxes.find(b => b.key === key)?.cents;

describe('TB-20: purchase tax in the tax summary', () => {
  test('non-reclaimable purchase tax shows as tax without lowering net tax owed', () => {
    const ret = buildTaxReturn({ invoices: [], bills: [billDoc], claimable: () => false, ...period });
    assert.deepEqual([ret.purchases.standard.netCents, ret.purchases.standard.taxCents], [5_000, 400]);
    assert.deepEqual(['4', '5', '7'].map(key => box(ret.boxes, key)), [0, 0, 5_000]);
    const rates = taxByRate({ invoices: [], bills: [billDoc], claimable: () => false, ...period });
    assert.deepEqual(rates.map(r => [r.purchasesNetCents, r.purchasesTaxCents, r.purchasesTaxInCostCents, r.netTaxCents]), [[5_000, 400, 400, 0]]);
  });

  test('claimable purchase tax is separate income tax and lowers net tax owed', () => {
    const ret = buildTaxReturn({ invoices: [], bills: [billDoc], claimable: () => true, ...period });
    assert.deepEqual([ret.purchases.standard.netCents, ret.purchases.standard.taxCents], [5_000, 400]);
    assert.deepEqual(['4', '5', '7'].map(key => box(ret.boxes, key)), [400, -400, 5_000]);
    const rates = taxByRate({ invoices: [], bills: [billDoc], claimable: () => true, ...period });
    assert.deepEqual(rates.map(r => [r.purchasesNetCents, r.purchasesTaxCents, r.purchasesTaxInCostCents ?? 0, r.netTaxCents]), [[5_000, 400, 0, -400]]);
  });

  test('non-claimable tax on an exempt, out-of-scope or reverse-charge bill never becomes negative input tax', () => {
    for (const treatment of ['exempt', 'out_of_scope'] as const) {
      const doc = { ...billDoc, taxTreatment: treatment } as TaxableDocument;
      const ret = buildTaxReturn({ invoices: [], bills: [doc], claimable: () => false, ...period });
      assert.deepEqual(['4', '5'].map(key => box(ret.boxes, key)), [0, 0], `${treatment} purchase tax is not reclaimable and not taken off twice`);
    }
    const reverse = { ...billDoc, taxTreatment: 'reverse_charge', selfAssessedTaxCents: 400 } as TaxableDocument;
    const ret = buildTaxReturn({ invoices: [], bills: [reverse], claimable: () => false, ...period });
    assert.deepEqual(['2', '4', '5'].map(key => box(ret.boxes, key)), [400, 0, 400], 'reverse-charge tax the buyer owes stays owed and is not reclaimed');
  });

  test('Flo per-tax rows separate tax charged from tax that adds to tax owed', () => {
    const body = {
      rows: [
        { cells: { direction: 'Input Tax (Purchases)', taxName: 'Ohio 8%', documentCount: 1, taxableBaseCents: 5_000, taxCents: -400, claimableTaxCents: 0 } },
        { cells: { direction: 'Input Tax (Purchases)', taxName: 'VAT 20%', documentCount: 1, taxableBaseCents: 5_000, taxCents: -400, claimableTaxCents: -400 } },
      ],
      metadata: { outputTaxCents: 800, inputTaxCents: 800, recoverableInputTaxCents: 400, inputTaxInCostCents: 400, netTaxLiabilityCents: 400 },
    };
    const shaped = shapeAgentToolResult('run_report', body, 'registry/tax-summary') as { taxes: Array<Record<string, unknown>> };
    assert.deepEqual(shaped.taxes.map(t => [t.addsToTaxOwedCents, t.taxChargedCents, t.claimableTaxCents]), [[0, -400, 0], [-400, -400, -400]]);
  });

  test('a purchase row without a claimable figure never tells Flo it lowers tax owed', () => {
    const body = {
      rows: [{ cells: { direction: 'Input Tax (Purchases)', taxName: 'Ohio 8%', documentCount: 1, taxableBaseCents: 5_000, taxCents: -400 } }],
      metadata: { outputTaxCents: 0, inputTaxCents: 400, recoverableInputTaxCents: 0, inputTaxInCostCents: 400, netTaxLiabilityCents: 0 },
    };
    const shaped = shapeAgentToolResult('run_report', body, 'registry/tax-summary') as { taxes: Array<Record<string, unknown>> };
    assert.deepEqual(shaped.taxes.map(t => [t.addsToTaxOwedCents, t.claimableTaxCents]), [[0, 0]]);
  });

  test('ask_books figures are read from the nested answer object agentOperations returns', () => {
    const shaped = shapeAgentToolResult('ask_books', {
      question: 'What tax do I owe?', today: '2026-10-21', reading: { sense: 'owed' },
      answer: { totalCents: 12_345, answerCents: -12_345, sense: 'owed' },
    }, undefined) as { answer: unknown };
    assert.deepEqual(shaped.answer, { answerCents: -12_345 }, 'the nested figure reaches the model instead of answer: null');
  });

  test('a vendor credit without splits shares its tax over the labels its entry took back', async () => {
    // non-reclaimable credit: its entry has no tax line (the tax stays in the cost taken back), and
    // the credit itself carries no splits. The entry's payable lines carry the bill's Location label,
    // so the credit's tax belongs there too, not on Unassigned.
    const db = new MemoryDb();
    const ws = 'ws-labels';
    db.seed(`chartAccounts/${ws}-ap`, { id: `${ws}-ap`, workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables' });
    db.seed(`chartAccounts/${ws}-expense`, { id: `${ws}-expense`, workspaceId: ws, name: 'Kitchen Goods', type: 'expense', category: 'Expense' });
    db.seed('transactions/vc-entry', {
      id: 'vc-entry', workspaceId: ws, status: 'completed', type: 'actual', currency: 'USD', exchangeRate: 1,
      metadata: { type: 'vendor-credit-issuance', vendorCreditId: 'vc1' },
      lines: [
        { accountId: `${ws}-ap`, amountCents: 5_400, debitCents: 5_400, creditCents: 0, description: 'Accounts payable — Tin & Copper', dimensions: { location: 'North' } },
        { accountId: `${ws}-expense`, amountCents: -5_400, debitCents: 0, creditCents: 5_400, description: 'Stock returned', dimensions: { location: 'North' } },
      ],
    });
    const labels = {
      clauses: [{ dimensionId: 'location', dimensionName: 'Location', values: ['North'], keys: new Set(['north']), exclude: false, beneath: false, expandedCount: 0 }],
      text: 'Location is North', description: 'Location is North', nodes: [],
    } as unknown as ResolvedLabelExpression;
    const shares = await documentLabelShares(db as never, ws, { currency: 'USD' }, labels);
    const credit = { id: 'vc1', amountCents: 5_400 } as never;
    assert.deepEqual(
      shares.ofTax('vendorCredits', credit, { totalCents: 5_400, taxableCents: 5_000, taxCents: 400 }, []),
      { taxableCents: 5_000, taxCents: 400 },
      'the credited tax sits under the bill branch its payable lines carry',
    );
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('TB-20: bill expense and tax summary under each books setting (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const OWNER = `owner-${crypto.randomUUID()}`;
  const made: string[] = [];
  let db: Firestore;
  let server: Server;
  let base = '';

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb();
    const express = (await import('express')).default;
    const { documentRouter } = await import('../server/routes/documentRoutes');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: OWNER }; next(); });
    app.use('/api/v1/documents', documentRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'invoices', 'bills', 'vendorCredits', 'chartAccounts', 'idempotencyKeys', 'auditLogs']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [made]).catch(() => undefined);
    }
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  async function books(over: Record<string, unknown>) {
    const id = `tb20-${crypto.randomUUID()}`;
    made.push(id);
    await db.doc(`workspaces/${id}`).set({ uid: OWNER, name: 'TB20 Books', members: [OWNER], roles: { [OWNER]: 'owner' }, currency: 'USD', timezone: 'UTC', ...over });
    for (const [code, name, type, category] of [['1000', 'Bank', 'asset', 'Cash'], ['1100', 'Accounts Receivable', 'asset', 'Receivables'], ['2000', 'Accounts Payable', 'liability', 'Payables'], ['2100', 'Sales Tax Payable', 'liability', 'Taxes'], ['4000', 'Sales', 'income', 'Income'], ['5000', 'Kitchen Goods', 'expense', 'Expense']]) {
      await db.doc(`chartAccounts/${id}-${code}`).set({ id: `${id}-${code}`, workspaceId: id, code, name, type, category });
    }
    const post = async (type: string, name: string, data: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/documents/${type}/${id}-${name}/post`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: id, action: 'create', data: { id: `${id}-${name}`, workspaceId: id, number: name, date: DAY, dueDate: '2026-11-20', currency: 'USD', taxVersion: 2, taxTreatment: 'standard', ...data } }),
      });
      assert.equal(res.status, 200, await res.text());
    };
    const balances = async () => Object.fromEntries((await db.pool.query(
      'select account_id, sum(amount_cents)::int as cents from public.transaction_lines where workspace_id = $1 group by 1 having sum(amount_cents) <> 0', [id],
    )).rows.map(row => [String(row.account_id).slice(-4), row.cents]));
    const billLines = async (billId: string) => {
      const rows = (await db.collection('transactions').where('workspaceId', '==', id).get()).docs.map(d => d.data());
      const accrual = rows.find(t => t.metadata?.billId === billId && t.metadata?.type === 'bill-accrual')!;
      return accrual.lines as Array<{ accountId: string; amountCents: number; description?: string }>;
    };
    const summary = async () => {
      const wsDoc = await db.doc(`workspaces/${id}`).get();
      const result = await executeRegisteredReport({ db, authorize: async () => ({ wsDoc, data: wsDoc.data()! }) }, { uid: OWNER } as never, id, 'tax-summary', { startDate: '2026-10-01', endDate: '2026-10-31' });
      return { rows: result.rows as unknown as Array<{ cells: Record<string, unknown> }>, metadata: result.metadata as Record<string, unknown> };
    };
    return { id, post, balances, billLines, summary };
  }

  const sale = { customerId: 'c', customerName: 'Fern Cafe', status: 'sent', amountCents: 10_800, taxAmountCents: 800, items: [{ id: '1', description: 'Pans', quantity: 1, rateCents: 10_000, amountCents: 10_000 }] };
  const purchase = (id: string) => ({ vendorId: 'v', vendorName: 'Tin & Copper Supply', status: 'pending', amountCents: 5_400, taxAmountCents: 400, splits: [{ accountId: `${id}-5000`, amountCents: 5_000, description: 'Stock' }] });

  test('US sales tax cannot be reclaimed: cost is 54.00, summary shows 4.00 purchase tax, net owed stays 8.00', async () => {
    const b = await books(US);
    await b.post('invoices', 'INV-1', sale);
    await b.post('bills', 'BILL-1', purchase(b.id));

    const held = await b.balances();
    assert.deepEqual([held['5000'], held['2100'], held['2000']], [5_400, -800, -5_400], 'bill expense includes 4.00 tax; tax account holds only output tax');
    const lines = await b.billLines(`${b.id}-BILL-1`);
    assert.deepEqual(lines.filter(l => /^Input tax recoverable on Bill /.test(l.description || '')), [], 'no separate input tax line');
    assert.equal(lines.find(l => l.accountId === `${b.id}-5000`)?.amountCents, 5_400, 'expense line includes the 4.00 tax');

    const { rows, metadata } = await b.summary();
    const input = rows.find(r => r.cells.direction === 'Input Tax (Purchases)');
    assert.ok(input, 'tax summary has a purchase tax row');
    assert.deepEqual([input.cells.taxableBaseCents, input.cells.taxCents], [5_000, -400], 'purchase tax is shown as tax');
    assert.deepEqual(
      [metadata.outputTaxCents, metadata.inputTaxCents, metadata.recoverableInputTaxCents, metadata.inputTaxInCostCents, metadata.netTaxLiabilityCents],
      [800, 400, 0, 400, 800],
      'purchase tax is counted; only recoverable tax lowers what is owed',
    );

    const ret = await computeWorkspaceTaxReturn(db, b.id, '2026-10-01', '2026-10-31');
    assert.deepEqual([ret.purchases.standard.netCents, ret.purchases.standard.taxCents], [5_000, 400]);
    assert.deepEqual(['1', '4', '5', '7'].map(key => box(ret.boxes, key)), [800, 0, 800, 5_000]);
  });

  test('VAT can be reclaimed: cost is 50.00, separate tax line 4.00, summary shows 4.00 and net owed 4.00', async () => {
    const b = await books(VAT);
    await b.post('invoices', 'INV-1', sale);
    await b.post('bills', 'BILL-1', purchase(b.id));

    const held = await b.balances();
    assert.deepEqual([held['5000'], held['2100'], held['2000']], [5_000, -400, -5_400], 'bill expense excludes tax; tax line carries it');
    const lines = await b.billLines(`${b.id}-BILL-1`);
    const inputTax = lines.find(l => /^Input tax recoverable on Bill /.test(l.description || ''));
    assert.equal(inputTax?.amountCents, 400, 'claimable tax is a separate tax line');
    assert.equal(lines.find(l => l.accountId === `${b.id}-5000`)?.amountCents, 5_000, 'expense line leaves tax out');

    const { rows, metadata } = await b.summary();
    const input = rows.find(r => r.cells.direction === 'Input Tax (Purchases)');
    assert.ok(input, 'tax summary has a purchase tax row');
    assert.deepEqual([input.cells.taxableBaseCents, input.cells.taxCents], [5_000, -400], 'claimable purchase tax is shown as tax');
    assert.deepEqual(
      [metadata.outputTaxCents, metadata.inputTaxCents, metadata.recoverableInputTaxCents, metadata.inputTaxInCostCents, metadata.netTaxLiabilityCents],
      [800, 400, 400, 0, 400],
      'recoverable purchase tax lowers what is owed',
    );

    const ret = await computeWorkspaceTaxReturn(db, b.id, '2026-10-01', '2026-10-31');
    assert.deepEqual([ret.purchases.standard.netCents, ret.purchases.standard.taxCents], [5_000, 400]);
    assert.deepEqual(['1', '4', '5', '7'].map(key => box(ret.boxes, key)), [800, 400, 400, 5_000]);
  });
});
