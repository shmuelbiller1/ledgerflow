/**
 * AI #3 item 7: input (purchase) tax on vendor bills, including tax carried on bill lines.
 * A taxed bill posts expense at net, input tax to a recoverable asset and payable at gross;
 * a no-tax bill posts as before; a part-paid taxed bill keeps the right balances; foreign
 * currency keeps cents right; the tax summary counts purchase tax as input tax.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/firestore';
import { startDocumentRoutes, type DocumentRoutes } from './helpers/pgLedgerFixture';
import { postBillLedger } from '../services/ledgerPost/billPosting';
import type { LedgerPostContext } from '../services/ledgerPost/postingCore';
import { lineAmount } from '../lib/txFilters';
import { calculateDocumentTax } from '../lib/documentMath';
import { totalDifference } from '../lib/documentItemsCheck';
import { planLineTaxes } from '../areas/tax/domain/lineTax';
import { makeChartAccount } from './fixtures';
import type { Transaction, Workspace } from '../types';

const accounts = [
  makeChartAccount({ id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' }),
  makeChartAccount({ id: 'exp', name: 'Office Supplies', type: 'expense', code: '5000' }),
  makeChartAccount({ id: 'input', name: 'Input Tax Recoverable', type: 'asset', category: 'Tax', code: '1300' }),
  makeChartAccount({ id: 'exp2', name: 'Postage', type: 'expense', code: '5010' }),
  makeChartAccount({ id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory', code: '1400' }),
  makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash', code: '1000' }),
];

function captureContext(): LedgerPostContext {
  return {
    accounts, transactions: [], inventory: [], lockDate: null,
    workspaces: [{ id: 'w1', uid: 'u1', name: 'W', currency: 'USD' } as Workspace],
    capture: [],
  };
}

function posted(ctx: LedgerPostContext): Transaction[][] {
  return (ctx.capture || []).map(row => row.txs as unknown as Transaction[]);
}

const byAccount = (tx: Transaction) => Object.fromEntries(tx.lines.map(line => [line.accountId, lineAmount(line, tx, 'USD')]));
const balanced = (tx: Transaction) => tx.lines.reduce((sum, line) => sum + lineAmount(line, tx, 'USD'), 0) === 0;

describe('input tax on bill lines', () => {
  test('a bill line with a tax code and rate posts expense net, input tax receivable and payable gross', async () => {
    const ctx = captureContext();
    await postBillLedger('b1', {
      number: 'B-1', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'pending',
      currency: 'USD', amountCents: 12000, pricesIncludeTax: false,
      splits: [{ accountId: 'exp', amountCents: 10000, description: 'Paper', taxRate: 20, taxCodeId: 'vat20', taxTreatment: 'standard' }],
    }, 'w1', 'u1', undefined, ctx);
    const [accrual] = posted(ctx)[0];
    assert.deepEqual(byAccount(accrual), { exp: 10000, input: 2000, ap: -12000 });
    assert.equal(balanced(accrual), true, 'trial balance balances');
    const taxLine = accrual.lines.find(line => line.accountId === 'input');
    assert.match(String(taxLine?.description), /Input tax recoverable on Bill B-1/);
  });

  test('a bill with no tax posts exactly as before', async () => {
    const ctx = captureContext();
    await postBillLedger('b0', {
      number: 'B-0', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'pending',
      currency: 'USD', amountCents: 5000,
      splits: [{ accountId: 'exp', amountCents: 5000, description: 'Paper' }],
    }, 'w1', 'u1', undefined, ctx);
    const [accrual] = posted(ctx)[0];
    assert.deepEqual(byAccount(accrual), { exp: 5000, ap: -5000 });
    assert.equal(accrual.lines.some(line => line.accountId === 'input'), false);
    assert.equal(balanced(accrual), true);
  });

  test('a part-paid taxed bill keeps net expense, input tax, and the remaining payable', async () => {
    const ctx = captureContext();
    await postBillLedger('b2', {
      number: 'B-2', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'partially_paid',
      amountPaidCents: 3000, currency: 'USD', amountCents: 12000, pricesIncludeTax: false,
      splits: [{ accountId: 'exp', amountCents: 10000, description: 'Paper', taxRate: 20, taxTreatment: 'standard' }],
    }, 'w1', 'u1', undefined, ctx);
    const txs = posted(ctx)[0];
    assert.equal(txs.length, 2, 'accrual and payment');
    const total: Record<string, number> = {};
    for (const tx of txs) {
      assert.equal(balanced(tx), true);
      for (const [account, cents] of Object.entries(byAccount(tx))) total[account] = (total[account] || 0) + cents;
    }
    assert.deepEqual(total, { exp: 10000, input: 2000, ap: -9000, cash: -3000 });
    assert.equal(Object.values(total).reduce((sum, cents) => sum + cents, 0), 0);
  });

  test('a foreign-currency taxed bill follows the bill rate with exact cents', async () => {
    assert.equal(calculateDocumentTax({ amountCents: 12001, taxAmountCents: undefined, pricesIncludeTax: false, splits: [{ amountCents: 10001, taxRate: 20 }] }), 2000);
    const ctx = captureContext();
    await postBillLedger('b3', {
      number: 'B-3', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'pending',
      currency: 'EUR', exchangeRate: 1.1, amountCents: 12001, pricesIncludeTax: false,
      splits: [{ accountId: 'exp', amountCents: 10001, description: 'Parts', taxRate: 20, taxTreatment: 'standard' }],
    }, 'w1', 'u1', undefined, ctx);
    const [accrual] = posted(ctx)[0];
    assert.deepEqual(byAccount(accrual), { exp: 11001, input: 2200, ap: -13201 });
    assert.equal(balanced(accrual), true);
  });

  test('an entered line tax amount with no code or rate is honored unless the line is non-taxable', () => {
    const plan = planLineTaxes([{ amountCents: 10000, taxAmountCents: 2000 }], { pricesIncludeTax: false });
    assert.deepEqual([plan?.taxCents, plan?.amountCents, plan?.lines[0].netCents], [2000, 12000, 10000]);
    const inclusive = planLineTaxes([{ amountCents: 12000, taxAmountCents: 2000 }], { pricesIncludeTax: true });
    assert.deepEqual([inclusive?.taxCents, inclusive?.amountCents, inclusive?.lines[0].netCents], [2000, 12000, 10000]);
    const exempt = planLineTaxes([{ amountCents: 10000, taxAmountCents: 2000, taxTreatment: 'exempt' }], { pricesIncludeTax: false });
    assert.equal(exempt?.taxCents, 0, 'an explicit non-taxable treatment still wins');
  });

  test('inclusive lines with different rates post each account at its true net cost', async () => {
    const ctx = captureContext();
    await postBillLedger('b-mixed', {
      number: 'B-MIXED', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'pending',
      currency: 'USD', amountCents: 17000, pricesIncludeTax: true, taxAmountCents: 2000, taxTreatment: 'standard',
      splits: [
        { accountId: 'exp', amountCents: 12000, description: 'Paper', taxRate: 20, taxTreatment: 'standard' },
        { accountId: 'exp2', amountCents: 5000, description: 'Postage', taxTreatment: 'out_of_scope' },
      ],
    }, 'w1', 'u1', undefined, ctx);
    const [accrual] = posted(ctx)[0];
    assert.deepEqual(byAccount(accrual), { exp: 10000, exp2: 5000, input: 2000, ap: -17000 });
    assert.equal(balanced(accrual), true);
  });

  test('inclusive stock lines receive each item at its true net cost', async () => {
    const ctx = captureContext();
    await postBillLedger('b-stock', {
      number: 'B-STOCK', vendorId: 'v1', vendorName: 'Supplier', date: '2026-03-10', dueDate: '2026-04-10', status: 'pending',
      currency: 'USD', amountCents: 17000, pricesIncludeTax: true, taxAmountCents: 2000, taxTreatment: 'standard',
      splits: [
        { accountId: 'inv', itemId: 'item-a', quantity: 1, amountCents: 12000, description: 'Paper', taxRate: 20, taxTreatment: 'standard' },
        { accountId: 'inv', itemId: 'item-b', quantity: 1, amountCents: 5000, description: 'Postage', taxTreatment: 'out_of_scope' },
      ],
    }, 'w1', 'u1', undefined, ctx);
    const [accrual] = posted(ctx)[0];
    const stockIn = (accrual.metadata as { stockIn?: Array<{ itemId: string; valueCents: number }> }).stockIn;
    assert.deepEqual(stockIn?.map(row => [row.itemId, row.valueCents]), [['item-a', 10000], ['item-b', 5000]]);
    assert.deepEqual(byAccount(accrual), { inv: 15000, input: 2000, ap: -17000 });
    assert.equal(balanced(accrual), true);
  });

  test('lines plus tax that do not add up to the total are still reported by the shared check', () => {
    const off = totalDifference({ splits: [{ amountCents: 10000, taxRate: 20 }], amountCents: 11000, pricesIncludeTax: false });
    assert.equal(Math.abs(off?.differenceCents ?? 0), 1000);
    // a line code alone is resolved in the bill form / server save; the plan uses the same rule
    const plan = planLineTaxes([{ amountCents: 10000, taxCodeId: 'vat20' }], {
      pricesIncludeTax: false,
      codes: [{ id: 'vat20', name: 'VAT 20%', treatment: 'standard', components: [{ name: 'VAT', rate: 20 }] }],
    });
    assert.deepEqual([plan?.taxCents, plan?.amountCents, plan?.taxCodeId], [2000, 12000, 'vat20']);
  });
});

const url = process.env.LF_TEST_DATABASE_URL;
const VAT = { currency: 'USD', taxProfiles: { books: { place: { country: 'IE' }, registrations: [{ kind: 'vat', number: 'IE1', place: { country: 'IE' }, filing: 'bimonthly' }] } } };
const DAY = '2026-10-21';

describe('line tax on bills through the server (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let routes: DocumentRoutes;
  let OWNER = '';
  let made: string[] = [];
  let db: Firestore; let base = '';

  before(async () => {
    routes = await startDocumentRoutes('blt');
    db = routes.db; base = routes.base; OWNER = routes.owner; made = routes.made;
  });
  after(async () => { await routes?.close(); });

  test('a line tax code posts recoverable input tax and the tax summary shows the purchase column', async () => {
    const id = `blt-${crypto.randomUUID()}`; made.push(id);
    await db.doc(`workspaces/${id}`).set({ uid: OWNER, name: 'Bill Line Tax Co', members: [OWNER], roles: { [OWNER]: 'owner' }, timezone: 'UTC', ...VAT });
    for (const [code, name, type, category] of [['1000', 'Bank', 'asset', 'Cash'], ['1300', 'Input Tax Recoverable', 'asset', 'Tax'], ['2000', 'Accounts Payable', 'liability', 'Payables'], ['5000', 'Supplies', 'expense', 'Expense']]) {
      await db.doc(`chartAccounts/${id}-${code}`).set({ id: `${id}-${code}`, workspaceId: id, code, name, type, category });
    }
    await db.doc(`taxRates/${id}-vat20`).set({ id: `${id}-vat20`, workspaceId: id, uid: OWNER, name: 'VAT 20%', treatment: 'standard', components: [{ name: 'VAT', rate: 20 }] });
    const post = async (name: string, data: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/documents/bills/${id}-${name}/post`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: id, action: 'create', data: { id: `${id}-${name}`, workspaceId: id, number: name, vendorId: 'v', vendorName: 'Tin Supply', date: DAY, dueDate: '2026-11-20', status: 'pending', currency: 'USD', ...data } }),
      });
      assert.equal(res.status, 200, await res.text());
    };
    const balances = async () => Object.fromEntries((await db.pool.query(
      'select account_id, sum(amount_cents)::int as cents from public.transaction_lines where workspace_id = $1 group by 1 having sum(amount_cents) <> 0', [id],
    )).rows.map(row => [String(row.account_id).slice(-4), row.cents]));
    const allCents = async () => (await db.pool.query('select coalesce(sum(amount_cents), 0)::int as cents from public.transaction_lines where workspace_id = $1', [id])).rows[0].cents as number;
    const authorize = async () => { const wsDoc = await db.doc(`workspaces/${id}`).get(); return { wsDoc, data: wsDoc.data()! }; };
    const summary = async () => (await (await import('../server/services/registeredReportsService')).executeRegisteredReport(
      { db, authorize }, { uid: OWNER } as never, id, 'tax-summary', { startDate: '2026-10-01', endDate: '2026-10-31' },
    ));

    // the line names only the tax code: the server resolves its rate and breakdown
    await post('B-LINE', {
      amountCents: 12000, pricesIncludeTax: false,
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Paper', taxCodeId: `${id}-vat20` }],
    });
    assert.deepEqual(await balances(), { 1300: 2000, 2000: -12000, 5000: 10000 });
    assert.equal(await allCents(), 0, 'trial balance balances');
    const stored = (await db.doc(`bills/${id}-B-LINE`).get()).data()!;
    assert.deepEqual([stored.taxAmountCents, stored.taxVersion, stored.taxTreatment, stored.taxBreakdown], [2000, 2, 'standard', [{ name: 'VAT', rate: 20, taxCents: 2000 }]]);

    const report = await summary();
    const meta = report.metadata as Record<string, unknown>;
    assert.deepEqual([meta.outputTaxCents, meta.inputTaxCents, meta.netTaxLiabilityCents], [0, 2000, -2000]);
    const purchaseRow = (report.rows || []).find(row => row.cells.direction === 'Input Tax (Purchases)');
    assert.deepEqual([purchaseRow?.cells.taxableBaseCents, purchaseRow?.cells.taxCents], [10000, -2000]);

    // a no-tax bill leaves the taxed bill's input tax and the ledger balanced
    await post('B-PLAIN', {
      amountCents: 5000,
      splits: [{ accountId: `${id}-5000`, amountCents: 5000, description: 'Postage' }],
    });
    assert.deepEqual(await balances(), { 1300: 2000, 2000: -17000, 5000: 15000 });
    assert.equal(await allCents(), 0);
    assert.equal(((await summary()).metadata as Record<string, unknown>).inputTaxCents, 2000);
  });

  test('saving a bill again replaces its tax code and self-assessed tax, with zero when the new plan has none', async () => {
    const id = `blt-${crypto.randomUUID()}`;
    made.push(id);
    await db.doc(`workspaces/${id}`).set({ id, uid: OWNER, name: 'Bill line tax replace', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' }, taxRounding: 'half_up' });
    for (const [acct, name, type, category, code] of [
      [`${id}-5000`, 'Office Supplies', 'expense', 'Expense', '5000'],
      [`${id}-1300`, 'Input Tax Recoverable', 'asset', 'Tax', '1300'],
      [`${id}-2000`, 'Accounts Payable', 'liability', 'Payables', '2000'],
      [`${id}-1000`, 'Checking', 'asset', 'Cash', '1000'],
    ] as Array<[string, string, string, string, string]>) {
      await db.doc(`chartAccounts/${acct}`).set({ id: acct, workspaceId: id, uid: OWNER, name, type, category, code, balance: 0 });
    }
    await db.doc(`taxRates/${id}-vat20`).set({ id: `${id}-vat20`, workspaceId: id, uid: OWNER, name: 'VAT 20%', treatment: 'standard', components: [{ name: 'VAT', rate: 20 }] });
    await db.doc(`taxRates/${id}-rc`).set({ id: `${id}-rc`, workspaceId: id, uid: OWNER, name: 'Reverse charge 20%', treatment: 'reverse_charge', components: [{ name: 'VAT', rate: 20 }] });
    await db.doc(`taxRates/${id}-rc10`).set({ id: `${id}-rc10`, workspaceId: id, uid: OWNER, name: 'Reverse charge 10%', treatment: 'reverse_charge', components: [{ name: 'VAT', rate: 10 }] });
    const post = async (name: string, action: 'create' | 'update', data: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/documents/bills/${id}-${name}/post`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: id, action, data: { id: `${id}-${name}`, workspaceId: id, number: name, vendorId: 'v', vendorName: 'Tin Supply', date: DAY, dueDate: '2026-11-20', status: 'pending', currency: 'USD', ...data } }),
      });
      assert.equal(res.status, 200, await res.text());
    };
    const stored = async () => (await db.doc(`bills/${id}-B-EDIT`).get()).data()!;

    await post('B-EDIT', 'create', {
      amountCents: 10000, pricesIncludeTax: false,
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Service', taxCodeId: `${id}-rc` }],
    });
    assert.deepEqual([(await stored()).taxCodeId, (await stored()).selfAssessedTaxCents], [`${id}-rc`, 2000]);

    // reverse charge -> ordinary tax: the old code and self-assessed amount are replaced
    await post('B-EDIT', 'update', {
      amountCents: 12000, pricesIncludeTax: false,
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Paper', taxCodeId: `${id}-vat20` }],
    });
    const ordinary = await stored();
    assert.deepEqual([ordinary.taxCodeId, ordinary.selfAssessedTaxCents, ordinary.taxAmountCents], [`${id}-vat20`, 0, 2000]);

    // one code -> mixed codes: no single code remains, self-assessed stays zero, input tax is the sum
    await post('B-EDIT', 'update', {
      amountCents: 17000, pricesIncludeTax: false,
      splits: [
        { accountId: `${id}-5000`, amountCents: 10000, description: 'Paper', taxCodeId: `${id}-vat20` },
        { accountId: `${id}-5000`, amountCents: 5000, description: 'Postage', taxTreatment: 'out_of_scope' },
      ],
    });
    const mixed = await stored();
    assert.equal(mixed.taxCodeId ?? null, null);
    assert.equal(mixed.selfAssessedTaxCents, 0);
    assert.equal(mixed.taxAmountCents, 2000);
    assert.deepEqual(await balancesOf(id), { 1300: 2000, 2000: -17000, 5000: 15000 });

    // Clearing line tax through the route: the screen's zero/empty tax fields clear the old reverse-charge 10%
    // tax from the bill and from the ledger, and restoring it posts the tax again.
    await post('B-CLEAR', 'create', {
      amountCents: 10000, pricesIncludeTax: false,
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Service', taxCodeId: `${id}-rc10` }],
    });
    assert.deepEqual([(await db.doc(`bills/${id}-B-CLEAR`).get()).data()!.taxCodeId, (await db.doc(`bills/${id}-B-CLEAR`).get()).data()!.selfAssessedTaxCents], [`${id}-rc10`, 1000]);
    await post('B-CLEAR', 'update', {
      amountCents: 10000, pricesIncludeTax: false, taxAmountCents: 0, selfAssessedTaxCents: 0, taxBreakdown: [],
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Service' }],
    });
    const cleared = (await db.doc(`bills/${id}-B-CLEAR`).get()).data()!;
    assert.equal(cleared.taxCodeId ?? null, null);
    assert.equal(cleared.taxTreatment ?? null, null);
    assert.equal(cleared.selfAssessedTaxCents, 0);
    assert.equal(cleared.taxAmountCents, 0);
    assert.deepEqual(await billBalancesOf(id, `${id}-B-CLEAR`), { 2000: -10000, 5000: 10000 }, 'no tax remains in the bill ledger');

    await post('B-CLEAR', 'update', {
      amountCents: 10000, pricesIncludeTax: false,
      splits: [{ accountId: `${id}-5000`, amountCents: 10000, description: 'Service', taxCodeId: `${id}-rc10` }],
    });
    const restored = (await db.doc(`bills/${id}-B-CLEAR`).get()).data()!;
    assert.deepEqual([restored.taxCodeId, restored.selfAssessedTaxCents], [`${id}-rc10`, 1000]);
  });
});

async function billBalancesOf(id: string, billId: string): Promise<Record<string, number>> {
  const { getDb } = await import('../server/db/firestore');
  const db = getDb();
  return Object.fromEntries((await db.pool.query(
    `select tl.account_id, sum(tl.amount_cents)::int as cents
       from public.transaction_lines tl join public.transactions t on t.id = tl.transaction_id
      where tl.workspace_id = $1 and t.data->'metadata'->>'billId' = $2
      group by 1 having sum(tl.amount_cents) <> 0`, [id, billId],
  )).rows.map(row => [String(row.account_id).slice(-4), row.cents]));
}

async function balancesOf(id: string): Promise<Record<string, number>> {
  const { getDb } = await import('../server/db/firestore');
  const db = getDb();
  return Object.fromEntries((await db.pool.query(
    'select account_id, sum(amount_cents)::int as cents from public.transaction_lines where workspace_id = $1 group by 1 having sum(amount_cents) <> 0', [id],
  )).rows.map(row => [String(row.account_id).slice(-4), row.cents]));
}
