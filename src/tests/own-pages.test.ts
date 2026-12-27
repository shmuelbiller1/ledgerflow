import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareOutputs, MAX_OWN_PAGES, OWN_PAGE_REPORTS, ownPageFromLink, ownPageLink, ownPagePeriod, parseOwnPages, partRequests,
  serializeOwnPages, validPart, withOwnPage, withoutOwnPage, type OwnPage, type OwnPagePart,
} from '../lib/ownPages';
import { listRegisteredReportsMetadata } from '../server/services/registeredReportsService';
import type { ReportOutput } from '../server/reports/registry';
import { isSyncedKey, isLayoutKey, belongsTo } from '../lib/layoutPreferences';
import { NAMED_HERE } from '../components/reporting/ownPages/useOwnPageWords';
import { registeredReportScreensRows } from '../locales/both/registered-report-screens';
import { ownPagesKey } from '../lib/ownPages';

const part = (over: Partial<OwnPagePart> = {}): OwnPagePart => ({ report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: '', ...over });

test('the table of reports says what the server says: every report, its dates and whether it takes labels', () => {
  const server = Object.fromEntries(listRegisteredReportsMetadata().map(r => [r.id, { dates: r.contract.dates, labels: Boolean(r.contract.labels) }]));
  const here = Object.fromEntries(Object.entries(OWN_PAGE_REPORTS).map(([id, r]) => [id, { dates: r.dates, labels: r.labels }]));
  assert.deepEqual(here, server);
});

test('every report a page can hold has a name in each language', () => {
  const rows = registeredReportScreensRows as Record<string, { en: string; he: string; es: string } | undefined>;
  for (const id of Object.keys(OWN_PAGE_REPORTS)) {
    const row = rows[`registeredReportExplorer.${id}.title`];
    assert.ok(Object.hasOwn(NAMED_HERE, id) || (row?.en && row.he && row.es), id);
  }
});

test('moving periods follow the day and the fiscal year of the books', () => {
  const day = '2026-02-10';
  assert.deepEqual(ownPagePeriod('this-month', day), { startDate: '2026-02-01', endDate: '2026-02-28' });
  assert.deepEqual(ownPagePeriod('last-month', day), { startDate: '2026-01-01', endDate: '2026-01-31' });
  assert.deepEqual(ownPagePeriod('this-quarter', day), { startDate: '2026-01-01', endDate: '2026-03-31' });
  assert.deepEqual(ownPagePeriod('last-quarter', day), { startDate: '2025-10-01', endDate: '2025-12-31' });
  assert.deepEqual(ownPagePeriod('last-year', day), { startDate: '2025-01-01', endDate: '2025-12-31' });
  assert.deepEqual(ownPagePeriod('last-12-months', day), { startDate: '2025-03-01', endDate: '2026-02-28' });
  // a fiscal year from April
  assert.deepEqual(ownPagePeriod('this-year', day, 4), { startDate: '2025-04-01', endDate: '2026-03-31' });
  assert.deepEqual(ownPagePeriod('last-quarter', day, 4), { startDate: '2025-10-01', endDate: '2025-12-31' });
});

test('a part asks the report now and then; a report of one day is asked for that day', () => {
  const month = partRequests(part({ compare: 'lastYear', labels: 'project=P1*' }), 'w1', '2024-02-10');
  assert.equal(month.now, '/api/v1/reports/registry/profit-and-loss?workspaceId=w1&startDate=2024-02-01&endDate=2024-02-29&labels=project%3DP1*');
  assert.match(month.earlier!, /startDate=2023-02-01&endDate=2023-02-28&labels=project%3DP1\*$/);
  assert.equal(partRequests(part({ report: 'balance-sheet' }), 'w1', '2026-02-10').now, '/api/v1/reports/registry/balance-sheet?workspaceId=w1&endDate=2026-02-28');
  const aging = partRequests(part({ report: 'ar-aging-summary', compare: 'previous' }), 'w1', '2026-02-10');
  assert.equal(aging.now, '/api/v1/reports/registry/ar-aging-summary?workspaceId=w1&asOfDate=2026-02-28');
  assert.equal(aging.earlier, null);
});

test('a part that cannot be honoured is refused, never shown without its labels', () => {
  assert.equal(validPart(part({ report: 'no-such-report' })), null);
  assert.equal(validPart(part({ report: 'toString' })), null);
  assert.equal(validPart(part({ report: 'inventory-valuation', labels: 'project=P1' })), null);
  assert.equal(validPart(part({ labels: 'project' })), null);
  assert.equal(validPart(part({ period: { startDate: '2026-03-02', endDate: '2026-03-01' } })), null);
  assert.equal(validPart(part({ period: 'some-day' as 'this-month' })), null);
});

test('a link carries the whole page, and a bad link says so', () => {
  const page: OwnPage = { name: 'Project & café: costs', parts: [
    part({ compare: 'previous', labels: 'project=A~B;location=North*' }),
    part({ report: 'ar-aging-summary', period: { startDate: '2026-01-01', endDate: '2026-03-31' } }),
  ] };
  const link = ownPageLink(page, 'w1', 'https://books.example/?token=secret&report=pnl#home');
  assert.ok(!link.includes('secret'));
  const url = new URL(link);
  assert.equal(url.hash, '#reports');
  assert.deepEqual(ownPageFromLink(url.search), { books: 'w1', page });
  assert.equal(new URL(withoutOwnPage(link)).search, '?report=my-pages');
  assert.equal(ownPageFromLink('?books=w1&page=x&part=nothing~this-month~none'), 'invalid');
  assert.equal(ownPageFromLink('?page=x&part=profit-and-loss~this-month~none'), 'invalid', 'a link that does not name its books');
  assert.equal(ownPageFromLink('?report=pnl'), null);
});

test('kept pages: read back as saved, one name each, a limited number, damaged rows left out', () => {
  let pages: OwnPage[] = [];
  const add = (page: OwnPage, replaces?: string) => withOwnPage(pages, page, replaces);
  for (let i = 0; i < MAX_OWN_PAGES; i++) { const r = add({ name: `Page ${i}`, parts: [part()] }); assert.ok('pages' in r); pages = r.pages; }
  assert.deepEqual(parseOwnPages(serializeOwnPages(pages)), pages);
  assert.deepEqual(add({ name: 'One more', parts: [part()] }), { problem: 'full' });
  assert.deepEqual(add({ name: 'PAGE 3', parts: [part()] }), { problem: 'duplicate' });
  assert.deepEqual(add({ name: ' ', parts: [part()] }), { problem: 'name' });
  assert.deepEqual(add({ name: 'x', parts: [] }), { problem: 'empty' });
  const renamed = add({ name: 'First', parts: [part()] }, 'Page 0');
  assert.ok('pages' in renamed && renamed.pages[0].name === 'First' && renamed.pages.length === MAX_OWN_PAGES);
  assert.deepEqual(parseOwnPages(JSON.stringify({ version: 1, pages: [{ name: 'ok', parts: [part()] }, { name: 'bad', parts: [{ report: 'x' }] }, 7] })).map(p => p.name), ['ok']);
  assert.deepEqual(parseOwnPages('not json'), []);
});

test('pages follow the person to another device, are theirs alone and stay after a layout reset', () => {
  const key = ownPagesKey('u1', 'w1');
  assert.ok(isSyncedKey(key));
  assert.ok(!isLayoutKey(key));
  assert.ok(belongsTo(key, 'u1'));
  assert.ok(!belongsTo(key, 'u2'));
});

test('now beside then: every amount with the amount before and the change, rows of one side only in their place', () => {
  const output = (rows: ReportOutput['rows'], total: number): ReportOutput => ({
    reportId: 'profit-and-loss', title: 'P', category: 'financial_statement', generatedAt: '', emptyMessage: '',
    scope: { workspaceId: 'w', baseCurrency: 'JPY', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' },
    columns: [{ id: 'account', header: 'Account', kind: 'text' }, { id: 'count', header: 'Count', kind: 'integer' }, { id: 'amount', header: 'Amount', kind: 'money_cents' }],
    rows, totals: { account: 'Total', amount: total }, provenance: {} as ReportOutput['provenance'],
  });
  const row = (id: string, amount: number | null) => ({ id, cells: { account: id, count: 1, amount } });
  const both = compareOutputs(
    output([row('sales', 1000), row('rent', 300), row('new', 50), row('note', null)], 750),
    output([row('sales', 900), row('repairs', 120), row('rent', 300), row('note', null)], 480),
    { before: c => `${c}, before`, change: c => `${c}, change` });
  assert.deepEqual(both.columns.map(c => c.header), ['Account', 'Count', 'Amount', 'Amount, before', 'Amount, change']);
  assert.deepEqual(both.rows.map(r => [r.id, r.cells.count, r.cells.amount, r.cells['amount:before'], r.cells['amount:change']]), [
    ['sales', 1, 1000, 900, 100], ['repairs', 0, 0, 120, -120], ['rent', 1, 300, 300, 0], ['new', 1, 50, 0, 50], ['note', 1, null, null, null],
  ]);
  assert.deepEqual([both.totals!.amount, both.totals!['amount:before'], both.totals!['amount:change']], [750, 480, 270]);
});
