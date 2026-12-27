/**
 * OPEN-1209 (BK-02): QuickBooks Online API import.
 *
 * Checks the mapping rules that decide money, the preview (writes nothing), an import through the
 * existing commands, a second import that duplicates nothing, refusals for tax and currency
 * mismatches, and the one-time OAuth state.
 */
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import type { Firestore } from '../server/db/firestore';
import { registerIntegrationSyncAdapter, previewIntegrationConnectionSync, runIntegrationConnectionSync } from '../server/integrations/syncEngine';
import { getIntegrationCredentials } from '../server/integrations/connectionVault';
import {
  mapQuickBooksAccount,
  mapQuickBooksBill,
  mapQuickBooksInvoice,
  mapQuickBooksItem,
  mapQuickBooksPayment,
} from '../areas/platform/domain/quickBooksEntities';
import {
  setQuickBooksClientForTests,
  type QuickBooksClientLike,
  type QuickBooksQueryEntity,
} from '../areas/platform/server/quickBooksClient';
import { createQuickBooksSyncAdapter } from '../areas/platform/server/quickBooksSyncAdapter';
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

async function connect(db: QboTestDb, client: QuickBooksClientLike): Promise<string> {
  withQuickBooksEnv();
  setQuickBooksClientForTests(client);
  const started = await startQuickBooksConnect(db as unknown as Firestore, {
    workspaceId,
    actorUid: owner.uid,
    callbackUrl: 'http://localhost:5173/settings/import',
  });
  const state = new URL(started.connectUrl).searchParams.get('state') || '';
  assert.equal(new URL(started.connectUrl).searchParams.get('scope'), 'com.intuit.quickbooks.accounting');
  const done = await completeQuickBooksConnect(db as unknown as Firestore, { state, code: 'auth-code', realmId: '9130345678' });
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
      () => completeQuickBooksConnect(db as unknown as Firestore, { state: 'x', code: 'c', realmId: '9130345678' }),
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
