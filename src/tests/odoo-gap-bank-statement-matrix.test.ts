/**
 * Odoo-inspired bank-statement currency, split-line, and multi-document allocation matrix
 * (Continuation Queue #3: `test_account_bank_statement.py` mapped to `bankLineService` and
 * `reconciliations.banklinepay` / `reconciliations.banklinesplit`).
 *
 * Hand-worked figures (minor units of `TEST_CURRENCY` so USD, JPY, and KWD all run):
 * - Outflow split: bank line -8,500 split across Supplies (5,000) + Fuel (3,500) ->
 *   Bank -8,500, Supplies +5,000, Fuel +3,500 (sum = 0).
 * - Inflow split: bank line +12,000 split across Sales (10,000) + Shipping (2,000) ->
 *   Bank +12,000, Sales -10,000, Shipping -2,000 (sum = 0).
 * - Multi-invoice partial deposit: bank line +15,000 allocated 9,000 to INV-1 (full) and
 *   4,000 to INV-2 (of 6,000) -> allocated 13,000, unapplied 2,000 held in Customer Deposits ->
 *   Bank +15,000, A/R -13,000, Customer Deposits -2,000 (sum = 0).
 */
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { bankLinePayCommand, bankLineSplitCommand } from '../server/commands/reconciliations';
import { commandHarness, type CommandHarness } from './helpers/commandTestUtils';
import { bootEs256LiveContext, type Es256LiveContext } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';

const WS = 'ws_bank_matrix';
const OTHER_WS = 'ws_bank_other';
const OWNER = 'owner-bank-1';
const VIEWER = 'viewer-bank-1';
const OUTSIDER = 'outsider-bank-1';

function foreignCurrencyFor(home: string): string {
  return home.toUpperCase() === 'EUR' ? 'GBP' : 'EUR';
}

function seedBankWorkspace(hDb: CommandHarness['db']): void {
  const home = TEST_CURRENCY;
  const foreign = foreignCurrencyFor(home);

  hDb.seed(`workspaces/${WS}`, {
    id: WS,
    name: 'Bank Matrix Books',
    ownerUid: OWNER,
    uid: OWNER,
    currency: home,
    baseCurrency: home,
    members: [OWNER, VIEWER],
    roles: { [OWNER]: 'owner', [VIEWER]: 'viewer' },
  });
  hDb.seed(`workspaces/${OTHER_WS}`, {
    id: OTHER_WS,
    name: 'Other Books',
    ownerUid: OUTSIDER,
    uid: OUTSIDER,
    currency: home,
    baseCurrency: home,
    members: [OUTSIDER],
    roles: { [OUTSIDER]: 'owner' },
  });

  // Chart of accounts
  hDb.seed('chartAccounts/acc_bank', {
    id: 'acc_bank', workspaceId: WS, code: '1010', name: 'Operating Bank', type: 'asset', category: 'Cash', currency: home,
  });
  hDb.seed('chartAccounts/acc_ar', {
    id: 'acc_ar', workspaceId: WS, code: '1200', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable', currency: home,
  });
  hDb.seed('chartAccounts/acc_deposits', {
    id: 'acc_deposits', workspaceId: WS, code: '2100', name: 'Customer Deposits', type: 'liability', category: 'Current Liabilities', currency: home,
  });
  hDb.seed('chartAccounts/acc_supplies', {
    id: 'acc_supplies', workspaceId: WS, code: '6100', name: 'Office Supplies', type: 'expense', category: 'Operating Expenses', currency: home,
  });
  hDb.seed('chartAccounts/acc_fuel', {
    id: 'acc_fuel', workspaceId: WS, code: '6200', name: 'Vehicle Fuel', type: 'expense', category: 'Operating Expenses', currency: home,
  });
  hDb.seed('chartAccounts/acc_sales', {
    id: 'acc_sales', workspaceId: WS, code: '4000', name: 'Sales Revenue', type: 'revenue', category: 'Revenue', currency: home,
  });
  hDb.seed('chartAccounts/acc_shipping', {
    id: 'acc_shipping', workspaceId: WS, code: '4050', name: 'Shipping Income', type: 'revenue', category: 'Revenue', currency: home,
  });

  // Invoices for two customers
  hDb.seed('invoices/inv_1', {
    id: 'inv_1', workspaceId: WS, uid: OWNER, number: 'INV-1', customerId: 'cust_acme', customerName: 'Acme Corp',
    date: '2026-10-01', dueDate: '2026-10-31', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 9_000, amountPaidCents: 0, arAccountId: 'acc_ar',
  });
  hDb.seed('invoices/inv_2', {
    id: 'inv_2', workspaceId: WS, uid: OWNER, number: 'INV-2', customerId: 'cust_acme', customerName: 'Acme Corp',
    date: '2026-10-03', dueDate: '2026-11-02', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 6_000, amountPaidCents: 0, arAccountId: 'acc_ar',
  });
  hDb.seed('invoices/inv_other_cust', {
    id: 'inv_other_cust', workspaceId: WS, uid: OWNER, number: 'INV-3', customerId: 'cust_beta', customerName: 'Beta LLC',
    date: '2026-10-04', dueDate: '2026-11-03', status: 'sent', currency: home, exchangeRate: 1,
    amountCents: 4_000, amountPaidCents: 0, arAccountId: 'acc_ar',
  });

  // Statement lines
  hDb.seed('bankLines/bl_foreign', {
    id: 'bl_foreign', workspaceId: WS, accountId: 'acc_bank', date: '2026-10-10',
    description: 'FOREIGN WIRE DEPOSIT', amountCents: 9_000, currency: foreign, status: 'pending',
  });
  hDb.seed('bankLines/bl_zero', {
    id: 'bl_zero', workspaceId: WS, accountId: 'acc_bank', date: '2026-10-10',
    description: 'ZERO FEE MEMO LINE', amountCents: 0, currency: home, status: 'pending',
  });
  hDb.seed('bankLines/bl_outflow', {
    id: 'bl_outflow', workspaceId: WS, accountId: 'acc_bank', date: '2026-10-11',
    description: 'CORP CARD PURCHASE', amountCents: -8_500, currency: home, status: 'pending',
  });
  hDb.seed('bankLines/bl_inflow', {
    id: 'bl_inflow', workspaceId: WS, accountId: 'acc_bank', date: '2026-10-12',
    description: 'POS SETTLEMENT BATCH', amountCents: 12_000, currency: home, status: 'pending',
  });
  hDb.seed('bankLines/bl_deposit', {
    id: 'bl_deposit', workspaceId: WS, accountId: 'acc_bank', date: '2026-10-15',
    description: 'ACME ACH REMITTANCE', amountCents: 15_000, currency: home, status: 'pending',
  });
  hDb.seed('bankLines/bl_other_ws', {
    id: 'bl_other_ws', workspaceId: OTHER_WS, accountId: 'acc_bank', date: '2026-10-15',
    description: 'OTHER BOOKS LINE', amountCents: -3_000, currency: home, status: 'pending',
  });
}

describe('Odoo bank-statement matrix over HTTP command routes (MemoryDb)', () => {
  let h: CommandHarness;
  const savedSalt = process.env.SYSTEM_SALT;

  before(async () => {
    process.env.SYSTEM_SALT ||= 'test-bank-matrix-salt-32-characters-min';
    h = await commandHarness({
      commands: [bankLinePayCommand, bankLineSplitCommand],
      workspaceId: WS,
      seed: seedBankWorkspace,
    });
  });

  after(async () => {
    await h.close();
    if (savedSalt === undefined) delete process.env.SYSTEM_SALT;
    else process.env.SYSTEM_SALT = savedSalt;
  });

  test('statement currency != books currency is refused with 409 on both pay and split without booking', async () => {
    const foreign = foreignCurrencyFor(TEST_CURRENCY);
    const payRes = await h.run(OWNER, 'reconciliations.banklinepay', {
      id: 'bl_foreign',
      allocations: [{ documentId: 'inv_1', amountCents: 9_000 }],
    });
    assert.equal(payRes.status, 409);
    const payBody = await payRes.json() as { error?: { message?: string }; message?: string };
    assert.match(payBody.error?.message || payBody.message || '', new RegExp(`in ${foreign}, not ${TEST_CURRENCY.toUpperCase()}`));

    const splitRes = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_foreign',
      splits: [{ accountId: 'acc_sales', amountCents: 9_000 }],
    });
    assert.equal(splitRes.status, 409);
    assert.equal(h.db.read('bankLines/bl_foreign')?.status, 'pending');
    assert.equal(h.db.entries('transactions').length, 0);
    assert.equal(h.db.entries('payments').length, 0);
  });

  test('zero-amount statement lines are refused with 400 on both pay and split', async () => {
    const payRes = await h.run(OWNER, 'reconciliations.banklinepay', {
      id: 'bl_zero',
      allocations: [{ documentId: 'inv_1', amountCents: 100 }],
    });
    assert.equal(payRes.status, 400);
    const payBody = await payRes.json() as { error?: { message?: string }; message?: string };
    assert.match(payBody.error?.message || payBody.message || '', /no amount/i);

    const splitRes = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_zero',
      splits: [{ accountId: 'acc_supplies', amountCents: 100 }],
    });
    assert.equal(splitRes.status, 400);
    assert.equal(h.db.read('bankLines/bl_zero')?.status, 'pending');
  });

  test('viewer and cross-workspace statement line attempts are refused cleanly', async () => {
    const viewerRes = await h.run(VIEWER, 'reconciliations.banklinesplit', {
      id: 'bl_outflow',
      splits: [{ accountId: 'acc_supplies', amountCents: 8_500 }],
    });
    assert.equal(viewerRes.status, 403);

    const crossWsRes = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_other_ws',
      splits: [{ accountId: 'acc_supplies', amountCents: 3_000 }],
    });
    assert.equal(crossWsRes.status, 404);
    assert.equal(h.db.read('bankLines/bl_other_ws')?.status, 'pending');
  });

  test('split statement lines: refuses sum mismatch and self-bank split, posts balanced outflow & inflow, and refuses replay', async () => {
    // 1. Sum mismatch (4,999 + 3,500 != 8,500)
    const badSum = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_outflow',
      splits: [
        { accountId: 'acc_supplies', amountCents: 4_999 },
        { accountId: 'acc_fuel', amountCents: 3_500 },
      ],
    });
    assert.equal(badSum.status, 400);

    // 2. Splitting onto the bank account itself is refused
    const selfBank = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_outflow',
      splits: [{ accountId: 'acc_bank', amountCents: 8_500 }],
    });
    assert.equal(selfBank.status, 400);
    assert.equal(h.db.read('bankLines/bl_outflow')?.status, 'pending');

    // 3. Outflow split (-8,500 -> Supplies +5,000, Fuel +3,500, Bank -8,500)
    const outOk = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_outflow',
      splits: [
        { accountId: 'acc_supplies', amountCents: 5_000, description: 'Printer paper' },
        { accountId: 'acc_fuel', amountCents: 3_500, description: 'Delivery van diesel' },
      ],
    });
    assert.equal(outOk.status, 200);
    const outBody = await outOk.json() as { data: { transactionId: string } };
    const outTx = h.db.read(`transactions/${outBody.data.transactionId}`) as {
      currency: string;
      lines: Array<{ accountId: string; amountCents: number }>;
    };
    assert.equal(outTx.currency, TEST_CURRENCY);
    assert.deepEqual(
      outTx.lines.map(l => [l.accountId, l.amountCents]),
      [['acc_bank', -8_500], ['acc_supplies', 5_000], ['acc_fuel', 3_500]],
    );
    assert.equal(outTx.lines.reduce((s, l) => s + l.amountCents, 0), 0);
    assert.equal(h.db.read('bankLines/bl_outflow')?.status, 'matched');
    assert.equal(h.db.read('bankLines/bl_outflow')?.matchedTransactionId, outBody.data.transactionId);

    // 4. Replaying an already matched bank line returns 409
    const replay = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_outflow',
      splits: [
        { accountId: 'acc_supplies', amountCents: 5_000 },
        { accountId: 'acc_fuel', amountCents: 3_500 },
      ],
    });
    assert.equal(replay.status, 409);

    // 5. Inflow split (+12,000 -> Bank +12,000, Sales -10,000, Shipping -2,000)
    const inOk = await h.run(OWNER, 'reconciliations.banklinesplit', {
      id: 'bl_inflow',
      splits: [
        { accountId: 'acc_sales', amountCents: 10_000 },
        { accountId: 'acc_shipping', amountCents: 2_000 },
      ],
    });
    assert.equal(inOk.status, 200);
    const inBody = await inOk.json() as { data: { transactionId: string } };
    const inTx = h.db.read(`transactions/${inBody.data.transactionId}`) as {
      lines: Array<{ accountId: string; amountCents: number }>;
    };
    assert.deepEqual(
      inTx.lines.map(l => [l.accountId, l.amountCents]),
      [['acc_bank', 12_000], ['acc_sales', -10_000], ['acc_shipping', -2_000]],
    );
    assert.equal(inTx.lines.reduce((s, l) => s + l.amountCents, 0), 0);
  });

  test('deposit paying multiple invoices: refuses mixed customers and over-allocation, books unapplied remainder to Customer Deposits', async () => {
    // 1. Mixed customers on one bank line refused with 400
    const mixedCust = await h.run(OWNER, 'reconciliations.banklinepay', {
      id: 'bl_deposit',
      allocations: [
        { documentId: 'inv_1', amountCents: 9_000 },
        { documentId: 'inv_other_cust', amountCents: 4_000 },
      ],
    });
    assert.equal(mixedCust.status, 400);

    // 2. Allocations exceeding the bank line refused with 400
    const overLine = await h.run(OWNER, 'reconciliations.banklinepay', {
      id: 'bl_deposit',
      allocations: [
        { documentId: 'inv_1', amountCents: 9_000 },
        { documentId: 'inv_2', amountCents: 6_001 },
      ],
    });
    assert.equal(overLine.status, 400);
    assert.equal(h.db.read('bankLines/bl_deposit')?.status, 'pending');

    // 3. Valid multi-invoice partial allocation: 9,000 (full INV-1) + 4,000 (partial INV-2) = 13,000 of 15,000
    const okRes = await h.run(OWNER, 'reconciliations.banklinepay', {
      id: 'bl_deposit',
      allocations: [
        { documentId: 'inv_1', amountCents: 9_000 },
        { documentId: 'inv_2', amountCents: 4_000 },
      ],
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json() as { data: { paymentId: string; transactionId: string; unappliedCents: number } };
    assert.equal(body.data.unappliedCents, 2_000);

    assert.equal(h.db.read('invoices/inv_1')?.status, 'paid');
    assert.equal(h.db.read('invoices/inv_1')?.amountPaidCents, 9_000);
    assert.equal(h.db.read('invoices/inv_2')?.status, 'partially_paid');
    assert.equal(h.db.read('invoices/inv_2')?.amountPaidCents, 4_000);

    const payTx = h.db.read(`transactions/${body.data.transactionId}`) as {
      lines: Array<{ accountId: string; amountCents: number }>;
    };
    assert.equal(payTx.lines.reduce((s, l) => s + l.amountCents, 0), 0);
    const byAcc = new Map<string, number>();
    for (const line of payTx.lines) byAcc.set(line.accountId, (byAcc.get(line.accountId) || 0) + line.amountCents);
    assert.equal(byAcc.get('acc_bank'), 15_000);
    assert.equal(byAcc.get('acc_ar'), -13_000);
    assert.equal(byAcc.get('acc_deposits'), -2_000);
    assert.equal(h.db.read('bankLines/bl_deposit')?.status, 'matched');
    assert.equal(h.db.read('bankLines/bl_deposit')?.matchedPaymentId, body.data.paymentId);
  });
});

describe(
  'Odoo bank-statement matrix over legacy /api/v1/transactions/bank-lines HTTP routes (PostgreSQL)',
  { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' },
  () => {
    let ctx: Es256LiveContext;

    before(async () => {
      ctx = await bootEs256LiveContext('odoo_bank_stmt');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_bank`, '1010', 'Operating Bank', 'asset', 'Cash');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_supplies`, '6100', 'Supplies', 'expense', 'Operating');
      await ctx.seedAccount(ctx.wsA, `${ctx.wsA}_fuel`, '6200', 'Fuel', 'expense', 'Operating');
    });

    after(async () => {
      await ctx.close(['bankLines', 'payments', 'transactions', 'invoices']);
    });

    test('legacy HTTP /api/v1/transactions/bank-lines/:id/split enforces foreign-currency 409, zero-amount 400, and commits balanced split', async () => {
      const foreign = foreignCurrencyFor(TEST_CURRENCY);
      const foreignId = `${ctx.wsA}_bl_fx`;
      const zeroId = `${ctx.wsA}_bl_zero`;
      const splitId = `${ctx.wsA}_bl_split`;

      await ctx.db.collection('bankLines').doc(foreignId).set({
        id: foreignId, workspaceId: ctx.wsA, accountId: `${ctx.wsA}_bank`,
        date: '2026-10-10', description: 'FX LINE', amountCents: -5_000, currency: foreign, status: 'pending',
      });
      await ctx.db.collection('bankLines').doc(zeroId).set({
        id: zeroId, workspaceId: ctx.wsA, accountId: `${ctx.wsA}_bank`,
        date: '2026-10-10', description: 'ZERO LINE', amountCents: 0, currency: TEST_CURRENCY, status: 'pending',
      });
      await ctx.db.collection('bankLines').doc(splitId).set({
        id: splitId, workspaceId: ctx.wsA, accountId: `${ctx.wsA}_bank`,
        date: '2026-10-11', description: 'CARD SPLIT', amountCents: -8_500, currency: TEST_CURRENCY, status: 'pending',
      });

      const unauth = await ctx.call('POST', `/api/v1/transactions/bank-lines/${splitId}/split`, undefined, {
        workspaceId: ctx.wsA,
        splits: [{ accountId: `${ctx.wsA}_supplies`, amountCents: 8_500 }],
      });
      assert.equal(unauth.status, 401);

      const fxRes = await ctx.call('POST', `/api/v1/transactions/bank-lines/${foreignId}/split`, ctx.tokens.ownerA, {
        workspaceId: ctx.wsA,
        splits: [{ accountId: `${ctx.wsA}_supplies`, amountCents: 5_000 }],
      });
      assert.equal(fxRes.status, 409);

      const zeroRes = await ctx.call('POST', `/api/v1/transactions/bank-lines/${zeroId}/split`, ctx.tokens.ownerA, {
        workspaceId: ctx.wsA,
        splits: [{ accountId: `${ctx.wsA}_supplies`, amountCents: 100 }],
      });
      assert.equal(zeroRes.status, 400);

      const okRes = await ctx.call('POST', `/api/v1/transactions/bank-lines/${splitId}/split`, ctx.tokens.ownerA, {
        workspaceId: ctx.wsA,
        splits: [
          { accountId: `${ctx.wsA}_supplies`, amountCents: 5_000 },
          { accountId: `${ctx.wsA}_fuel`, amountCents: 3_500 },
        ],
      });
      assert.equal(okRes.status, 200);
      const matched = (await ctx.db.collection('bankLines').doc(splitId).get()).data();
      assert.equal(matched?.status, 'matched');
      assert.ok(matched?.matchedTransactionId);
    });
  },
);
