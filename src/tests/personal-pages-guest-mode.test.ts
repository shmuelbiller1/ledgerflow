import test from 'node:test';
import assert from 'node:assert/strict';
import { endGuestDatabase, guestRows, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { guestOfferRecipe } from '../areas/reports/domain/personalPages/guestOffer';
import { fiveShopsBooks } from './helpers/fiveShops';
import { guestFirestore, runGuestReport } from '../areas/reports/ui/guestReport';
import { OWN_PAGE_REPORTS, brickProblem, checkRecipe, partRequests, parseRecipeStore, withRecipe } from '../lib/ownPages';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import { reportFilterLabels } from '../lib/dimensionUtils';
import { executeRegisteredReport } from '../server/services/registeredReportsService';
import { MemoryDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';

const FIXED_TODAY = '2026-11-30';

function openGuest(): void {
  startGuestDatabase();
  initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
}

test('guest sample books: simple, five shops, complex and empty have the promised shape', () => {
  openGuest();
  try {
    assert.equal(buildGuestSampleBook('simple', FIXED_TODAY).tables.transactions?.length, 4);
    const five = loadGuestSampleBook('five-shops', FIXED_TODAY);
    assert.equal(five.tables.transactions?.length, fiveShopsBooks('USD', 'five-shops', false, FIXED_TODAY).transactions.length);
    assert.equal(five.dimensions[0].id, 'location');
    assert.equal(five.dimensions[0].name, 'Location');
    assert.equal(guestRows('dimensionNodes').length, 5);
    const complex = loadGuestSampleBook('complex', FIXED_TODAY);
    assert.ok(complex.tables.transactions!.length >= 5000, 'complex has at least 5,000 entries');
    const txs = guestRows('transactions').map(row => row.data) as Array<Record<string, unknown>>;
    assert.ok(txs.some(tx => tx.currency === 'EUR') && txs.some(tx => tx.currency === 'USD'), 'two currencies');
    assert.ok(txs.some(tx => Array.isArray(tx.lines) && (tx.lines as Array<Record<string, unknown>>).some(line => Array.isArray(line.splitAllocations))), 'split entries');
    assert.ok(txs.some(tx => String(tx.date).startsWith('2025-')) && txs.some(tx => String(tx.date).startsWith('2026-')), 'two years');
    assert.ok(guestRows('bills').some(row => row.data.status === 'unpaid'));
    assert.ok(guestRows('invoices').some(row => row.data.status === 'partially_paid'));
    loadGuestSampleBook('empty', FIXED_TODAY);
    assert.equal(guestRows('transactions').length, 0);
    assert.equal(guestRows('chartAccounts').length, 0);
  } finally {
    endGuestDatabase();
  }
});

test('simple sample: guest reports run locally from the small made-up books', async () => {
  openGuest();
  try {
    loadGuestSampleBook('simple', FIXED_TODAY);
    const pl = await runGuestReport('/api/v1/reports/registry/profit-and-loss?workspaceId=guest&startDate=2026-01-01&endDate=2026-12-31');
    assert.equal(pl.rows.find(row => row.id === 'acc:simple-income')?.cells.amountCents, 180_000);
    assert.equal(pl.rows.find(row => row.id === 'acc:simple-expense')?.cells.amountCents, 45_000);
    const sheet = await runGuestReport('/api/v1/reports/registry/balance-sheet?workspaceId=guest&endDate=2026-12-31');
    assert.equal(sheet.rows.find(row => row.id === 'acc:simple-bank')?.cells.balanceCents, 1_185_000);
  } finally {
    endGuestDatabase();
  }
});

test('complex sample: one credit note and one bank account with lines, all in the guest workspace', () => {
  openGuest();
  try {
    loadGuestSampleBook('complex', FIXED_TODAY);
    for (const table of ['customers', 'vendors', 'invoices', 'bills', 'payments', 'creditNotes', 'bankLines', 'transactions']) {
      assert.ok(guestRows(table).length > 0, `complex has ${table}`);
      assert.ok(guestRows(table).every(row => row.data.workspaceId === 'guest'), `${table}: every row belongs to the guest workspace`);
    }
    const creditNotes = guestRows('creditNotes').map(row => row.data);
    assert.equal(creditNotes.length, 1, 'one credit note');
    assert.equal(creditNotes[0].number, 'CX-CN-001');
    assert.equal(creditNotes[0].customerId, 'cx-customer-3');
    assert.equal(creditNotes[0].status, 'applied');
    assert.equal(creditNotes[0].amountCents, 30_000);
    assert.equal(creditNotes[0].refundedCents, 30_000);
    assert.deepEqual(creditNotes[0].refundTransactionIds, ['cx-cn-1-post']);
    const bankLines = guestRows('bankLines').map(row => row.data);
    const accounts = new Set(bankLines.map(line => line.accountId));
    assert.deepEqual([...accounts], ['cx-bank'], 'bank lines sit on one bank account');
    const entries = new Map(guestRows('transactions').map(row => [row.id, row.data]));
    for (const line of bankLines) {
      assert.equal(line.status, 'matched');
      assert.ok(entries.has(String(line.matchedTransactionId)), `bank line ${String(line.id)} names its entry`);
      if (line.matchedPaymentId) assert.ok(guestRows('payments').some(row => row.id === line.matchedPaymentId), `bank line ${String(line.id)} names its payment`);
    }
  } finally {
    endGuestDatabase();
  }
});

test('complex sample: the credit note is in the ledger, and AR aging agrees with the balance sheet', async () => {
  openGuest();
  try {
    loadGuestSampleBook('complex', FIXED_TODAY);
    const entries = guestRows('transactions').map(row => row.data);
    const creditEntry = entries.find(entry => entry.id === 'cx-cn-1-post');
    assert.ok(creditEntry, 'the credit note has its ledger entry');
    assert.equal((creditEntry.metadata as Record<string, unknown>).type, 'credit-refund');
    assert.equal((creditEntry.metadata as Record<string, unknown>).refundOfCreditId, 'cx-cn-1');
    const bankLine = guestRows('bankLines').find(row => row.data.matchedTransactionId === 'cx-cn-1-post');
    assert.equal(bankLine?.data.amountCents, -30_000, 'the bank shows the credit refund');
    const sheet = await runGuestReport('/api/v1/reports/registry/balance-sheet?workspaceId=guest&endDate=2026-12-31');
    const ar = Math.abs(Number(sheet.rows.find(row => row.id === 'acc:cx-ar')?.cells.balanceCents ?? NaN));
    const aging = await runGuestReport('/api/v1/reports/registry/ar-aging-summary?workspaceId=guest&asOfDate=2026-12-31');
    const agingRows = aging.rows.reduce((sum, row) => sum + Number(row.cells.totalCents ?? 0), 0);
    assert.equal(ar, 240_000, 'A/R stays the open invoices; the credit was refunded in cash');
    assert.equal(agingRows, ar, 'aging equals A/R and has no open credit left');
    assert.equal(Number(aging.rows.find(row => row.id === 'party:cx-customer-3')?.cells.totalCents ?? NaN), 150_000, 'invoice 3 stays open');
  } finally {
    endGuestDatabase();
  }
});

test('the guest sample offer can be kept in every sample book, and the empty book has no offer', () => {
  const sample = buildSampleBusinessYear({ workspaceId: 'guest', today: FIXED_TODAY });
  interface OfferCase {
    name: string;
    accounts: Array<{ id: string; type?: string; category?: string }>;
    vendors: Array<{ id: string }>;
    dimensions: Array<{ id: string; name?: string }>;
    nodes: Array<{ id: string; dimensionId: string; status?: string }>;
  }
  const fromBook = (kind: 'simple' | 'five-shops' | 'complex' | 'empty'): OfferCase => {
    const book = buildGuestSampleBook(kind, FIXED_TODAY);
    return {
      name: kind,
      accounts: (book.tables.chartAccounts || []) as Array<{ id: string; type?: string; category?: string }>,
      vendors: (book.tables.vendors || []) as Array<{ id: string }>,
      dimensions: book.dimensions,
      nodes: (book.tables.dimensionNodes || []) as Array<{ id: string; dimensionId: string; status?: string }>,
    };
  };
  const cases: OfferCase[] = [
    { name: 'default sample company', accounts: sample.accounts as Array<{ id: string; type?: string; category?: string }>, vendors: sample.vendors as Array<{ id: string }>, dimensions: sample.workspace.dimensions || [], nodes: [] },
    ...(['simple', 'five-shops', 'complex', 'empty'] as const).map(fromBook),
  ];
  for (const entry of cases) {
    const recipe = guestOfferRecipe(entry);
    if (entry.name === 'empty') {
      assert.equal(recipe, null, 'empty: no account means no offer button');
      continue;
    }
    assert.ok(recipe, `${entry.name}: has an offer`);
    const labelIds = reportFilterLabels(entry.dimensions).map(dimension => dimension.id);
    const values: Record<string, string[]> = {};
    for (const node of entry.nodes) if (node.status !== 'archived') (values[node.dimensionId] ||= []).push(node.id);
    const context = {
      labelIds,
      ...(Object.keys(values).length ? { labelValues: values } : {}),
      accountIds: entry.accounts.map(account => account.id),
      vendorIds: entry.vendors.map(vendor => vendor.id),
    };
    assert.ok(checkRecipe(recipe, context), `${entry.name}: recipe passes the book's own context`);
    assert.ok(recipe.bricks.every(brick => brickProblem(brick, context) === null), `${entry.name}: every brick can be shown`);
    const accountBricks = recipe.bricks.filter(brick => brick.account);
    assert.ok(accountBricks.length > 0, `${entry.name}: offer is built from the book's accounts`);
    for (const brick of accountBricks) assert.ok(entry.accounts.some(account => account.id === brick.account), `${entry.name}: account ${brick.account} exists in the book`);
    if (entry.name === 'five-shops') assert.equal(recipe.name, 'My shops', 'five shops keeps its rich page');
    const kept = withRecipe(null, recipe, undefined, context);
    assert.ok('text' in kept, `${entry.name}: the offer can be kept`);
    assert.equal(parseRecipeStore(kept.text).recipes[0].name, recipe.name, `${entry.name}: kept page is stored`);
  }
});

test('guest cash-basis profit and loss includes the paid sample invoices and bills in complex and five shops', async () => {
  for (const kind of ['five-shops', 'complex'] as const) {
    startGuestDatabase();
    try {
      initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } } });
      loadGuestSampleBook(kind, FIXED_TODAY);
      const report = (basis: 'accrual' | 'cash') => runGuestReport(`/api/v1/reports/registry/profit-and-loss?workspaceId=guest&startDate=2025-01-01&endDate=2025-12-31${basis === 'cash' ? '&basis=cash' : ''}`);
      const accrual = await report('accrual');
      const cash = await report('cash');
      const amount = (output: Awaited<typeof accrual>, account: string) => Number(output.rows.find(row => row.id === `acc:${account}`)?.cells.amountCents ?? NaN);
      if (kind === 'five-shops') {
        const accrualRepairs = amount(accrual, 'shop-repairs');
        const cashRepairs = amount(cash, 'shop-repairs');
        assert.equal(cashRepairs, 350_000, 'five shops: cash repairs include the 25,000 paid on bill 2 and leave out the unpaid bills');
        assert.equal(accrualRepairs - cashRepairs, 218_000, 'five shops: the unpaid 148,000 and 70,000 are the only difference');
      } else {
        assert.equal(amount(accrual, 'cx-income') - amount(cash, 'cx-income'), 240_000, 'complex: unpaid invoice amounts 90,000 + 150,000 are left out of cash income');
        assert.equal(amount(accrual, 'cx-costs') - amount(cash, 'cx-costs'), 145_000, 'complex: unpaid bill amounts 70,000 + 75,000 are left out of cash costs');
      }
    } finally {
      endGuestDatabase();
    }
  }
});

test('guest My pages reports run locally from the sample books, with labels and cash entries', async () => {
  openGuest();
  try {
    loadGuestSampleBook('five-shops', FIXED_TODAY);
    const pl = await runGuestReport('/api/v1/reports/registry/profit-and-loss?workspaceId=guest&startDate=2026-01-01&endDate=2026-12-31&labels=location%3Dalder');
    const income = pl.rows.find(row => row.id === 'acc:shop-income');
    assert.equal(income?.cells.amountCents, 2_310_000, 'Alder Shop sales income: 11 months of 210,000');
    const gl = await runGuestReport('/api/v1/reports/registry/general-ledger?workspaceId=guest&startDate=2026-04-01&endDate=2026-12-31&accountId=shop-electricity&basis=cash');
    const account = gl.rows.find(row => row.id === 'gl:account:shop-electricity');
    assert.ok(Number(account?.cells.runningBalanceCents) > 0, 'cash entries include entries before the period in the running balance');
    assert.equal(gl.scope.basis, 'cash');
  } finally {
    endGuestDatabase();
  }
});


test('every sample book is built from today: the whole year before and this year up to today', () => {
  for (const today of ['2027-01-01', '2027-06-15', '2026-12-31']) {
    const year = today.slice(0, 4);
    const lastYear = String(Number(year) - 1);
    for (const kind of ['simple', 'five-shops', 'complex'] as const) {
      const book = buildGuestSampleBook(kind, today);
      const rows = book.tables.transactions as Array<Record<string, unknown>>;
      const dates = rows.map(row => String(row.date));
      assert.ok(dates.length > 0, `${kind} ${today}: has entries`);
      assert.ok(dates.every(date => date >= `${lastYear}-01-01` && date <= today), `${kind} ${today}: no entry before last year or after today`);
      assert.ok(dates.some(date => date.startsWith(lastYear)), `${kind} ${today}: last year has entries`);
      assert.ok(dates.some(date => date.startsWith(year)), `${kind} ${today}: this year has entries`);
      if (kind !== 'simple') {
        const months: string[] = [];
        for (let y = Number(lastYear); y <= Number(year); y++) {
          for (let m = 1; m <= 12; m++) {
            const month = `${y}-${String(m).padStart(2, '0')}`;
            if (`${month}-01` > today) continue;
            months.push(month);
          }
        }
        for (const month of months) assert.ok(dates.some(date => date.startsWith(month)), `${kind} ${today}: ${month} has entries`);
      }
    }
  }
});

test('complex book spreads its entries across the whole period, not stopping in March 2026', () => {
  for (const today of ['2026-06-15', '2027-01-01']) {
    const book = buildGuestSampleBook('complex', today);
    const rows = book.tables.transactions as Array<Record<string, unknown>>;
    assert.ok(rows.length >= 5000 && rows.length <= 5300, `complex ${today}: ${rows.length} entries`);
    const dates = rows.map(row => String(row.date)).sort();
    assert.equal(dates[0], `${Number(today.slice(0, 4)) - 1}-01-01`);
    assert.equal(dates[dates.length - 1], today);
    assert.ok(dates.some(date => date.startsWith(today.slice(0, 7))), `${today}: has entries in the current month`);
    for (const bill of book.tables.bills as Array<Record<string, unknown>>) {
      assert.ok(String(bill.date) >= `${Number(today.slice(0, 4)) - 1}-01-01` && String(bill.date) <= today, `${today}: bill date ${bill.date} is in the books`);
    }
  }
});

test('the guest database does real order, limit, array-contains and number comparison, and refuses an unknown test', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({
      workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } },
      transactions: {
        nine: { id: 'nine', workspaceId: 'guest', amountCents: 9, tags: ['red'], date: '2026-01-02' },
        ten: { id: 'ten', workspaceId: 'guest', amountCents: 10, tags: ['blue'], date: '2026-01-01' },
        hundred: { id: 'hundred', workspaceId: 'guest', amountCents: 100, tags: ['red', 'blue'], date: '2026-01-03' },
      },
    });
    const db = guestFirestore();
    const high = await db.collection('transactions').where('workspaceId', '==', 'guest').where('amountCents', '>=', 10).get();
    assert.deepEqual(high.docs.map(doc => doc.id).sort(), ['hundred', 'ten'], '9 is not greater than or equal to 10');
    const ordered = await db.collection('transactions').where('workspaceId', '==', 'guest').orderBy('amountCents', 'desc').limit(2).get();
    assert.deepEqual(ordered.docs.map(doc => doc.id), ['hundred', 'ten'], 'orderBy desc and limit are applied');
    const tagged = await db.collection('transactions').where('tags', 'array-contains', 'red').get();
    assert.deepEqual(tagged.docs.map(doc => doc.id).sort(), ['hundred', 'nine'], 'array-contains finds rows with the value');
    await assert.rejects(
      () => db.collection('transactions').where('amountCents', 'not-a-test' as never, 1).get(),
      /unsupported|does not support/i,
      'an unknown query test is refused, never silently empty',
    );
  } finally {
    endGuestDatabase();
  }
});

test('every report a page can hold gives the same figures in guest mode as on the server for the five shops', async () => {
  const books = fiveShopsBooks('USD', 'guest', false, FIXED_TODAY);
  openGuest();
  try {
    loadGuestSampleBook('five-shops', FIXED_TODAY);
    const db = new MemoryDb();
    db.seed('workspaces/guest', {
      id: 'guest', uid: 'owner', currency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, roles: { owner: 'owner' },
      dimensions: [{ id: 'location', name: 'Location', role: 'informational' }],
    });
    for (const account of books.accounts) db.seed(`chartAccounts/${account.id}`, { ...account, workspaceId: 'guest', uid: 'owner' });
    for (const node of books.dimensionNodes) db.seed(`dimensionNodes/${node.dimensionId}:${node.id}`, { ...node, workspaceId: 'guest' });
    for (const tx of books.transactions) db.seed(`transactions/${tx.id}`, { ...tx, workspaceId: 'guest', uid: 'owner' });
    for (const vendor of books.vendors) db.seed(`vendors/${vendor.id}`, { ...vendor, workspaceId: 'guest' });
    for (const bill of books.bills) db.seed(`bills/${bill.id}`, { ...bill, workspaceId: 'guest' });
    const scope = {
      db: db as unknown as Firestore,
      authorize: async (id: string) => ({ wsDoc: null, data: db.read(`workspaces/${id}`) ?? {} }),
    };
    for (const [reportId, meta] of Object.entries(OWN_PAGE_REPORTS)) {
      const part = { report: reportId, period: 'this-year' as const, compare: 'none' as const, labels: meta.labels ? 'location=alder' : '' };
      const path = partRequests(part, 'guest', FIXED_TODAY).now;
      const params = Object.fromEntries(new URL(path, 'https://books.test').searchParams.entries());
      delete params.workspaceId;
      const settle = async <T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string }> => {
        try { return { ok: true, value: await work() }; }
        catch (error) { return { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      };
      const fromGuest = await settle(() => runGuestReport(path));
      const fromServer = await settle(() => executeRegisteredReport(scope as never, { uid: 'owner' } as never, 'guest', reportId, params));
      assert.equal(fromGuest.ok, fromServer.ok, `${reportId}: guest and server agree whether the report can be shown`);
      if (!fromGuest.ok || !fromServer.ok) {
        assert.equal(fromGuest.ok ? '' : fromGuest.message, fromServer.ok ? '' : fromServer.message, `${reportId}: same refusal reason`);
        continue;
      }
      const shape = (output: typeof fromGuest.value) => ({
        reportId: output.reportId, columns: output.columns, rows: [...output.rows].sort((a, b) => a.id.localeCompare(b.id)), totals: output.totals, emptyMessage: output.emptyMessage,
      });
      assert.deepEqual(shape(fromGuest.value), shape(fromServer.value), `${reportId}: guest and server figures match`);
    }
  } finally {
    endGuestDatabase();
  }
});

test('unpaid bills and invoices agree between the aging reports and the balance sheet in guest mode', async () => {
  for (const kind of ['five-shops', 'complex'] as const) {
    startGuestDatabase();
    try {
      initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } } });
      loadGuestSampleBook(kind, FIXED_TODAY);
      const sheet = await runGuestReport('/api/v1/reports/registry/balance-sheet?workspaceId=guest&endDate=2026-12-31');
      const apRow = sheet.rows.find(row => row.id === (kind === 'five-shops' ? 'acc:shop-ap' : 'acc:cx-ap'));
      const aging = await runGuestReport('/api/v1/reports/registry/ap-aging-summary?workspaceId=guest&asOfDate=2026-12-31');
      const agingTotal = aging.rows.filter(row => row.id.startsWith('party:')).reduce((sum, row) => sum + Number(row.cells.totalCents ?? 0), 0);
      assert.equal(Math.abs(Number(apRow?.cells.balanceCents ?? NaN)), agingTotal, `${kind}: accounts payable on the balance sheet equals the unpaid bills`);
      if (kind === 'complex') {
        const arRow = sheet.rows.find(row => row.id === 'acc:cx-ar');
        const arAging = await runGuestReport('/api/v1/reports/registry/ar-aging-summary?workspaceId=guest&asOfDate=2026-12-31');
        const arTotal = arAging.rows.filter(row => row.id.startsWith('party:')).reduce((sum, row) => sum + Number(row.cells.totalCents ?? 0), 0);
        assert.equal(Math.abs(Number(arRow?.cells.balanceCents ?? NaN)), arTotal, 'complex: accounts receivable on the balance sheet equals the open invoices');
      }
    } finally {
      endGuestDatabase();
    }
  }
});


test('changing the sample book keeps the guest CRM rows and fits the chosen book', () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({
      workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } },
      leads: { 'lead-1': { id: 'lead-1', workspaceId: 'guest', name: 'Ada Lead', companyName: 'Ada Co' } },
      deals: { 'deal-1': { id: 'deal-1', workspaceId: 'guest', title: 'Ada deal', stage: 'proposal' } },
    });
    loadGuestSampleBook('five-shops', FIXED_TODAY);
    assert.deepEqual(guestRows('leads').map(row => row.id), ['lead-1']);
    assert.deepEqual(guestRows('deals').map(row => row.id), ['deal-1']);
    loadGuestSampleBook('complex', FIXED_TODAY);
    assert.deepEqual(guestRows('leads').map(row => row.id), ['lead-1']);
    assert.deepEqual(guestRows('deals').map(row => row.id), ['deal-1']);
  } finally {
    endGuestDatabase();
  }
});
