/**
 * Odoo-inspired tax-report endpoint coverage (Continuation Queue #5:
 * exercises `/api/v1/workspaces/:workspaceId/tax-returns/preview`,
 * `POST /api/v1/workspaces/:workspaceId/tax-returns`, and
 * `GET /api/v1/workspaces/:workspaceId/tax-returns` — auth, workspace scoping,
 * period filtering, role checks, duplicate-filing refusal, and post-filing
 * snapshot immutability — against committed tax figures).
 *
 * Hand-worked figures (minor units of `TEST_CURRENCY`, so USD, JPY, and KWD all run):
 * - Standard invoice (2026-10-05): gross 12,000, tax 2,000 -> net 10,000, output tax 2,000
 * - Zero-rated invoice (2026-10-08): net 5,000, tax 0
 * - Customer credit note (2026-10-12): gross 3,000 (inclusive), tax 500 -> net -2,500, output tax -500
 * - Approved vendor bill (2026-10-15): gross 6,600, tax 600 -> net 6,000, input tax 600
 * - Excluded: 2026-09-30 prior-period invoice, 2026-11-01 next-period invoice,
 *   2026-10-20 draft invoice, and 2026-10-10 other-workspace invoice.
 * -> Box 1 = 1,500 · Box 2 = 0 · Box 3 = 1,500 · Box 4 = 600 · Box 5 = 900
 * -> Box 6 = 12,500 · Box 7 = 6,000 · Box 8 = 5,000 · Box 9 = 0 · documentCount = 4.
 */
import './helpers/dom';
import '../services/ledgerPost/postingKit';
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { taxFileCommand } from '../server/commands/tagAndTax';
import type { Firestore } from '../server/db/firestore';
import { computeWorkspaceTaxReturn, listTaxReturns, TaxReturnError } from '../server/services/taxReturnService';
import { returnChanges } from '../lib/taxReturnDocs';
import type { TaxReturn } from '../lib/taxCodes';
import { commandHarness, type CommandHarness, type MemoryDb } from './helpers/commandTestUtils';
import { bootEs256LiveContext, type Es256LiveContext } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';

const WS = 'ws_tax_endpoint';
const OTHER_WS = 'ws_tax_other';
const OWNER = 'owner-tax-1';
const ACCOUNTANT = 'acct-tax-1';
const BOOKKEEPER = 'book-tax-1';
const VIEWER = 'viewer-tax-1';
const OUTSIDER = 'outsider-tax-1';

function seedTaxDocs(db: MemoryDb): void {
  const home = TEST_CURRENCY;
  db.seed(`workspaces/${WS}`, {
    id: WS,
    name: 'Tax Endpoint Books',
    ownerUid: OWNER,
    uid: OWNER,
    currency: home,
    baseCurrency: home,
    members: [OWNER, ACCOUNTANT, BOOKKEEPER, VIEWER],
    roles: {
      [OWNER]: 'owner',
      [ACCOUNTANT]: 'accountant',
      [BOOKKEEPER]: 'bookkeeper',
      [VIEWER]: 'viewer',
    },
  });
  db.seed(`workspaces/${OTHER_WS}`, {
    id: OTHER_WS,
    name: 'Other Tax Books',
    ownerUid: OUTSIDER,
    uid: OUTSIDER,
    currency: home,
    baseCurrency: home,
    members: [OUTSIDER],
    roles: { [OUTSIDER]: 'owner' },
  });

  // Counted October documents in WS
  db.seed('invoices/inv_std', {
    id: 'inv_std', workspaceId: WS, date: '2026-10-05', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 12_000, taxAmountCents: 2_000, taxVersion: 2, taxTreatment: 'standard',
  });
  db.seed('invoices/inv_zero', {
    id: 'inv_zero', workspaceId: WS, date: '2026-10-08', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 5_000, taxAmountCents: 0, taxVersion: 2, taxTreatment: 'zero_rated',
  });
  db.seed('creditNotes/cn_std', {
    id: 'cn_std', workspaceId: WS, date: '2026-10-12', status: 'open', currency: home, exchangeRate: 1,
    amountCents: 3_000, taxAmountCents: 500, taxInclusive: true, taxVersion: 2, taxTreatment: 'standard',
  });
  db.seed('bills/bill_std', {
    id: 'bill_std', workspaceId: WS, date: '2026-10-15', status: 'approved', currency: home, exchangeRate: 1,
    amountCents: 6_600, taxAmountCents: 600, taxVersion: 2, taxTreatment: 'standard',
  });

  // Excluded documents: out-of-period, draft, and another workspace
  db.seed('invoices/inv_sep', {
    id: 'inv_sep', workspaceId: WS, date: '2026-09-30', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 99_000, taxAmountCents: 9_000, taxVersion: 2,
  });
  db.seed('invoices/inv_nov', {
    id: 'inv_nov', workspaceId: WS, date: '2026-11-01', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 88_000, taxAmountCents: 8_000, taxVersion: 2,
  });
  db.seed('invoices/inv_draft', {
    id: 'inv_draft', workspaceId: WS, date: '2026-10-20', status: 'draft', currency: home, exchangeRate: 1,
    amountCents: 77_000, taxAmountCents: 7_000, taxVersion: 2,
  });
  db.seed('invoices/inv_other_ws', {
    id: 'inv_other_ws', workspaceId: OTHER_WS, date: '2026-10-10', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 55_000, taxAmountCents: 5_000, taxVersion: 2,
  });
}

function boxMap(ret: Pick<TaxReturn, 'boxes'>): Record<string, number> {
  return Object.fromEntries(ret.boxes.map(b => [b.key, b.cents]));
}

describe('Odoo tax-report service & HTTP command contract (MemoryDb)', () => {
  let h: CommandHarness;

  before(async () => {
    h = await commandHarness({
      commands: [taxFileCommand],
      workspaceId: WS,
      seed: seedTaxDocs,
    });
  });

  after(async () => {
    await h.close();
  });

  test('preview scopes to workspace and [startDate, endDate], excludes drafts, and matches worked boxes 1..9', async () => {
    const db = h.db as unknown as Firestore;

    await assert.rejects(
      () => computeWorkspaceTaxReturn(db, WS, '2026-10-31', '2026-10-01'),
      (err: unknown) => err instanceof TaxReturnError && err.status === 400 && /Choose a valid period/.test(err.message),
    );

    const preview = await computeWorkspaceTaxReturn(db, WS, '2026-10-01', '2026-10-31');
    assert.equal(preview.documentCount, 4);
    assert.deepEqual(preview.sales.standard, { netCents: 7_500, taxCents: 1_500 });
    assert.deepEqual(preview.sales.zero_rated, { netCents: 5_000, taxCents: 0 });
    assert.deepEqual(preview.purchases.standard, { netCents: 6_000, taxCents: 600 });
    assert.deepEqual(boxMap(preview), {
      '1': 1_500,
      '2': 0,
      '3': 1_500,
      '4': 600,
      '5': 900,
      '6': 12_500,
      '7': 6_000,
      '8': 5_000,
      '9': 0,
    });
  });

  test('tax.file HTTP route enforces owner/accountant roles, refuses duplicate periods, and keeps filed snapshot immutable', async () => {
    const db = h.db as unknown as Firestore;

    // Malformed period -> 400
    const badPeriod = await h.run(OWNER, 'tax.file', { startDate: '2026/10/01', endDate: '2026-10-31' });
    assert.equal(badPeriod.status, 400);

    // Viewer, bookkeeper, and outsider -> 403
    assert.equal((await h.run(VIEWER, 'tax.file', { startDate: '2026-10-01', endDate: '2026-10-31' })).status, 403);
    assert.equal((await h.run(BOOKKEEPER, 'tax.file', { startDate: '2026-10-01', endDate: '2026-10-31' })).status, 403);
    assert.equal((await h.run(OUTSIDER, 'tax.file', { startDate: '2026-10-01', endDate: '2026-10-31' })).status, 403);

    // Accountant files October return -> 200
    const fileRes = await h.run(ACCOUNTANT, 'tax.file', {
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      reference: 'OCT-2026-FILING',
    });
    assert.equal(fileRes.status, 200);
    const filedBody = await fileRes.json() as { data: TaxReturn & { reference: string; filedBy: string } };
    assert.equal(filedBody.data.reference, 'OCT-2026-FILING');
    assert.equal(filedBody.data.filedBy, ACCOUNTANT);
    assert.equal(boxMap(filedBody.data)['5'], 900);

    // Duplicate filing for the same period -> 409
    const dupRes = await h.run(OWNER, 'tax.file', { startDate: '2026-10-01', endDate: '2026-10-31' });
    assert.equal(dupRes.status, 409);

    // Post-filing late invoice in October updates live preview, while filed return snapshot stays immutable
    h.db.seed('invoices/inv_late', {
      id: 'inv_late', workspaceId: WS, date: '2026-10-28', status: 'sent', currency: TEST_CURRENCY, exchangeRate: 1,
      amountCents: 2_200, taxAmountCents: 200, taxVersion: 2, taxTreatment: 'standard',
    });
    const recomputed = await computeWorkspaceTaxReturn(db, WS, '2026-10-01', '2026-10-31');
    const storedReturns = await listTaxReturns(db, WS);
    assert.equal(storedReturns.length, 1);
    assert.equal(boxMap(storedReturns[0])['5'], 900, 'filed snapshot stays at 900');
    assert.equal(boxMap(recomputed)['5'], 1_100, 'live preview reflects +200 late output tax');

    const diffs = returnChanges(storedReturns[0], recomputed);
    assert.deepEqual(
      diffs.map(d => [d.key, d.filedCents, d.nowCents]),
      [
        ['1', 1_500, 1_700],
        ['3', 1_500, 1_700],
        ['5', 900, 1_100],
        ['6', 12_500, 14_500],
      ],
    );
  });
});

describe(
  'Odoo tax-report HTTP endpoints /api/v1/workspaces/:workspaceId/tax-returns over committed postings (PostgreSQL)',
  { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' },
  () => {
    let ctx: Es256LiveContext;
    const realFetch = globalThis.fetch;

    before(async () => {
      ctx = await bootEs256LiveContext('odoo_tax_ep');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_ar`, '1200', 'Accounts Receivable', 'asset', 'Receivables');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_rev`, '4000', 'Sales Revenue', 'income', 'Revenue');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_tax`, '2200', 'Sales Tax Payable', 'liability', 'Taxes');

      await ctx.db.collection('customers').doc(`${ctx.wsA}_acme`).set({
        id: `${ctx.wsA}_acme`, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, name: 'Acme',
      });
    });

    after(async () => {
      globalThis.fetch = realFetch;
      await ctx.close(['taxReturns', 'transactions', 'invoices', 'bills', 'creditNotes', 'customers']);
    });

    test('committed postInvoiceLedger tax agrees with GET /tax-returns/preview, POST /tax-returns, and GET /tax-returns', async () => {
      // Route relative fetches inside postInvoiceLedger to our live createApp() instance as ownerA
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const target = String(input);
        if (!target.startsWith('/')) return realFetch(input, init);
        return realFetch(`${ctx.base}${target}`, {
          ...init,
          headers: { ...(init?.headers as Record<string, string> || {}), Authorization: `Bearer ${ctx.tokens.ownerA}` },
        });
      }) as typeof fetch;

      const { postInvoiceLedger } = await import('../services/ledgerPost/invoicePosting');
      const accountsSnap = await ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.wsA).get();
      const accounts = accountsSnap.docs.map(d => ({ id: d.id, ...d.data() })) as unknown as import('../types').ChartAccount[];

      // 1. Post in-period October invoice through real postInvoiceLedger (gross 12,000, tax 2,000, net 10,000)
      const invOctId = `${ctx.wsA}_inv_oct`;
      const invOctData = {
        id: invOctId, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, number: 'INV-OCT-1',
        customerId: `${ctx.wsA}_acme`, customerName: 'Acme',
        date: '2026-10-05', dueDate: '2026-11-04', status: 'sent' as const,
        amountCents: 12_000, amountPaidCents: 0, currency: TEST_CURRENCY, taxVersion: 2, taxAmountCents: 2_000,
        items: [{ id: 'l1', description: 'Consulting', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: `${ctx.wsA}_rev` }],
      };
      await postInvoiceLedger(
        invOctId, invOctData as never, ctx.wsA, ctx.uids.ownerA,
        { collection: 'invoices', docId: invOctId, action: 'create', data: invOctData },
        {
          accounts, lockDate: null, uid: ctx.uids.ownerA, inventory: [], transactions: [],
          workspaces: [{ id: ctx.wsA, uid: ctx.uids.ownerA, name: 'TaxA', currency: TEST_CURRENCY } as import('../types').Workspace],
        },
      );

      // Seed out-of-period November invoice in wsA + October invoice in wsB + October approved bill in wsA
      await ctx.db.collection('invoices').doc(`${ctx.wsA}_inv_nov`).set({
        id: `${ctx.wsA}_inv_nov`, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, number: 'INV-NOV-1',
        customerId: `${ctx.wsA}_acme`, customerName: 'Acme',
        date: '2026-11-02', dueDate: '2026-12-02', status: 'sent',
        amountCents: 44_000, amountPaidCents: 0, currency: TEST_CURRENCY, taxVersion: 2, taxAmountCents: 4_000,
      });
      await ctx.db.collection('invoices').doc(`${ctx.wsB}_inv_other`).set({
        id: `${ctx.wsB}_inv_other`, workspaceId: ctx.wsB, uid: ctx.uids.ownerB, number: 'INV-WSB-1',
        customerId: `${ctx.wsB}_cust`, customerName: 'Other Co',
        date: '2026-10-10', dueDate: '2026-11-10', status: 'sent',
        amountCents: 66_000, amountPaidCents: 0, currency: TEST_CURRENCY, taxVersion: 2, taxAmountCents: 6_000,
      });
      await ctx.db.collection('bills').doc(`${ctx.wsA}_bill_oct`).set({
        id: `${ctx.wsA}_bill_oct`, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, number: 'BILL-OCT-1',
        vendorId: `${ctx.wsA}_vend`, vendorName: 'Supplier',
        date: '2026-10-12', dueDate: '2026-11-11', status: 'approved',
        amountCents: 6_600, amountPaidCents: 0, currency: TEST_CURRENCY, taxVersion: 2, taxAmountCents: 600,
      });

      globalThis.fetch = realFetch;

      // 2. Auth & cross-workspace scoping on HTTP endpoints
      assert.equal(
        (await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tax-returns/preview?startDate=2026-10-01&endDate=2026-10-31`)).status,
        401,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/workspaces/${ctx.wsB}/tax-returns/preview?startDate=2026-10-01&endDate=2026-10-31`, ctx.tokens.ownerA)).status,
        403,
      );
      assert.equal(
        (await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tax-returns/preview?startDate=2026-10-31&endDate=2026-10-01`, ctx.tokens.ownerA)).status,
        400,
      );

      // 3. Viewer can preview (200) and matches committed GL tax line (2,000 output - 600 input = 1,400 net due)
      const txSnap = await ctx.db.collection('transactions').where('workspaceId', '==', ctx.wsA).get();
      const accrual = txSnap.docs.map(d => d.data()).find(t => (t.metadata as { invoiceId?: string } | undefined)?.invoiceId === invOctId);
      assert.ok(accrual, 'postInvoiceLedger committed the invoice accrual');
      const glTaxLine = ((accrual!.lines as Array<{ accountId: string; amountCents: number }>) || []).find(l => l.accountId === `${ctx.wsA}_tax`);
      assert.equal(Math.abs(glTaxLine?.amountCents || 0), 2_000);

      const previewRes = await ctx.call(
        'GET',
        `/api/v1/workspaces/${ctx.wsA}/tax-returns/preview?startDate=2026-10-01&endDate=2026-10-31`,
        ctx.tokens.viewerA,
      );
      assert.equal(previewRes.status, 200);
      const previewReturn = (previewRes.json as { return: TaxReturn }).return;
      assert.equal(previewReturn.documentCount, 2, 'counts only October wsA invoice + October wsA bill');
      assert.deepEqual(boxMap(previewReturn), {
        '1': 2_000,
        '2': 0,
        '3': 2_000,
        '4': 600,
        '5': 1_400,
        '6': 10_000,
        '7': 6_000,
        '8': 0,
        '9': 0,
      });

      // 4. Viewer and bookkeeper are refused on POST /tax-returns (403); accountant files (200); duplicate is 409
      assert.equal(
        (await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.viewerA, { startDate: '2026-10-01', endDate: '2026-10-31' })).status,
        403,
      );
      assert.equal(
        (await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.bookkeeperA, { startDate: '2026-10-01', endDate: '2026-10-31' })).status,
        403,
      );

      const fileRes = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.accountantA, {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        reference: 'OCT-HTTP-REF',
      });
      assert.equal(fileRes.status, 200);
      assert.equal(boxMap((fileRes.json as { return: TaxReturn }).return)['5'], 1_400);

      const dupRes = await ctx.call('POST', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.ownerA, {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });
      assert.equal(dupRes.status, 409);

      const listRes = await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tax-returns`, ctx.tokens.viewerA);
      assert.equal(listRes.status, 200);
      const listed = (listRes.json as { returns: Array<TaxReturn & { reference: string }> }).returns;
      assert.equal(listed.length, 1);
      assert.equal(listed[0].reference, 'OCT-HTTP-REF');
      assert.equal(boxMap(listed[0])['5'], 1_400);
    });
  },
);
