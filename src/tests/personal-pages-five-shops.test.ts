/**
 * Personal pages PR2: five shops and the second business through the real reports, in dollars, yen and dinar.
 * Fictional books only (fiveShops.ts); nothing here writes to a workspace.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { executeRegisteredReport } from '../server/services/registeredReportsService';
import { profitByLabel } from '../server/reports/byLabel';
import {
  brickPartWithChoices, checkRecipe, entriesRequests, linkedOwnPage, OWN_PAGE_REPORTS, ownPageFromLink, ownPageLink, partRequests,
  type PageRecipe, type RecipeBrick,
} from '../lib/ownPages';
import { offerPageFromInput, parseOwnPageOffer } from '../areas/reports/domain/personalPages/offer';
import { offerPageInput } from '../areas/reports/domain/personalPages/offer';
import {
  ALDER_UNITS, FIVE_SHOPS, FIVE_SHOPS_PAGE, PROJECT_PAGE, fiveShopsBooks, fiveShopsPage, type FiveShopsBooks,
} from './helpers/fiveShops';
import { MemoryDb } from './helpers/commandTestUtils';

const FIXED_TODAY = '2026-11-30';

function seedBooks(books: Pick<FiveShopsBooks, 'workspaceId' | 'currency' | 'accounts' | 'dimensionNodes' | 'transactions'> & Partial<Pick<FiveShopsBooks, 'vendors' | 'bills'>>, extraTransactions: FiveShopsBooks['transactions'] = []): { db: MemoryDb; execute: (reportId: string, params?: Record<string, unknown>, workspaceId?: string) => Promise<Awaited<ReturnType<typeof executeRegisteredReport>>> } {
  const db = new MemoryDb();
  const dimensionIds = new Set(books.dimensionNodes.map(node => node.dimensionId));
  db.seed(`workspaces/${books.workspaceId}`, {
    id: books.workspaceId, uid: 'owner', currency: books.currency, timezone: 'UTC', fiscalYearStartMonth: 1, roles: { owner: 'owner' },
    dimensions: [
      ...(dimensionIds.has('location') ? [{ id: 'location', name: 'Location', role: 'informational' }] : []),
      ...(dimensionIds.has('project') ? [{ id: 'project', name: 'Project', role: 'informational' }] : []),
    ],
  });
  for (const account of books.accounts) {
    db.seed(`chartAccounts/${books.workspaceId}:${account.id}`, { ...account, workspaceId: books.workspaceId, uid: 'owner' });
  }
  for (const node of books.dimensionNodes) {
    db.seed(`dimensionNodes/${books.workspaceId}:${node.dimensionId}:${node.id}`, { ...node, workspaceId: books.workspaceId });
  }
  for (const tx of [...books.transactions, ...extraTransactions]) {
    db.seed(`transactions/${books.workspaceId}:${tx.id}`, { ...tx, workspaceId: books.workspaceId, uid: 'owner' });
  }
  for (const vendor of books.vendors ?? []) db.seed(`vendors/${vendor.id}`, { ...vendor, workspaceId: books.workspaceId });
  for (const bill of books.bills ?? []) db.seed(`bills/${bill.id}`, { ...bill, workspaceId: books.workspaceId });
  const readScope = {
    db: db as unknown as Firestore,
    authorize: async (id: string) => ({ wsDoc: null, data: db.read(`workspaces/${id}`) ?? {} }),
  };
  return {
    db,
    execute: (reportId, params = {}, workspaceId = books.workspaceId) =>
      executeRegisteredReport(readScope as never, { uid: 'owner' } as never, workspaceId, reportId, params),
  };
}

function pageOf(input: unknown): PageRecipe {
  const checked = offerPageFromInput(offerPageInput.parse(input), 'five-shops-page');
  assert.ok(checked, 'the five-shop page passes the same checks as save');
  return checked;
}

function paramsOf(path: string): Record<string, string> {
  const url = new URL(path, 'https://books.test');
  const params = Object.fromEntries(url.searchParams.entries());
  delete params.workspaceId;
  return params;
}

const rowAmount = (output: { readonly rows: ReadonlyArray<{ id: string; cells: Record<string, unknown> }> }, id: string) =>
  output.rows.find(row => row.id === id)?.cells.amountCents;

test('the sample page keeps its default names, and only an empty field falls back', () => {
  const empty = fiveShopsPage({ name: '  ', shop: '', when: '', compare: ' ' });
  assert.equal(empty.name, 'My shops');
  assert.deepEqual(empty.choices.map(choice => choice.name), ['Shop', 'When', 'Compare with']);
  const named = fiveShopsPage({ name: 'החנויות שלי', shop: 'חנות', when: 'מתי', compare: 'השוואה עם' });
  assert.equal(named.name, 'החנויות שלי');
  assert.deepEqual(named.choices.map(choice => choice.name), ['חנות', 'מתי', 'השוואה עם']);
});

for (const currency of ['USD', 'JPY', 'KWD'] as const) {
  test(`five shops in ${currency}: electricity, sales, profit and unpaid bills match the official reports`, async () => {
    const books = fiveShopsBooks(currency, 'five-shops', false, FIXED_TODAY);
    const { execute } = seedBooks(books);
    const recipe = pageOf(FIVE_SHOPS_PAGE);
    assert.deepEqual(parseOwnPageOffer(recipe), checkRecipe(recipe));

    const electricityBrick = recipe.bricks.find(brick => brick.id === 'electricity')!;
    const alderPart = brickPartWithChoices(electricityBrick, recipe.choices)!;
    const alderUrl = partRequests(alderPart, books.workspaceId, '2026-12-27').now;
    const alderOutput = await execute('profit-and-loss', paramsOf(alderUrl));
    assert.equal(alderOutput.scope.baseCurrency, currency);
    const alderLabel = profitByLabel(books.accounts, books.transactions, 'location', '2026-01-01', '2026-12-31', currency, books.dimensionNodes);
    const alderColumn = alderLabel.columns.find(column => column.value === 'alder')!;
    assert.equal(rowAmount(alderOutput, 'acc:shop-electricity'), alderColumn.accounts['shop-electricity'], 'Electricity for Alder Shop equals the by-label report');
    assert.equal(rowAmount(alderOutput, 'acc:shop-income'), alderColumn.accounts['shop-income']);
    assert.equal(alderOutput.totals?.amountCents, alderColumn.netIncome, 'profit for the shop equals the by-label report');

    // the five shops add back to the whole profit and loss (one account, five Location values)
    const allShops = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
    const sumIncome = FIVE_SHOPS.reduce((sum, shop) => sum + (profitByLabel(books.accounts, books.transactions, 'location', '2026-01-01', '2026-12-31', currency, books.dimensionNodes).columns.find(c => c.value === shop.id)?.accounts['shop-income'] ?? 0), 0);
    assert.equal(rowAmount(allShops, 'acc:shop-income'), sumIncome);
    assert.equal(rowAmount(allShops, 'acc:shop-electricity'), FIVE_SHOPS.reduce((sum, shop) => sum + (profitByLabel(books.accounts, books.transactions, 'location', '2026-01-01', '2026-12-31', currency, books.dimensionNodes).columns.find(c => c.value === shop.id)?.accounts['shop-electricity'] ?? 0), 0), 'the split electricity entry stays whole');

    // last year can be read beside this year, and it is a different figure for the shop
    const lastYear = await execute('profit-and-loss', paramsOf(partRequests(alderPart, books.workspaceId, '2026-12-27').earlier!));
    assert.equal(lastYear.scope.baseCurrency, currency);
    assert.notEqual(rowAmount(lastYear, 'acc:shop-income'), rowAmount(alderOutput, 'acc:shop-income'));
    assert.equal(rowAmount(lastYear, 'acc:shop-income'),
      profitByLabel(books.accounts, books.transactions, 'location', '2025-01-01', '2025-12-31', currency, books.dimensionNodes).columns.find(c => c.value === 'alder')?.accounts['shop-income']);

    // the electricity brick promises one account row, and its entries add up to that figure (now and a year before)
    assert.equal(electricityBrick.account, 'shop-electricity');
    const entryRequests = entriesRequests(alderPart, ['shop-electricity'], books.workspaceId, '2026-12-27');
    assert.equal(entryRequests.length, 2, 'the comparison period is listed too');
    const sumEntries = async (path: string) => {
      const ledger = await execute('general-ledger', paramsOf(path));
      return ledger.rows.filter(row => row.id.startsWith('gl:entry:'))
        .reduce((sum, row) => sum + Number(row.cells.debitCents || 0) - Number(row.cells.creditCents || 0), 0);
    };
    const nowRequest = entryRequests.find(request => request.which === 'now')!;
    const earlierRequest = entryRequests.find(request => request.which === 'earlier')!;
    assert.equal(await sumEntries(nowRequest.path), rowAmount(alderOutput, 'acc:shop-electricity'), `entries add up to the electricity figure in ${currency}`);
    assert.equal(await sumEntries(earlierRequest.path), rowAmount(lastYear, 'acc:shop-electricity'), `earlier entries add up in ${currency}`);

    // cash basis: the figure and the entries behind it are both read on cash basis
    const cashPart = { ...alderPart, basis: 'cash' as const };
    const cashOutput = await execute('profit-and-loss', paramsOf(partRequests(cashPart, books.workspaceId, '2026-12-27').now));
    const cashEntry = entriesRequests(cashPart, ['shop-electricity'], books.workspaceId, '2026-12-27').find(request => request.which === 'now')!;
    assert.match(cashEntry.path, /basis=cash/);
    assert.equal(await sumEntries(cashEntry.path), rowAmount(cashOutput, 'acc:shop-electricity'), `cash-basis entries add up in ${currency}`);

    // changing the Shop choice changes the label filter and the figures
    const birchPart = brickPartWithChoices(electricityBrick, recipe.choices, { shop: 'birch' })!;
    assert.equal(birchPart.labels, 'location=birch');
    const birchUrl = partRequests(birchPart, books.workspaceId, '2026-12-27').now;
    const birchOutput = await execute('profit-and-loss', paramsOf(birchUrl));
    assert.notEqual(rowAmount(birchOutput, 'acc:shop-electricity'), rowAmount(alderOutput, 'acc:shop-electricity'));

    // unpaid contractor bills: only the contractor's row from the payables aging report, not every open bill
    const billsPart = brickPartWithChoices(recipe.bricks.find(brick => brick.id === 'bills')!, recipe.choices)!;
    assert.equal(billsPart.vendor, 'vendor-contractor');
    const billsUrl = partRequests(billsPart, books.workspaceId, '2026-12-27').now;
    const bills = await execute('ap-aging-summary', paramsOf(billsUrl));
    assert.equal(bills.scope.baseCurrency, currency);
    const contractor = bills.rows.find(row => row.id === 'party:vendor-contractor');
    assert.equal(contractor?.cells.totalCents, 148_000 + 70_000, 'the contractor row holds both unpaid bills, one part paid');
    assert.equal(bills.rows.filter(row => row.id.startsWith('party:')).length, 1, 'no other vendor is on the page');
  });
}

for (const currency of ['USD', 'JPY', 'KWD'] as const) {
  test(`five shops with units in ${currency}: Shop A is its own entries and both units, now, last year and in the entries panel`, async () => {
    const books = fiveShopsBooks(currency, 'five-shops', true, FIXED_TODAY);
    const { execute } = seedBooks(books);
    const recipe = pageOf(FIVE_SHOPS_PAGE);
    const electricityBrick = recipe.bricks.find(brick => brick.id === 'electricity')!;
    const shopA = brickPartWithChoices(electricityBrick, recipe.choices, {}, books.dimensionNodes)!;
    assert.equal(shopA.labels, 'location=alder*', 'Shop A asks for its own value and the values under it');

    // the link and the entries panel carry the same filter as the brick
    const linked = linkedOwnPage(recipe, { shop: 'alder' }, books.dimensionNodes);
    const linkedPart = linked.parts.find(part => part.report === 'profit-and-loss' && part.account === 'shop-electricity')!;
    assert.equal(linkedPart.labels, shopA.labels, 'the link carries the Shop A filter');
    const fromLink = ownPageFromLink(new URL(ownPageLink(linked, books.workspaceId, 'https://books.test/reports')).search);
    assert.ok(fromLink && fromLink !== 'invalid');
    assert.equal(fromLink.page.parts.find(part => part.report === 'profit-and-loss')?.labels,
      shopA.labels, 'the opened link keeps the Shop A filter');

    const columnsFor = (startDate: string, endDate: string) => profitByLabel(
      books.accounts, books.transactions, 'location', startDate, endDate, currency, books.dimensionNodes).columns;
    const shopAIds = ['alder', ...ALDER_UNITS.map(unit => unit.id)];
    const sumShopA = (columns: ReturnType<typeof columnsFor>, account: string) => {
      const own = columns.find(column => column.value === 'alder')?.accounts[account] ?? 0;
      const units = ALDER_UNITS.map(unit => columns.find(column => column.value === unit.id)?.accounts[account] ?? 0);
      return own + units.reduce((sum, amount) => sum + amount, 0);
    };
    const nowColumns = columnsFor('2026-01-01', '2026-12-31');
    const lastColumns = columnsFor('2025-01-01', '2025-12-31');
    const nowOutput = await execute('profit-and-loss', paramsOf(partRequests(shopA, books.workspaceId, '2026-12-27').now));
    const lastOutput = await execute('profit-and-loss', paramsOf(partRequests(shopA, books.workspaceId, '2026-12-27').earlier!));
    assert.equal(rowAmount(nowOutput, 'acc:shop-electricity'), sumShopA(nowColumns, 'shop-electricity'), 'now: Shop A electricity is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(nowOutput, 'acc:shop-income'), sumShopA(nowColumns, 'shop-income'), 'now: Shop A income is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(lastOutput, 'acc:shop-electricity'), sumShopA(lastColumns, 'shop-electricity'), 'last year: Shop A electricity is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(lastOutput, 'acc:shop-income'), sumShopA(lastColumns, 'shop-income'), 'last year: Shop A income is its own entry plus Unit 1 and Unit 2');
    const ownNowElectricity = nowColumns.find(column => column.value === 'alder')?.accounts['shop-electricity'] ?? 0;
    assert.ok(sumShopA(nowColumns, 'shop-electricity') > ownNowElectricity, 'the units add electricity the old exact filter lost');
    assert.equal(nowOutput.totals?.amountCents,
      nowColumns.filter(column => shopAIds.includes(column.value)).reduce((sum, column) => sum + column.netIncome, 0), 'Shop A profit adds its own and both units');

    const requests = entriesRequests(shopA, ['shop-electricity'], books.workspaceId, '2026-12-27');
    const sumEntries = async (path: string) => {
      const ledger = await execute('general-ledger', paramsOf(path));
      return ledger.rows.filter(row => row.id.startsWith('gl:entry:'))
        .reduce((sum, row) => sum + Number(row.cells.debitCents || 0) - Number(row.cells.creditCents || 0), 0);
    };
    for (const request of requests) {
      assert.equal(new URL(request.path, 'https://books.test').searchParams.get('labels'), 'location=alder*', `entries panel ${request.which} uses the same filter`);
    }
    const nowEntry = requests.find(request => request.which === 'now')!;
    const earlierEntry = requests.find(request => request.which === 'earlier')!;
    assert.equal(await sumEntries(nowEntry.path), rowAmount(nowOutput, 'acc:shop-electricity'), 'now: entries panel adds Shop A own entries and both units');
    assert.equal(await sumEntries(earlierEntry.path), rowAmount(lastOutput, 'acc:shop-electricity'), 'last year: entries panel adds Shop A own entries and both units');

    // all five shops (with both units under Shop A) add back to the whole profit and loss
    const allShops = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
    const allColumns = nowColumns.filter(column => column.value !== 'Unassigned');
    assert.equal(rowAmount(allShops, 'acc:shop-income'), allColumns.reduce((sum, column) => sum + (column.accounts['shop-income'] ?? 0), 0));
    assert.equal(rowAmount(allShops, 'acc:shop-electricity'), allColumns.reduce((sum, column) => sum + (column.accounts['shop-electricity'] ?? 0), 0));
    assert.equal(allShops.totals?.amountCents, allColumns.reduce((sum, column) => sum + column.netIncome, 0));
  });
}

test('the second business uses the same bricks with Project in place of Location', async () => {
  const books = fiveShopsBooks('USD', 'five-shops', false, FIXED_TODAY);
  const second = { ...books.secondBusiness, transactions: books.secondBusiness.transactions };
  const { execute } = seedBooks(second);
  const recipe = pageOf(PROJECT_PAGE);
  const part = brickPartWithChoices(recipe.bricks[0], recipe.choices, { picked: 'p-beta' })!;
  assert.equal(part.labels, 'project=p-beta');
  const output = await execute('profit-and-loss', paramsOf(partRequests(part, second.workspaceId, '2026-12-27').now), second.workspaceId);
  const byLabel = profitByLabel(second.accounts, second.transactions, 'project', '2026-01-01', '2026-12-31', 'USD', second.dimensionNodes);
  assert.equal(output.totals?.amountCents, byLabel.columns.find(c => c.value === 'p-beta')?.netIncome);
  assert.ok(output.rows.some(row => row.id === 'acc:proj-income'));
});

test('a page with two currencies shows the books currency with each entry converted at its rate, never added raw', async () => {
  const books = fiveShopsBooks('USD', 'five-shops', false, FIXED_TODAY);
  const fx = {
    id: 'fx-eur', workspaceId: books.workspaceId, date: '2026-02-10', description: 'EUR electricity Alder', status: 'posted',
    currency: 'EUR', exchangeRate: 1.2, totalAmountCents: 10_000,
    lines: [
      { id: 'fx-eur-L1', accountId: 'shop-electricity', amountCents: 10_000, baseAmountCents: 12_000, debitCents: 10_000, creditCents: 0, currency: 'EUR', exchangeRate: 1.2, dimensions: { location: 'alder' } },
      { id: 'fx-eur-L2', accountId: 'shop-bank', amountCents: -10_000, baseAmountCents: -12_000, debitCents: 0, creditCents: 10_000, currency: 'EUR', exchangeRate: 1.2 },
    ],
  };
  const all = [...books.transactions, fx as never];
  const { execute } = seedBooks(books, [fx as never]);
  const output = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31', labels: 'location=alder' });
  assert.equal(output.scope.baseCurrency, 'USD');
  const byLabel = profitByLabel(books.accounts, all, 'location', '2026-01-01', '2026-12-31', 'USD', books.dimensionNodes);
  const alder = byLabel.columns.find(column => column.value === 'alder')!.accounts['shop-electricity'];
  assert.equal(rowAmount(output, 'acc:shop-electricity'), alder);
  // raw cents without the 1.2 rate would be 10,000 less: the report converted the euro entry, it did not add raw amounts
  const usdOnly = profitByLabel(books.accounts, books.transactions, 'location', '2026-01-01', '2026-12-31', 'USD', books.dimensionNodes).columns.find(column => column.value === 'alder')!.accounts['shop-electricity'];
  assert.equal(alder, usdOnly + 12_000);
});

test('books without labels of their own use the built-in Location label, and an unknown label or value adds no figures', async () => {
  const books = fiveShopsBooks('USD', 'five-shops', false, FIXED_TODAY);
  const part = { report: 'profit-and-loss', period: 'this-year' as const, compare: 'lastYear' as const, labels: 'location=alder' };
  // no label of its own: the built-in Location label is known, so the missing value is what the report refuses
  const noOwnLabels = seedBooks({ ...books, dimensionNodes: [] });
  const answered = await noOwnLabels.execute('profit-and-loss', paramsOf(partRequests(part, books.workspaceId, '2026-12-27').now));
  assert.equal(answered.reportId, 'profit-and-loss', 'the built-in Location label is known even when the workspace has no labels of its own');
  await assert.rejects(noOwnLabels.execute('profit-and-loss', paramsOf(partRequests({ ...part, labels: 'gone=alder' }, books.workspaceId, '2026-12-27').now)), /Unknown label "gone"/);
  // the label still exists, but the value is gone: the report refuses it, so nothing is shown for it
  const kept = seedBooks(books);
  await assert.rejects(kept.execute('profit-and-loss', paramsOf(partRequests({ ...part, labels: 'location=gone' }, books.workspaceId, '2026-12-27').now)), /not a value of Location/);
});

test('5,000 entries: the five-shop page report time is measured', async () => {
  const currency = 'USD';
  const books = fiveShopsBooks(currency, 'five-shops', false, FIXED_TODAY);
  const extra: FiveShopsBooks['transactions'] = [];
  for (let i = 0; i < 5_000; i++) {
    const shop = FIVE_SHOPS[i % FIVE_SHOPS.length];
    const amount = 10_000 + (i % 50) * 100;
    const date = `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`;
    extra.push({
      id: `bulk-${i}`, workspaceId: books.workspaceId, date, description: `Bulk electricity ${i}`, status: 'posted',
      currency, exchangeRate: 1, totalAmountCents: amount, metadata: { bulk: true },
      lines: [
        { id: `bulk-${i}-L1`, accountId: 'shop-electricity', amountCents: amount, baseAmountCents: amount, debitCents: amount, creditCents: 0, dimensions: { location: shop.id } },
        { id: `bulk-${i}-L2`, accountId: 'shop-bank', amountCents: -amount, baseAmountCents: -amount, debitCents: 0, creditCents: amount },
      ],
    } as unknown as FiveShopsBooks['transactions'][number]);
  }
  // the fixture's 5,000 extra postings plus its own entries; only the report time is reported
  books.transactions.push(...extra);
  const { execute } = seedBooks(books);
  const part = brickPartWithChoices({
    id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['shop'],
  } as RecipeBrick, [{ id: 'shop', name: 'Shop', values: FIVE_SHOPS.map(h => h.id), value: 'alder', sets: 'label', label: 'location' }])!;
  const params = paramsOf(partRequests(part, books.workspaceId, '2026-12-27').now);
  const started = performance.now();
  const output = await execute('profit-and-loss', params);
  const elapsed = performance.now() - started;
  assert.ok(rowAmount(output, 'acc:shop-electricity') === undefined ? false : true);
  assert.ok(elapsed < 10_000, `report with ${books.transactions.length} entries took ${elapsed.toFixed(1)}ms`);
  console.log(`[personal-pages] profit-and-loss over ${books.transactions.length} entries (5,000 bulk): ${elapsed.toFixed(1)}ms`);
  // the report still knows its own report id and contract table entry
  assert.ok(OWN_PAGE_REPORTS['profit-and-loss']);
});
