/**
 * #1319 ANY-10 on the real database, through the route the screens use. A shop collects $8.00 of sales tax and pays its
 * supplier $4.00: in the United States it owes the state all $8.00 and its goods cost $54.00; where there is VAT it owes
 * $4.00 and the goods cost $50.00. The return and the tax summary say what the ledger says, a supplier's credit goes back
 * the way the bill came in, and a bill posted before the fix is put right once by the tax recompute.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { executeRegisteredReport } from '../server/services/registeredReportsService';
import { recomputeDocumentTax } from '../areas/tax/server/taxRecomputeService';
import { computeWorkspaceTaxReturn } from '../areas/tax/server/taxReturnService';

const url = process.env.LF_TEST_DATABASE_URL;
const US = { taxProfiles: { books: { place: { country: 'US', state: 'OH' }, registrations: [{ kind: 'sales_tax', number: '1', place: { country: 'US', state: 'OH' }, filing: 'quarterly' }] } } };
const VAT = { currency: 'EUR', taxProfiles: { books: { place: { country: 'IE' }, registrations: [{ kind: 'vat', number: 'IE1', place: { country: 'IE' }, filing: 'bimonthly' }] } } };
const DAY = '2026-10-21';

describe('tax on supplier bills, by country (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const OWNER = `owner-${crypto.randomUUID()}`;
  const made: string[] = [];
  let db: Firestore; let server: Server; let base = '';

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
    for (const table of ['transactions', 'invoices', 'bills', 'vendorCredits', 'chartAccounts', 'idempotencyKeys', 'auditLogs']) await db.pool.query(`delete from public."${table}" where workspace_id = any($1)`, [made]).catch(() => {});
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  async function books(over: Record<string, unknown>) {
    const id = `ptx-${crypto.randomUUID()}`; made.push(id);
    const currency = String(over.currency || 'USD');
    await db.doc(`workspaces/${id}`).set({ uid: OWNER, name: 'Copper Kettle Kitchenware', members: [OWNER], roles: { [OWNER]: 'owner' }, currency: 'USD', timezone: 'UTC', ...over });
    for (const [code, name, type, category] of [['1000', 'Bank', 'asset', 'Cash'], ['1100', 'Accounts Receivable', 'asset', 'Receivables'], ['2000', 'Accounts Payable', 'liability', 'Payables'], ['2100', 'Sales Tax Payable', 'liability', 'Taxes'], ['4000', 'Sales', 'income', 'Income'], ['5000', 'Kitchen Goods', 'expense', 'Expense']]) {
      await db.doc(`chartAccounts/${id}-${code}`).set({ id: `${id}-${code}`, workspaceId: id, code, name, type, category });
    }
    const post = async (type: string, name: string, data: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/documents/${type}/${id}-${name}/post`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: id, action: 'create', data: { id: `${id}-${name}`, workspaceId: id, number: name, date: DAY, dueDate: '2026-11-20', currency, taxVersion: 2, taxTreatment: 'standard', ...data } }),
      });
      assert.equal(res.status, 200, await res.text());
    };
    const balances = async () => Object.fromEntries((await db.pool.query(
      'select account_id, sum(amount_cents)::int as cents from public.transaction_lines where workspace_id = $1 group by 1 having sum(amount_cents) <> 0', [id],
    )).rows.map(row => [String(row.account_id).slice(-4), row.cents]));
    const boxes = async () => {
      const { boxes: rows } = await computeWorkspaceTaxReturn(db, id, '2026-10-01', '2026-10-31');
      return ['1', '4', '5', '7'].map(key => rows.find(box => box.key === key)?.cents);
    };
    return { id, post, balances, boxes };
  }
  const sale = { customerId: 'c', customerName: 'Fern Cafe', status: 'sent', amountCents: 10_800, taxAmountCents: 800, items: [{ id: '1', description: 'Pans', quantity: 1, rateCents: 10_000, amountCents: 10_000 }] };
  const purchase = (id: string) => ({ vendorId: 'v', vendorName: 'Tin & Copper Supply', status: 'pending', amountCents: 5_400, taxAmountCents: 400, splits: [{ accountId: `${id}-5000`, amountCents: 5_000, description: 'Stock' }] });
  const authorize = async (id: string) => { const wsDoc = await db.doc(`workspaces/${id}`).get(); return { wsDoc, data: wsDoc.data()! }; };
  const summary = async (id: string) => (await executeRegisteredReport({ db, authorize }, { uid: OWNER } as never, id, 'tax-summary', { startDate: '2026-10-01', endDate: '2026-10-31' })).metadata as Record<string, unknown>;

  test('a supplier\'s credit with tax, for a bill that had none: the books and the return say the same', async () => {
    const credit = (id: string) => ({ vendorId: 'v', vendorName: 'Tin & Copper Supply', billId: `${id}-B1`, status: 'open', amountCents: 1_080, remainingCents: 1_080, taxAmountCents: 80 });
    // where there is VAT the 0.80 is owed back and the goods cost 50.00 − 10.00; in the United States all 10.80 comes off the cost
    // and box 7 counts purchases without tax: 50.00 − 10.00
    for (const [over, tax, cost, returned] of [[VAT, -80, 4_000, [0, -80, 80, 4_000]], [US, undefined, 3_920, [0, 0, 0, 4_000]]] as const) {
      const b = await books(over);
      await b.post('bills', 'B1', { ...purchase(b.id), amountCents: 5_000, taxAmountCents: 0 });
      await b.post('vendorCredits', 'VC1', credit(b.id));
      const held = await b.balances();
      assert.deepEqual([held['2100'], held['5000'], held['2000']], [tax, cost, -3_920]);
      assert.deepEqual(await b.boxes(), returned);
    }
  });

  test('United States: all the tax collected is owed and the goods cost what was paid for them', async () => {
    const us = await books(US);
    await us.post('invoices', 'INV-1', sale);
    await us.post('bills', 'BILL-1', purchase(us.id));
    assert.deepEqual(await us.balances(), { 1100: 10_800, 2000: -5_400, 2100: -800, 4000: -10_000, 5000: 5_400 });
    assert.deepEqual(await us.boxes(), [800, 0, 800, 5_000]);
    const told = await summary(us.id);
    assert.deepEqual([told.outputTaxCents, told.inputTaxCents, told.recoverableInputTaxCents, told.inputTaxInCostCents, told.netTaxLiabilityCents, told.documentCount], [800, 400, 0, 400, 800, 2]);

    // half the goods go back: the cost falls by all of it, and what is owed to the state does not move
    await us.post('vendorCredits', 'VC-1', { vendorId: 'v', vendorName: 'Tin & Copper Supply', status: 'open', billId: `${us.id}-BILL-1`, amountCents: 2_700, remainingCents: 2_700, taxAmountCents: 200 });
    assert.deepEqual(await us.balances(), { 1100: 10_800, 2000: -2_700, 2100: -800, 4000: -10_000, 5000: 2_700 });
    assert.deepEqual(await us.boxes(), [800, 0, 800, 2_500]);
  });

  test('where there is VAT nothing changes: it is claimed back on the bill and given back on the credit', async () => {
    const vat = await books(VAT);
    await vat.post('invoices', 'INV-1', sale);
    await vat.post('bills', 'BILL-1', purchase(vat.id));
    assert.deepEqual(await vat.balances(), { 1100: 10_800, 2000: -5_400, 2100: -400, 4000: -10_000, 5000: 5_000 });
    assert.deepEqual(await vat.boxes(), [800, 400, 400, 5_000]);
    const told = await summary(vat.id);
    assert.deepEqual([told.outputTaxCents, told.inputTaxCents, told.recoverableInputTaxCents, told.inputTaxInCostCents, told.netTaxLiabilityCents], [800, 400, 400, 0, 400]);
    await vat.post('vendorCredits', 'VC-1', { vendorId: 'v', vendorName: 'Tin & Copper Supply', status: 'open', billId: `${vat.id}-BILL-1`, amountCents: 2_700, remainingCents: 2_700, taxAmountCents: 200 });
    assert.deepEqual(await vat.balances(), { 1100: 10_800, 2000: -2_700, 2100: -600, 4000: -10_000, 5000: 2_500 });
  });

  test('a bill posted before the country was known: its credit follows the bill, and the recompute puts the rest right once', async () => {
    const late = await books({});
    await late.post('invoices', 'INV-1', sale);
    await late.post('bills', 'BILL-1', purchase(late.id));
    await late.post('bills', 'BILL-2', purchase(late.id));
    assert.equal((await late.balances())['2100'], undefined, 'two bills hid all the tax that is owed');
    await db.doc(`workspaces/${late.id}`).update(US);

    await late.post('vendorCredits', 'VC-1', { vendorId: 'v', vendorName: 'Tin & Copper Supply', status: 'open', billId: `${late.id}-BILL-2`, amountCents: 5_400, remainingCents: 5_400, taxAmountCents: 400 });
    assert.equal((await late.balances())['2100'], -400, 'the credit took back what its bill had put there');

    const run = () => recomputeDocumentTax(db, { workspaceId: late.id, uid: OWNER, apply: true, date: DAY, documentIds: [`${late.id}-BILL-1`] } as Parameters<typeof recomputeDocumentTax>[1]);
    const first = await run();
    assert.deepEqual([first.failed, first.posted.length], [[], 1]);
    const right = await late.balances();
    assert.deepEqual([right['2100'], right['5000']], [-800, 5_400]);
    assert.equal((await run()).posted.length, 0, 'running it again changes nothing');
  });
});
