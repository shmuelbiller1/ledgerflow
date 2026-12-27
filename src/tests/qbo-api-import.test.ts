/**
 * OPEN-1209 (BK-02): QuickBooks Online API import.
 *
 * Checks the mapping rules that decide money, the preview (writes nothing), an import through the
 * existing commands, a second import that duplicates nothing, refusals for tax and currency
 * mismatches, and the one-time OAuth state.
 */
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import type { Firestore } from '../server/db/firestore';
import { registerIntegrationSyncAdapter, previewIntegrationConnectionSync, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { getIntegrationCredentials, markConnectionReauthRequired } from '../server/integrations/connectionVault';
import {
  mapQuickBooksAccount,
  mapQuickBooksBill,
  mapQuickBooksInvoice,
  mapQuickBooksItem,
  mapQuickBooksPayment,
} from '../areas/platform/domain/quickBooksEntities';
import {
  QuickBooksRequestError,
  createHttpQuickBooksClient,
  setQuickBooksClientForTests,
  type QuickBooksClientLike,
  type QuickBooksQueryEntity,
} from '../areas/platform/server/quickBooksClient';
import { createQuickBooksSyncAdapter } from '../areas/platform/server/quickBooksSyncAdapter';
import { QUICKBOOKS_BINDING_COOKIE, readQuickBooksBindingCookie } from '../areas/platform/routes';
import {
  completeQuickBooksConnect,
  disconnectQuickBooks,
  startQuickBooksConnect,
} from '../areas/platform/server/quickBooksConnect';
import { owner, MemoryDb, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';

class QboTestDb extends MemoryDb {
  async tables(): Promise<Set<string>> {
    return new Set([
      'integrationConnections', 'externalEntityLinks', 'integrationSyncRuns', 'syncExceptions', 'integrationInboxEvents',
      'outboxEvents', 'chartAccounts', 'customers', 'vendors', 'inventory', 'invoices', 'bills', 'payments',
      'transactions', 'paymentAllocations', 'documentSequences', 'auditLogs', 'ledgers', 'inventoryMovements',
    ]);
  }
}

const ENV_KEYS = ['QUICKBOOKS_CLIENT_ID', 'QUICKBOOKS_CLIENT_SECRET', 'QUICKBOOKS_REDIRECT_URI', 'QUICKBOOKS_ENVIRONMENT'] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));

function withQuickBooksEnv(): void {
  process.env.QUICKBOOKS_CLIENT_ID = 'test-client-id';
  process.env.QUICKBOOKS_CLIENT_SECRET = 'test-client-secret';
  process.env.QUICKBOOKS_REDIRECT_URI = 'https://app.ledgerflow.example/api/v1/integrations/quickbooks/callback';
  process.env.QUICKBOOKS_ENVIRONMENT = 'sandbox';
}

afterEach(async () => {
  setQuickBooksClientForTests(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key] as string;
  }
  await flushScheduledOutboxDrains();
});

const USD_INVOICE = {
  Id: '10',
  DocNumber: 'INV-10',
  TxnDate: '2026-12-01',
  DueDate: '2026-12-15',
  TotalAmt: 100,
  CustomerRef: { value: '1', name: 'Acme Customer' },
  Line: [{ DetailType: 'SalesItemLineDetail', Amount: 100, Description: 'Widget work', SalesItemLineDetail: { ItemRef: { value: '3', name: 'Widget' }, Qty: 2, UnitPrice: 50 } }],
  MetaData: { LastUpdatedTime: '2026-12-01T10:00:00Z' },
};

describe('QuickBooks mapping rules (OPEN-1209)', () => {
  test('account types and amounts are read with the shared import rules', () => {
    const bank = mapQuickBooksAccount({ Id: '101', Name: 'Checking', AccountType: 'Bank', AccountSubType: 'Checking', AcctNum: 'Q-1000' }, 'USD');
    assert.equal(bank.value?.code, 'Q-1000');
    assert.equal(bank.value?.type, 'asset');
    assert.equal(bank.value?.subtype, 'bank');
    const cogs = mapQuickBooksAccount({ Id: '102', Name: 'Cost of Goods Sold', AccountType: 'Cost of Goods Sold', AccountSubType: 'CostOfGoodsSold' }, 'USD');
    assert.equal(cogs.value?.type, 'expense');
    assert.equal(cogs.value?.subtype, 'cost_of_goods');
    assert.equal(cogs.value?.code, 'QB-102');
    const inactive = mapQuickBooksAccount({ Id: '103', Name: 'Old', AccountType: 'Expense', Active: false }, 'USD');
    assert.equal(inactive.refusal?.reasonCode, 'VALIDATION_REFUSED');
  });

  test('item prices use the currency of the company: dollars, yen and dinar', () => {
    const raw = { Id: '3', Name: 'Widget', Type: 'Inventory', UnitPrice: '12.50', PurchaseCost: '4.00' };
    assert.equal(mapQuickBooksItem(raw, 'USD').value?.unitPriceCents, 1250);
    assert.equal(mapQuickBooksItem(raw, 'USD').value?.unitCostCents, 400);
    assert.equal(mapQuickBooksItem(raw, 'USD').value?.itemType, 'stock');
    // yen has no minor unit: 1500 is 1500 yen, not 150000
    assert.equal(mapQuickBooksItem({ ...raw, UnitPrice: '1500', PurchaseCost: '800' }, 'JPY').value?.unitPriceCents, 1500);
    // Kuwaiti dinar has three decimals: 1.250 is 1250 fils
    assert.equal(mapQuickBooksItem({ ...raw, UnitPrice: '1.250', PurchaseCost: '0.750' }, 'KWD').value?.unitPriceCents, 1250);
    const foreign = mapQuickBooksItem({ ...raw, CurrencyRef: { value: 'EUR' } }, 'USD');
    assert.equal(foreign.refusal?.reasonCode, 'CURRENCY_MISMATCH');
  });

  test('an invoice with QuickBooks tax is refused, never posted with a guessed rate', () => {
    const taxed = mapQuickBooksInvoice({ ...USD_INVOICE, TxnTaxDetail: { TotalTax: 8.25 } }, 'USD');
    assert.equal(taxed.refusal?.reasonCode, 'UNMAPPED_TAX_RATE');
    const taxCode = mapQuickBooksInvoice({
      ...USD_INVOICE,
      Line: [{ ...USD_INVOICE.Line[0], SalesItemLineDetail: { ...USD_INVOICE.Line[0].SalesItemLineDetail, TaxCodeRef: { value: 'TAX' } } }],
    }, 'USD');
    assert.equal(taxCode.refusal?.reasonCode, 'UNMAPPED_TAX_RATE');
    const noTax = mapQuickBooksInvoice({ ...USD_INVOICE, TxnTaxDetail: { TotalTax: 0 } }, 'USD');
    assert.equal(noTax.value?.amountCents, 10000);
    assert.equal(noTax.value?.items[0]?.amountCents, 10000);
    assert.equal(noTax.value?.customerExternalId, '1');
  });

  test('lines that do not add up to the total are refused', () => {
    const bad = mapQuickBooksInvoice({ ...USD_INVOICE, TotalAmt: 120 }, 'USD');
    assert.equal(bad.refusal?.reasonCode, 'VALIDATION_REFUSED');
    const badBill = mapQuickBooksBill({
      Id: '20', DocNumber: 'B-20', TxnDate: '2026-12-02', DueDate: '2026-12-20', TotalAmt: 50,
      VendorRef: { value: '2', name: 'Paper Supply' },
      Line: [{ DetailType: 'AccountBasedExpenseLineDetail', Amount: 40, AccountBasedExpenseLineDetail: { AccountRef: { value: '103' } } }],
    }, 'USD');
    assert.equal(badBill.refusal?.reasonCode, 'VALIDATION_REFUSED');
    // item-based bill lines are not imported yet
    const itemBill = mapQuickBooksBill({
      Id: '21', DocNumber: 'B-21', TxnDate: '2026-12-02', DueDate: '2026-12-20', TotalAmt: 40,
      VendorRef: { value: '2' },
      Line: [{ DetailType: 'ItemBasedExpenseLineDetail', Amount: 40, ItemBasedExpenseLineDetail: { ItemRef: { value: '3' } } }],
    }, 'USD');
    assert.equal(itemBill.refusal?.reasonCode, 'VALIDATION_REFUSED');
  });

  test('a payment must be applied in full to invoices; unapplied amounts are refused', () => {
    const applied = mapQuickBooksPayment({
      Id: '30', TxnDate: '2026-12-05', TotalAmt: 100, CustomerRef: { value: '1' },
      DepositToAccountRef: { value: '101' }, Line: [{ Amount: 100, LinkedTxn: [{ TxnId: '10', TxnType: 'Invoice' }] }],
    }, 'USD', 'customer');
    assert.equal(applied.value?.amountCents, 10000);
    assert.deepEqual(applied.value?.allocations, [{ documentExternalId: '10', amountCents: 10000 }]);
    const partial = mapQuickBooksPayment({
      Id: '31', TxnDate: '2026-12-05', TotalAmt: 100, CustomerRef: { value: '1' },
      DepositToAccountRef: { value: '101' }, Line: [{ Amount: 60, LinkedTxn: [{ TxnId: '10', TxnType: 'Invoice' }] }],
    }, 'USD', 'customer');
    assert.equal(partial.refusal?.reasonCode, 'VALIDATION_REFUSED');
    const unapplied = mapQuickBooksPayment({ Id: '32', TxnDate: '2026-12-05', TotalAmt: 100, CustomerRef: { value: '1' }, DepositToAccountRef: { value: '101' } }, 'USD', 'customer');
    assert.equal(unapplied.refusal?.reasonCode, 'VALIDATION_REFUSED');
    const billPayment = mapQuickBooksPayment({
      Id: '40', TxnDate: '2026-12-06', TotalAmt: 40, VendorRef: { value: '2' }, CheckPayment: { BankAccountRef: { value: '101' } },
      LinkedTxn: [{ TxnId: '20', TxnType: 'Bill', Amount: 40 }],
    }, 'USD', 'vendor');
    assert.deepEqual(billPayment.value?.allocations, [{ documentExternalId: '20', amountCents: 4000 }]);
    assert.equal(billPayment.value?.cashAccountExternalId, '101');
  });
});

function qboFixture() {
  return {
    Account: [
      { Id: '101', Name: 'Checking', AccountType: 'Bank', AccountSubType: 'Checking', AcctNum: 'Q-1000' },
      { Id: '102', Name: 'Cost of Goods Sold', AccountType: 'Cost of Goods Sold', AccountSubType: 'CostOfGoodsSold', AcctNum: 'Q-COGS' },
      { Id: '103', Name: 'Office Supplies', AccountType: 'Expense', AccountSubType: 'OfficeGeneralAdministrativeExpenses', AcctNum: 'Q-EXP' },
      { Id: '104', Name: 'Undeposited Funds', AccountType: 'Other Asset', AccountSubType: 'UndepositedFunds', AcctNum: 'Q-UND' },
      { Id: '105', Name: 'Sales Income', AccountType: 'Income', AccountSubType: 'SalesOfProductIncome', AcctNum: 'Q-INC' },
    ],
    Customer: [{ Id: '1', DisplayName: 'Acme Customer', PrimaryEmailAddr: { Address: 'billing@acme.test' }, MetaData: { LastUpdatedTime: '2026-12-01T09:00:00Z' } }],
    Vendor: [{ Id: '2', DisplayName: 'Paper Supply', PrimaryEmailAddr: { Address: 'ap@paper.test' }, MetaData: { LastUpdatedTime: '2026-12-01T09:00:00Z' } }],
    Item: [{ Id: '3', Name: 'Widget', Sku: 'W-1', Type: 'NonInventory', UnitPrice: 12.5, PurchaseCost: 4, MetaData: { LastUpdatedTime: '2026-12-01T09:00:00Z' } }],
    Invoice: [USD_INVOICE],
    Bill: [{
      Id: '20', DocNumber: 'BILL-20', TxnDate: '2026-12-02', DueDate: '2026-12-20', TotalAmt: 40,
      VendorRef: { value: '2', name: 'Paper Supply' },
      Line: [{ DetailType: 'AccountBasedExpenseLineDetail', Amount: 40, Description: 'Paper', AccountBasedExpenseLineDetail: { AccountRef: { value: '103', name: 'Office Supplies' } } }],
      MetaData: { LastUpdatedTime: '2026-12-02T10:00:00Z' },
    }],
    Payment: [{
      Id: '30', TxnDate: '2026-12-05', TotalAmt: 100, CustomerRef: { value: '1', name: 'Acme Customer' },
      DepositToAccountRef: { value: '101', name: 'Checking' }, Line: [{ Amount: 100, LinkedTxn: [{ TxnId: '10', TxnType: 'Invoice' }] }],
      MetaData: { LastUpdatedTime: '2026-12-05T10:00:00Z' },
    }],
    BillPayment: [{
      Id: '40', TxnDate: '2026-12-06', TotalAmt: 40, VendorRef: { value: '2', name: 'Paper Supply' },
      CheckPayment: { BankAccountRef: { value: '101', name: 'Checking' } }, LinkedTxn: [{ TxnId: '20', TxnType: 'Bill', Amount: 40 }],
      MetaData: { LastUpdatedTime: '2026-12-06T10:00:00Z' },
    }],
  } satisfies Partial<Record<QuickBooksQueryEntity, Record<string, unknown>[]>>;
}

function fakeClient(entities: Partial<Record<QuickBooksQueryEntity, Record<string, unknown>[]>>, homeCurrency = 'USD'): QuickBooksClientLike & { calls: Array<{ entity: string; offset: number; limit: number }> } {
  const calls: Array<{ entity: string; offset: number; limit: number }> = [];
  return {
    calls,
    async query({ entity, offset, limit }) {
      calls.push({ entity, offset, limit });
      const rows = entities[entity] ?? [];
      return { rows: rows.slice(offset, offset + limit) };
    },
    async companyInfo() {
      return { id: '123', name: 'Acme Co', homeCurrency };
    },
    async exchangeCode() {
      return { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, token_type: 'bearer' };
    },
    async refresh() {
      return { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600, token_type: 'bearer' };
    },
    async revoke() {},
  };
}

function seedBook(db: QboTestDb, currency = 'USD'): void {
  seedWorkspace(db, workspaceId, { currency });
  const accounts: Array<Record<string, unknown>> = [
    { id: 'sys_ar', name: 'Accounts Receivable', code: 'S-AR', type: 'asset', category: 'Receivables', role: 'ar' },
    { id: 'sys_ap', name: 'Accounts Payable', code: 'S-AP', type: 'liability', category: 'Payables', role: 'ap' },
    { id: 'sys_cash', name: 'Checking', code: 'S-CASH', type: 'asset', category: 'Cash', role: 'cash' },
    { id: 'sys_rev', name: 'Sales', code: 'S-REV', type: 'income', category: 'Revenue', role: 'revenue' },
    { id: 'sys_exp', name: 'Supplies', code: 'S-EXP', type: 'expense', category: 'Expenses', role: 'expense' },
    { id: 'sys_bank', name: 'Bank', code: 'S-BANK', type: 'asset', category: 'Cash', role: 'cash' },
  ];
  for (const account of accounts) db.seed(`chartAccounts/${account.id}`, { workspaceId, ...account });
}

async function connect(db: QboTestDb, client: QuickBooksClientLike, realmId = '9130345678'): Promise<string> {
  withQuickBooksEnv();
  setQuickBooksClientForTests(client);
  const browserBindingToken = crypto.randomBytes(32).toString('hex');
  const started = await startQuickBooksConnect(db as unknown as Firestore, {
    workspaceId,
    actorUid: owner.uid,
    callbackUrl: 'http://localhost:5173/settings/import',
    browserBindingToken,
  });
  const state = new URL(started.connectUrl).searchParams.get('state') || '';
  assert.equal(new URL(started.connectUrl).searchParams.get('scope'), 'com.intuit.quickbooks.accounting');
  const done = await completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId, browserBindingToken });
  assert.equal(done.connection.status, 'connected');
  assert.equal(done.redirectUrl, 'http://localhost:5173/settings/import?quickbooks=connected&connectionId=' + encodeURIComponent(done.connection.id));
  return done.connection.id;
}

async function counts(db: QboTestDb): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const name of ['chartAccounts', 'customers', 'vendors', 'inventory', 'invoices', 'bills', 'payments', 'externalEntityLinks', 'syncExceptions']) {
    out[name] = (await db.collection(name).where('workspaceId', '==', workspaceId).get()).docs.length;
  }
  return out;
}

describe('QuickBooks import end to end (OPEN-1209)', () => {
  test('connects with a one-time state and stores the company home currency', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const client = fakeClient(qboFixture());
    const connectionId = await connect(db, client);

    const conn = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { provider: string; status: string; externalAccountId: string; metadata?: Record<string, unknown> };
    assert.equal(conn.provider, 'quickbooks');
    assert.equal(conn.status, 'connected');
    assert.equal(conn.externalAccountId, '9130345678');
    assert.equal(conn.metadata?.homeCurrency, 'USD');
    assert.equal(conn.metadata?.companyName, 'Acme Co');

    const stored = await getIntegrationCredentials(db as unknown as Firestore, workspaceId, connectionId);
    assert.equal(stored.credentials.accessToken, 'access-1');
    assert.equal(stored.credentials.extra?.realmId, '9130345678');
    assert.equal(stored.credentials.extra?.oauthStateHash, undefined, 'the one-time state hash is consumed');

    // the same callback link cannot be used twice
    await assert.rejects(
      () => completeQuickBooksConnect(db as unknown as Firestore, { state: 'x', code: 'c', realmId: '9130345678', browserBindingToken: crypto.randomBytes(32).toString('hex') }),
      /not valid/,
    );

    await disconnectQuickBooks(db as unknown as Firestore, { workspaceId, connectionId, actorUid: owner.uid });
    const after = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { status: string; credentialsEncrypted: string | null };
    assert.equal(after.status, 'disconnected');
    assert.equal(after.credentialsEncrypted, null);
  });

  test('preview writes nothing; import creates records once; a second import duplicates nothing', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const client = fakeClient(qboFixture());
    const connectionId = await connect(db, client);
    const unregister = registerIntegrationSyncAdapter('quickbooks', createQuickBooksSyncAdapter({ client }));
    try {
      const before = await counts(db);
      const preview = await previewIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId });
      assert.equal(preview.kind, 'preview');
      if (preview.kind !== 'preview') throw new Error('no preview');
      assert.ok(preview.records.some(r => r.entityType === 'invoice' && r.action === 'import'));
      assert.ok(preview.records.some(r => r.entityType === 'payment' && r.action === 'import'));
      assert.deepEqual(await counts(db), before, 'preview saved nothing');
      const cursorAfterPreview = (await db.collection('integrationConnections').doc(connectionId).get()).data() as { syncCursor: string | null };
      assert.equal(cursorAfterPreview.syncCursor, null, 'preview keeps the cursor');

      const first = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(first.kind, 'completed');
      if (first.kind !== 'completed') throw new Error('sync did not complete');
      assert.equal(first.run.status, 'succeeded', `quarantine: ${JSON.stringify(await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get().then(s => s.docs.map(d => d.data())))}`);
      assert.ok(first.run.importedCount >= 11, `imported ${first.run.importedCount}`);

      const after = await counts(db);
      assert.equal(after.customers, 1);
      assert.equal(after.vendors, 1);
      assert.equal(after.inventory, 1);
      assert.equal(after.invoices, 1);
      assert.equal(after.bills, 1);
      assert.equal(after.payments, 2);
      assert.equal(after.chartAccounts, 6 + 5);
      assert.equal(after.syncExceptions, 0);

      const invoice = (await db.collection('invoices').where('workspaceId', '==', workspaceId).get()).docs[0]?.data() as { status?: string; amountCents?: number; amountPaidCents?: number; customerName?: string };
      assert.equal(invoice.amountCents, 10000);
      assert.equal(invoice.amountPaidCents, 10000, 'the QuickBooks payment settled the invoice');
      assert.equal(invoice.status, 'paid');
      assert.equal(invoice.customerName, 'Acme Customer');

      const second = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(second.kind, 'completed');
      if (second.kind !== 'completed') throw new Error('second sync did not complete');
      assert.equal(second.run.importedCount, 0, 'nothing is imported twice');
      assert.equal(second.run.updatedCount, 0, 'unchanged records are not updated');
      assert.ok(second.run.skippedCount >= 12, 'every record is skipped as unchanged');
      assert.deepEqual(await counts(db), after, 'counts stay the same after a second import');
    } finally {
      unregister();
    }
  });

  test('a company in another currency is refused for money records and never converted', async () => {
    const db = new QboTestDb();
    seedBook(db, 'USD');
    const client = fakeClient(qboFixture(), 'EUR');
    const connectionId = await connect(db, client);
    const unregister = registerIntegrationSyncAdapter('quickbooks', createQuickBooksSyncAdapter({ client }));
    try {
      const result = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed');
      if (result.kind !== 'completed') throw new Error('sync did not complete');
      assert.equal(result.run.status, 'partial');
      const exceptions = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { entityType: string; reasonCode: string });
      const money = exceptions.filter(e => ['inventoryItem', 'invoice', 'bill', 'payment'].includes(e.entityType));
      assert.equal(money.length, 5, 'item, invoice, bill and two payments are set aside');
      assert.ok(money.every(e => e.reasonCode === 'CURRENCY_MISMATCH'));
      const after = await counts(db);
      assert.equal(after.invoices, 0);
      assert.equal(after.payments, 0);
      assert.equal(after.customers, 1, 'lists that hold no money are still imported');
    } finally {
      unregister();
    }
  });

  test('taxed invoices are quarantined with UNMAPPED_TAX_RATE and the rest imports', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const fixture = qboFixture();
    fixture.Invoice = [{ ...USD_INVOICE, Id: '11', DocNumber: 'INV-11', TxnTaxDetail: { TotalTax: 8.25 } } as unknown as (typeof USD_INVOICE)];
    const client = fakeClient(fixture);
    const connectionId = await connect(db, client);
    const unregister = registerIntegrationSyncAdapter('quickbooks', createQuickBooksSyncAdapter({ client }));
    try {
      const result = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(result.kind, 'completed');
      if (result.kind !== 'completed') throw new Error('sync did not complete');
      assert.equal((await counts(db)).invoices, 0);
      const exceptions = (await db.collection('syncExceptions').where('workspaceId', '==', workspaceId).get()).docs.map(d => d.data() as { entityType: string; externalId: string; reasonCode: string });
      assert.ok(exceptions.some(e => e.externalId === 'Invoice:11' && e.reasonCode === 'UNMAPPED_TAX_RATE'));
      assert.ok(exceptions.some(e => e.externalId === 'Payment:30' && e.reasonCode === 'VALIDATION_REFUSED'), 'a payment for a refused invoice is set aside too, never booked unapplied');
    } finally {
      unregister();
    }
  });
});

describe('QuickBooks review fixes (OPEN-1209)', () => {
  test('an invoice with SubTotalLineDetail and NON tax code, and a bill with NON, map as untaxed', () => {
    const invoice = mapQuickBooksInvoice({
      ...USD_INVOICE,
      Line: [
        { ...USD_INVOICE.Line[0], SalesItemLineDetail: { ...USD_INVOICE.Line[0].SalesItemLineDetail, TaxCodeRef: { value: 'NON' } } },
        { DetailType: 'SubTotalLineDetail', Amount: 100, SubTotalLineDetail: {} },
      ],
      TxnTaxDetail: { TotalTax: 0 },
    }, 'USD');
    assert.equal(invoice.refusal, undefined);
    assert.equal(invoice.value?.amountCents, 10000);
    assert.equal(invoice.value?.items.length, 1, 'the subtotal line is skipped, not imported as an item');

    const bill = mapQuickBooksBill({
      Id: '20', DocNumber: 'B-20', TxnDate: '2026-12-02', DueDate: '2026-12-20', TotalAmt: 40,
      VendorRef: { value: '2', name: 'Paper Supply' },
      Line: [
        { DetailType: 'AccountBasedExpenseLineDetail', Amount: 40, AccountBasedExpenseLineDetail: { AccountRef: { value: '103' }, TaxCodeRef: { value: 'NON' } } },
        { DetailType: 'SubTotalLineDetail', Amount: 40, SubTotalLineDetail: {} },
      ],
    }, 'USD');
    assert.equal(bill.refusal, undefined);
    assert.equal(bill.value?.amountCents, 4000);
  });

  test('a different realm after reauth_required is refused and does not overwrite links or records', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const clientA = fakeClient(qboFixture());
    const oldId = await connect(db, clientA, '111111111');
    const unregister = registerIntegrationSyncAdapter('quickbooks', createQuickBooksSyncAdapter({ client: clientA }));
    try {
      const first = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId: oldId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(first.kind, 'completed');
      const customerBefore = (await db.collection('customers').where('workspaceId', '==', workspaceId).get()).docs[0]?.data() as { name?: string };
      assert.equal(customerBefore.name, 'Acme Customer');
      await markConnectionReauthRequired(db as unknown as Firestore, workspaceId, oldId, 'refresh refused');

      const fixtureB = qboFixture();
      fixtureB.Customer = [{ Id: '1', DisplayName: 'Company B Customer', PrimaryEmailAddr: { Address: 'b@companyb.test' }, MetaData: { LastUpdatedTime: '2026-12-10T09:00:00Z' } }];
      const clientB = fakeClient(fixtureB);
      setQuickBooksClientForTests(clientB);
      const binding = crypto.randomBytes(32).toString('hex');
      const started = await startQuickBooksConnect(db as unknown as Firestore, {
        workspaceId, actorUid: owner.uid, callbackUrl: 'http://localhost:5173/settings/import', browserBindingToken: binding,
      });
      const state = new URL(started.connectUrl).searchParams.get('state') || '';
      await assert.rejects(
        () => completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '222222222', browserBindingToken: binding }),
        /another company/,
      );
      const conn = (await db.collection('integrationConnections').doc(oldId).get()).data() as { status: string; externalAccountId: string };
      assert.equal(conn.status, 'pending_auth');
      assert.equal(conn.externalAccountId, '111111111');
      const customerAfter = (await db.collection('customers').where('workspaceId', '==', workspaceId).get()).docs[0]?.data() as { name?: string };
      assert.equal(customerAfter.name, 'Acme Customer');
    } finally {
      unregister();
    }
  });

  test('disconnect then reconnect the same company reuses its connection id and keeps links', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const client = fakeClient(qboFixture());
    const oldId = await connect(db, client, '333333333');
    const unregister = registerIntegrationSyncAdapter('quickbooks', createQuickBooksSyncAdapter({ client }));
    try {
      const first = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId: oldId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(first.kind, 'completed');
      const before = await counts(db);
      assert.ok(before.externalEntityLinks >= 11);
      await db.collection('integrationConnections').doc(oldId).update({ syncCursor: JSON.stringify({ v: 1, stage: 'Customer', offset: 0 }) });
      await disconnectQuickBooks(db as unknown as Firestore, { workspaceId, connectionId: oldId, actorUid: owner.uid });

      setQuickBooksClientForTests(client);
      const binding = crypto.randomBytes(32).toString('hex');
      const started = await startQuickBooksConnect(db as unknown as Firestore, {
        workspaceId, actorUid: owner.uid, callbackUrl: 'http://localhost:5173/settings/import', browserBindingToken: binding,
      });
      const state = new URL(started.connectUrl).searchParams.get('state') || '';
      const pendingId = state.slice(0, state.indexOf('.'));
      assert.notEqual(pendingId, oldId, 'the disconnected connection is not reused while pending');
      const done = await completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '333333333', browserBindingToken: binding });
      assert.equal(done.connection.id, oldId, 'the same company reuses the old connection id');
      assert.equal(db.read(`integrationConnections/${pendingId}`), undefined, 'the pending connection is removed');
      const conn = (await db.collection('integrationConnections').doc(oldId).get()).data() as { status: string; syncCursor: string | null };
      assert.equal(conn.status, 'connected');
      assert.equal(conn.syncCursor, null, 'the reconnected company reads from the start');

      const second = await runIntegrationConnectionSync(db as unknown as Firestore, { workspaceId, connectionId: oldId, actorUser: owner, runnerDependencies: runnerDependencies(db) });
      assert.equal(second.kind, 'completed');
      if (second.kind !== 'completed') throw new Error('sync did not complete');
      assert.equal(second.run.importedCount, 0, 'recognised records are not imported again');
      assert.equal(second.run.updatedCount, 0);
      assert.equal((await counts(db)).syncExceptions, 0, 'no record falls into the review list');
      assert.deepEqual(await counts(db), before, 'counts stay the same after reconnect');
    } finally {
      unregister();
    }
  });

  test('the sign-in callback requires the browser-binding cookie value', async () => {
    const db = new QboTestDb();
    seedBook(db);
    const client = fakeClient(qboFixture());
    withQuickBooksEnv();
    setQuickBooksClientForTests(client);
    const binding = crypto.randomBytes(32).toString('hex');
    const started = await startQuickBooksConnect(db as unknown as Firestore, {
      workspaceId, actorUid: owner.uid, callbackUrl: 'http://localhost:5173/settings/import', browserBindingToken: binding,
    });
    const state = new URL(started.connectUrl).searchParams.get('state') || '';
    const other = crypto.randomBytes(32).toString('hex');
    await assert.rejects(
      () => completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '9130345678', browserBindingToken: '' }),
      /another browser/,
    );
    await assert.rejects(
      () => completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '9130345678', browserBindingToken: other }),
      /another browser/,
    );
    const done = await completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '9130345678', browserBindingToken: binding });
    assert.equal(done.connection.status, 'connected');
    assert.equal(readQuickBooksBindingCookie(`foo=1; ${QUICKBOOKS_BINDING_COOKIE}=abc123; bar=2`), 'abc123');
    assert.equal(readQuickBooksBindingCookie(undefined), '');
  });

  test('refreshCredentials returns null only for invalid_grant and rethrows temporary errors', async () => {
    const transient = createQuickBooksSyncAdapter({
      client: {
        ...fakeClient({}),
        async refresh() {
          throw new QuickBooksRequestError('QuickBooks sign-in was refused (503 server_error).', 503, 'QUICKBOOKS_TOKEN_ERROR');
        },
      },
    });
    await assert.rejects(
      () => transient.refreshCredentials!({ connection: {} as never, credentials: { refreshToken: 'r' } }),
      /503/,
    );
    const invalid = createQuickBooksSyncAdapter({
      client: {
        ...fakeClient({}),
        async refresh() {
          throw new QuickBooksRequestError('QuickBooks sign-in was refused (400 invalid_grant).', 401, 'invalid_grant');
        },
      },
    });
    assert.equal(await invalid.refreshCredentials!({ connection: {} as never, credentials: { refreshToken: 'r' } }), null);
  });
});

function qboJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Shapes copied from a QuickBooks Online sandbox company's API answers, with made-up names and amounts. */
const SANDBOX_SHAPE_INVOICE = {
  Id: '110', DocNumber: 'INV-110', TxnDate: '2026-12-03', DueDate: '2026-12-18', TotalAmt: 125.5,
  CustomerRef: { value: '7', name: 'Maple Studio' },
  Line: [
    { Id: '1', LineNum: 1, Amount: 100.5, DetailType: 'SalesItemLineDetail', Description: 'Design', SalesItemLineDetail: { ItemRef: { value: '9', name: 'Design' }, Qty: 1, UnitPrice: 100.5, TaxCodeRef: { value: 'NON' } } },
    { Id: '2', LineNum: 2, Amount: 25, DetailType: 'SalesItemLineDetail', Description: 'Hosting', SalesItemLineDetail: { ItemRef: { value: '10', name: 'Hosting' }, Qty: 1, UnitPrice: 25, TaxCodeRef: { value: 'NON' } } },
    { Id: '3', DetailType: 'SubTotalLineDetail', Amount: 125.5, SubTotalLineDetail: {} },
  ],
  TxnTaxDetail: { TotalTax: 0 },
  MetaData: { LastUpdatedTime: '2026-12-03T10:00:00Z' },
};

const SANDBOX_SHAPE_BILL = {
  Id: '210', DocNumber: 'B-210', TxnDate: '2026-12-04', DueDate: '2026-12-20', TotalAmt: 80,
  VendorRef: { value: '8', name: 'Cedar Parts' },
  Line: [
    { Id: '1', LineNum: 1, Amount: 80, DetailType: 'AccountBasedExpenseLineDetail', Description: 'Parts', AccountBasedExpenseLineDetail: { AccountRef: { value: '103', name: 'Office Supplies' }, TaxCodeRef: { value: 'NON' } } },
  ],
  TxnTaxDetail: { TotalTax: 0 },
  MetaData: { LastUpdatedTime: '2026-12-04T10:00:00Z' },
};

describe('QuickBooks real HTTP client against recorded answers (OPEN-1209)', () => {
  test('companyInfo reads Preferences CurrencyPrefs HomeCurrency, and query sends orderby and Active filter', async () => {
    const urls: string[] = [];
    const fetchImpl = async (url: string): Promise<Response> => {
      urls.push(url);
      if (url.includes('/tokens/bearer')) {
        return qboJson({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, token_type: 'bearer' });
      }
      const sql = new URL(url).searchParams.get('query') || '';
      if (sql === 'select * from Preferences') {
        return qboJson({ QueryResponse: { Preferences: { CurrencyPrefs: { HomeCurrency: { value: 'USD' } } } } });
      }
      if (sql === 'select * from CompanyInfo') {
        return qboJson({ QueryResponse: { CompanyInfo: [{ Id: '1', CompanyName: 'Maple Studio LLC', CurrencyRef: { value: 'CAD' } }] } });
      }
      if (sql.startsWith('select * from Invoice')) {
        return qboJson({ QueryResponse: { Invoice: [SANDBOX_SHAPE_INVOICE], startPosition: 1, maxResults: 50 } });
      }
      if (sql.startsWith('select * from Bill')) {
        return qboJson({ QueryResponse: { Bill: [SANDBOX_SHAPE_BILL], startPosition: 1, maxResults: 50 } });
      }
      if (sql.startsWith('select * from Customer')) {
        return qboJson({ QueryResponse: { Customer: [{ Id: '7', DisplayName: 'Maple Studio', Active: false }], startPosition: 1, maxResults: 50 } });
      }
      return qboJson({ QueryResponse: {} });
    };
    withQuickBooksEnv();
    const client = createHttpQuickBooksClient(undefined, fetchImpl);
    const info = await client.companyInfo({ realmId: '9130345678', accessToken: 'access-1' });
    assert.equal(info.homeCurrency, 'USD', 'Preferences wins over the legacy CompanyInfo CurrencyRef');
    assert.equal(info.name, 'Maple Studio LLC');
    assert.equal(urls.length, 2, 'Preferences and CompanyInfo are the only calls');

    const invoicePage = await client.query({ realmId: '9130345678', accessToken: 'access-1', entity: 'Invoice', offset: 0, limit: 50 });
    assert.equal(invoicePage.rows.length, 1);
    const mappedInvoice = mapQuickBooksInvoice(invoicePage.rows[0], 'USD');
    assert.equal(mappedInvoice.refusal, undefined, 'sandbox-shaped invoice maps');
    assert.equal(mappedInvoice.value?.amountCents, 12550);
    assert.equal(mappedInvoice.value?.items.length, 2, 'the subtotal line is skipped');

    const billPage = await client.query({ realmId: '9130345678', accessToken: 'access-1', entity: 'Bill', offset: 0, limit: 50 });
    const mappedBill = mapQuickBooksBill(billPage.rows[0], 'USD');
    assert.equal(mappedBill.refusal, undefined, 'sandbox-shaped bill maps');
    assert.equal(mappedBill.value?.amountCents, 8000);

    const customerPage = await client.query({ realmId: '9130345678', accessToken: 'access-1', entity: 'Customer', offset: 0, limit: 50 });
    assert.equal(customerPage.rows.length, 1, 'inactive customers are returned');
    const queries = urls.map(url => new URL(url).searchParams.get('query') || '');
    assert.ok(queries.includes('select * from Invoice orderby Id startposition 1 maxresults 50'));
    assert.ok(queries.includes('select * from Bill orderby Id startposition 1 maxresults 50'));
    assert.ok(queries.includes('select * from Customer where Active in (true, false) orderby Id startposition 1 maxresults 50'));
  });

  test('token errors keep only invalid_grant as reauth and leave 5xx as temporary', async () => {
    withQuickBooksEnv();
    const invalid = createHttpQuickBooksClient(undefined, async () => qboJson({ error: 'invalid_grant' }, 400));
    await assert.rejects(
      () => invalid.refresh('r'),
      (err: unknown) => err instanceof QuickBooksRequestError && err.code === 'invalid_grant' && err.status === 401,
    );
    const unavailable = createHttpQuickBooksClient(undefined, async () => qboJson({ error: 'server_error' }, 503));
    await assert.rejects(
      () => unavailable.refresh('r'),
      (err: unknown) => err instanceof QuickBooksRequestError && err.code === 'QUICKBOOKS_TOKEN_ERROR' && err.status === 503,
    );
  });
});
