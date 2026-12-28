/**
 * Personal pages PR2: five houses and the second business through the real reports, in dollars, yen and dinar.
 * Fictional books only (fiveHouses.ts); nothing here writes to a workspace.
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
  ALDER_UNITS, FIVE_HOUSES, FIVE_HOUSES_PAGE, PROJECT_PAGE, fiveHousesBooks, type FiveHousesBooks,
} from './helpers/fiveHouses';
import { MemoryDb } from './helpers/commandTestUtils';

function seedBooks(books: Pick<FiveHousesBooks, 'workspaceId' | 'currency' | 'accounts' | 'dimensionNodes' | 'transactions'> & Partial<Pick<FiveHousesBooks, 'vendors' | 'bills'>>, extraTransactions: FiveHousesBooks['transactions'] = []): { db: MemoryDb; execute: (reportId: string, params?: Record<string, unknown>, workspaceId?: string) => Promise<Awaited<ReturnType<typeof executeRegisteredReport>>> } {
  const db = new MemoryDb();
  const dimensionIds = new Set(books.dimensionNodes.map(node => node.dimensionId));
  db.seed(`workspaces/${books.workspaceId}`, {
    id: books.workspaceId, uid: 'owner', currency: books.currency, timezone: 'UTC', fiscalYearStartMonth: 1, roles: { owner: 'owner' },
    dimensions: [
      ...(dimensionIds.has('property') ? [{ id: 'property', name: 'Property', role: 'informational' }] : []),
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
  const checked = offerPageFromInput(offerPageInput.parse(input), 'five-houses-page');
  assert.ok(checked, 'the five-house page passes the same checks as save');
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

for (const currency of ['USD', 'JPY', 'KWD'] as const) {
  test(`five houses in ${currency}: electricity, rent, profit and unpaid bills match the official reports`, async () => {
    const books = fiveHousesBooks(currency);
    const { execute } = seedBooks(books);
    const recipe = pageOf(FIVE_HOUSES_PAGE);
    assert.deepEqual(parseOwnPageOffer(recipe), checkRecipe(recipe));

    const electricityBrick = recipe.bricks.find(brick => brick.id === 'electricity')!;
    const alderPart = brickPartWithChoices(electricityBrick, recipe.choices)!;
    const alderUrl = partRequests(alderPart, books.workspaceId, '2026-12-27').now;
    const alderOutput = await execute('profit-and-loss', paramsOf(alderUrl));
    assert.equal(alderOutput.scope.baseCurrency, currency);
    const alderLabel = profitByLabel(books.accounts, books.transactions, 'property', '2026-01-01', '2026-12-31', currency, books.dimensionNodes);
    const alderColumn = alderLabel.columns.find(column => column.value === 'alder')!;
    assert.equal(rowAmount(alderOutput, 'acc:house-electricity'), alderColumn.accounts['house-electricity'], 'Electricity for Alder House equals the by-label report');
    assert.equal(rowAmount(alderOutput, 'acc:house-income'), alderColumn.accounts['house-income']);
    assert.equal(alderOutput.totals?.amountCents, alderColumn.netIncome, 'profit for the house equals the by-label report');

    // the five houses add back to the whole profit and loss (one account, five Property values)
    const allHouses = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
    const sumIncome = FIVE_HOUSES.reduce((sum, house) => sum + (profitByLabel(books.accounts, books.transactions, 'property', '2026-01-01', '2026-12-31', currency, books.dimensionNodes).columns.find(c => c.value === house.id)?.accounts['house-income'] ?? 0), 0);
    assert.equal(rowAmount(allHouses, 'acc:house-income'), sumIncome);
    assert.equal(rowAmount(allHouses, 'acc:house-electricity'), FIVE_HOUSES.reduce((sum, house) => sum + (profitByLabel(books.accounts, books.transactions, 'property', '2026-01-01', '2026-12-31', currency, books.dimensionNodes).columns.find(c => c.value === house.id)?.accounts['house-electricity'] ?? 0), 0), 'the split electricity entry stays whole');

    // last year can be read beside this year, and it is a different figure for the house
    const lastYear = await execute('profit-and-loss', paramsOf(partRequests(alderPart, books.workspaceId, '2026-12-27').earlier!));
    assert.equal(lastYear.scope.baseCurrency, currency);
    assert.notEqual(rowAmount(lastYear, 'acc:house-income'), rowAmount(alderOutput, 'acc:house-income'));
    assert.equal(rowAmount(lastYear, 'acc:house-income'),
      profitByLabel(books.accounts, books.transactions, 'property', '2025-01-01', '2025-12-31', currency, books.dimensionNodes).columns.find(c => c.value === 'alder')?.accounts['house-income']);

    // the electricity brick promises one account row, and its entries add up to that figure (now and a year before)
    assert.equal(electricityBrick.account, 'house-electricity');
    const entryRequests = entriesRequests(alderPart, ['house-electricity'], books.workspaceId, '2026-12-27');
    assert.equal(entryRequests.length, 2, 'the comparison period is listed too');
    const sumEntries = async (path: string) => {
      const ledger = await execute('general-ledger', paramsOf(path));
      return ledger.rows.filter(row => row.id.startsWith('gl:entry:'))
        .reduce((sum, row) => sum + Number(row.cells.debitCents || 0) - Number(row.cells.creditCents || 0), 0);
    };
    const nowRequest = entryRequests.find(request => request.which === 'now')!;
    const earlierRequest = entryRequests.find(request => request.which === 'earlier')!;
    assert.equal(await sumEntries(nowRequest.path), rowAmount(alderOutput, 'acc:house-electricity'), `entries add up to the electricity figure in ${currency}`);
    assert.equal(await sumEntries(earlierRequest.path), rowAmount(lastYear, 'acc:house-electricity'), `earlier entries add up in ${currency}`);

    // cash basis: the figure and the entries behind it are both read on cash basis
    const cashPart = { ...alderPart, basis: 'cash' as const };
    const cashOutput = await execute('profit-and-loss', paramsOf(partRequests(cashPart, books.workspaceId, '2026-12-27').now));
    const cashEntry = entriesRequests(cashPart, ['house-electricity'], books.workspaceId, '2026-12-27').find(request => request.which === 'now')!;
    assert.match(cashEntry.path, /basis=cash/);
    assert.equal(await sumEntries(cashEntry.path), rowAmount(cashOutput, 'acc:house-electricity'), `cash-basis entries add up in ${currency}`);

    // changing the House choice changes the label filter and the figures
    const birchPart = brickPartWithChoices(electricityBrick, recipe.choices, { house: 'birch' })!;
    assert.equal(birchPart.labels, 'property=birch');
    const birchUrl = partRequests(birchPart, books.workspaceId, '2026-12-27').now;
    const birchOutput = await execute('profit-and-loss', paramsOf(birchUrl));
    assert.notEqual(rowAmount(birchOutput, 'acc:house-electricity'), rowAmount(alderOutput, 'acc:house-electricity'));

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
  test(`five houses with units in ${currency}: House A is its own entries and both units, now, last year and in the entries panel`, async () => {
    const books = fiveHousesBooks(currency, 'five-houses', true);
    const { execute } = seedBooks(books);
    const recipe = pageOf(FIVE_HOUSES_PAGE);
    const electricityBrick = recipe.bricks.find(brick => brick.id === 'electricity')!;
    const houseA = brickPartWithChoices(electricityBrick, recipe.choices, {}, books.dimensionNodes)!;
    assert.equal(houseA.labels, 'property=alder*', 'House A asks for its own value and the values under it');

    // the link and the entries panel carry the same filter as the brick
    const linked = linkedOwnPage(recipe, { house: 'alder' }, books.dimensionNodes);
    const linkedPart = linked.parts.find(part => part.report === 'profit-and-loss' && part.account === 'house-electricity')!;
    assert.equal(linkedPart.labels, houseA.labels, 'the link carries the House A filter');
    const fromLink = ownPageFromLink(new URL(ownPageLink(linked, books.workspaceId, 'https://books.test/reports')).search);
    assert.ok(fromLink && fromLink !== 'invalid');
    assert.equal(fromLink.page.parts.find(part => part.report === 'profit-and-loss')?.labels,
      houseA.labels, 'the opened link keeps the House A filter');

    const columnsFor = (startDate: string, endDate: string) => profitByLabel(
      books.accounts, books.transactions, 'property', startDate, endDate, currency, books.dimensionNodes).columns;
    const houseAIds = ['alder', ...ALDER_UNITS.map(unit => unit.id)];
    const sumHouseA = (columns: ReturnType<typeof columnsFor>, account: string) => {
      const own = columns.find(column => column.value === 'alder')?.accounts[account] ?? 0;
      const units = ALDER_UNITS.map(unit => columns.find(column => column.value === unit.id)?.accounts[account] ?? 0);
      return own + units.reduce((sum, amount) => sum + amount, 0);
    };
    const nowColumns = columnsFor('2026-01-01', '2026-12-31');
    const lastColumns = columnsFor('2025-01-01', '2025-12-31');
    const nowOutput = await execute('profit-and-loss', paramsOf(partRequests(houseA, books.workspaceId, '2026-12-27').now));
    const lastOutput = await execute('profit-and-loss', paramsOf(partRequests(houseA, books.workspaceId, '2026-12-27').earlier!));
    assert.equal(rowAmount(nowOutput, 'acc:house-electricity'), sumHouseA(nowColumns, 'house-electricity'), 'now: House A electricity is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(nowOutput, 'acc:house-income'), sumHouseA(nowColumns, 'house-income'), 'now: House A income is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(lastOutput, 'acc:house-electricity'), sumHouseA(lastColumns, 'house-electricity'), 'last year: House A electricity is its own entry plus Unit 1 and Unit 2');
    assert.equal(rowAmount(lastOutput, 'acc:house-income'), sumHouseA(lastColumns, 'house-income'), 'last year: House A income is its own entry plus Unit 1 and Unit 2');
    const ownNowElectricity = nowColumns.find(column => column.value === 'alder')?.accounts['house-electricity'] ?? 0;
    assert.ok(sumHouseA(nowColumns, 'house-electricity') > ownNowElectricity, 'the units add electricity the old exact filter lost');
    assert.equal(nowOutput.totals?.amountCents,
      nowColumns.filter(column => houseAIds.includes(column.value)).reduce((sum, column) => sum + column.netIncome, 0), 'House A profit adds its own and both units');

    const requests = entriesRequests(houseA, ['house-electricity'], books.workspaceId, '2026-12-27');
    const sumEntries = async (path: string) => {
      const ledger = await execute('general-ledger', paramsOf(path));
      return ledger.rows.filter(row => row.id.startsWith('gl:entry:'))
        .reduce((sum, row) => sum + Number(row.cells.debitCents || 0) - Number(row.cells.creditCents || 0), 0);
    };
    for (const request of requests) {
      assert.equal(new URL(request.path, 'https://books.test').searchParams.get('labels'), 'property=alder*', `entries panel ${request.which} uses the same filter`);
    }
    const nowEntry = requests.find(request => request.which === 'now')!;
    const earlierEntry = requests.find(request => request.which === 'earlier')!;
    assert.equal(await sumEntries(nowEntry.path), rowAmount(nowOutput, 'acc:house-electricity'), 'now: entries panel adds House A own entries and both units');
    assert.equal(await sumEntries(earlierEntry.path), rowAmount(lastOutput, 'acc:house-electricity'), 'last year: entries panel adds House A own entries and both units');

    // all five houses (with both units under House A) add back to the whole profit and loss
    const allHouses = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31' });
    const allColumns = nowColumns.filter(column => column.value !== 'Unassigned');
    assert.equal(rowAmount(allHouses, 'acc:house-income'), allColumns.reduce((sum, column) => sum + (column.accounts['house-income'] ?? 0), 0));
    assert.equal(rowAmount(allHouses, 'acc:house-electricity'), allColumns.reduce((sum, column) => sum + (column.accounts['house-electricity'] ?? 0), 0));
    assert.equal(allHouses.totals?.amountCents, allColumns.reduce((sum, column) => sum + column.netIncome, 0));
  });
}

test('the second business uses the same bricks with Project in place of Property', async () => {
  const books = fiveHousesBooks('USD');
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
  const books = fiveHousesBooks('USD');
  const fx = {
    id: 'fx-eur', workspaceId: books.workspaceId, date: '2026-02-10', description: 'EUR electricity Alder', status: 'posted',
    currency: 'EUR', exchangeRate: 1.2, totalAmountCents: 10_000,
    lines: [
      { id: 'fx-eur-L1', accountId: 'house-electricity', amountCents: 10_000, baseAmountCents: 12_000, debitCents: 10_000, creditCents: 0, currency: 'EUR', exchangeRate: 1.2, dimensions: { property: 'alder' } },
      { id: 'fx-eur-L2', accountId: 'house-bank', amountCents: -10_000, baseAmountCents: -12_000, debitCents: 0, creditCents: 10_000, currency: 'EUR', exchangeRate: 1.2 },
    ],
  };
  const all = [...books.transactions, fx as never];
  const { execute } = seedBooks(books, [fx as never]);
  const output = await execute('profit-and-loss', { startDate: '2026-01-01', endDate: '2026-12-31', labels: 'property=alder' });
  assert.equal(output.scope.baseCurrency, 'USD');
  const byLabel = profitByLabel(books.accounts, all, 'property', '2026-01-01', '2026-12-31', 'USD', books.dimensionNodes);
  const alder = byLabel.columns.find(column => column.value === 'alder')!.accounts['house-electricity'];
  assert.equal(rowAmount(output, 'acc:house-electricity'), alder);
  // raw cents without the 1.2 rate would be 10,000 less: the report converted the euro entry, it did not add raw amounts
  const usdOnly = profitByLabel(books.accounts, books.transactions, 'property', '2026-01-01', '2026-12-31', 'USD', books.dimensionNodes).columns.find(column => column.value === 'alder')!.accounts['house-electricity'];
  assert.equal(alder, usdOnly + 12_000);
});

test('a deleted label and a label value that is gone add no figures', async () => {
  const books = fiveHousesBooks('USD');
  const part = { report: 'profit-and-loss', period: 'this-year' as const, compare: 'lastYear' as const, labels: 'property=alder' };
  // the Property label was deleted from the workspace: the report refuses it, so nothing is shown for it
  const deleted = seedBooks({ ...books, dimensionNodes: [] });
  await assert.rejects(deleted.execute('profit-and-loss', paramsOf(partRequests(part, books.workspaceId, '2026-12-27').now)), /Unknown label "property"/);
  // the label still exists, but the value is gone: the report refuses it, so nothing is shown for it
  const kept = seedBooks(books);
  await assert.rejects(kept.execute('profit-and-loss', paramsOf(partRequests({ ...part, labels: 'property=gone' }, books.workspaceId, '2026-12-27').now)), /not a value of Property/);
});

test('5,000 entries: the five-house page report time is measured', async () => {
  const currency = 'USD';
  const books = fiveHousesBooks(currency);
  const extra: FiveHousesBooks['transactions'] = [];
  for (let i = 0; i < 5_000; i++) {
    const house = FIVE_HOUSES[i % FIVE_HOUSES.length];
    const amount = 10_000 + (i % 50) * 100;
    const date = `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`;
    extra.push({
      id: `bulk-${i}`, workspaceId: books.workspaceId, date, description: `Bulk electricity ${i}`, status: 'posted',
      currency, exchangeRate: 1, totalAmountCents: amount, metadata: { bulk: true },
      lines: [
        { id: `bulk-${i}-L1`, accountId: 'house-electricity', amountCents: amount, baseAmountCents: amount, debitCents: amount, creditCents: 0, dimensions: { property: house.id } },
        { id: `bulk-${i}-L2`, accountId: 'house-bank', amountCents: -amount, baseAmountCents: -amount, debitCents: 0, creditCents: amount },
      ],
    } as unknown as FiveHousesBooks['transactions'][number]);
  }
  // the fixture's 5,000 extra postings plus its own entries; only the report time is reported
  books.transactions.push(...extra);
  const { execute } = seedBooks(books);
  const part = brickPartWithChoices({
    id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['house'],
  } as RecipeBrick, [{ id: 'house', name: 'House', values: FIVE_HOUSES.map(h => h.id), value: 'alder', sets: 'label', label: 'property' }])!;
  const params = paramsOf(partRequests(part, books.workspaceId, '2026-12-27').now);
  const started = performance.now();
  const output = await execute('profit-and-loss', params);
  const elapsed = performance.now() - started;
  assert.ok(rowAmount(output, 'acc:house-electricity') === undefined ? false : true);
  assert.ok(elapsed < 10_000, `report with ${books.transactions.length} entries took ${elapsed.toFixed(1)}ms`);
  console.log(`[personal-pages] profit-and-loss over ${books.transactions.length} entries (5,000 bulk): ${elapsed.toFixed(1)}ms`);
  // the report still knows its own report id and contract table entry
  assert.ok(OWN_PAGE_REPORTS['profit-and-loss']);
});
