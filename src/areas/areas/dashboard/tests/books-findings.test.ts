/**
 * What stands out in the books (the console's "/"): facts from the entries, in the book's own currency (#1081).
 * It used to state guesses as findings: "arbitrage found" from the first words of two descriptions, a 25% tax, a
 * "causal revenue driver", and a rise in costs measured against an invented previous year.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { booksFindings } from '../lib/booksFindings';
import type { ChartAccount, Project, Transaction } from '../types';

const accounts = [
  { id: 'bank', type: 'asset', category: 'Cash', role: 'cash', name: 'Bank', balanceCents: 123_456 },
  { id: 'inc', type: 'income', name: 'Sales' }, { id: 'rent', type: 'expense', name: 'Rent' },
  { id: 'web', type: 'expense', name: 'Hosting' }, { id: 'misc', type: 'expense', name: 'Other' },
] as unknown as ChartAccount[];
const cost = (date: string, cents: number, more: Partial<Transaction> = {}, account = 'rent') => ({
  id: `${account}-${date}-${cents}`, date, description: `${account} ${date}`, status: 'posted', totalAmountCents: cents,
  lines: [{ accountId: account, amountCents: cents }, { accountId: 'bank', amountCents: -cents }], ...more,
}) as unknown as Transaction;
const find = (transactions: Transaction[], currency = 'USD', projects: Project[] = []) => booksFindings({ transactions, accounts, projects, currency, today: '2026-06-30' });

test('how long the cash lasts: from the entries, in the book\'s currency', () => {
  const books = [cost('2026-04-30', 60_000), cost('2026-05-31', 60_000)]; // two months: 600.00 a month
  assert.match(find(books)[0], /about 2\.1 months: \$1,234\.56 in the bank.*\$598\.77 a month/);
  assert.match(find(books, 'JPY')[0], /¥123,456/);
  assert.match(find(books, 'KWD')[0], /KWD\s123\.456/);
});

test('costs against the year before: only when the books hold that whole year', () => {
  const thisYear = [cost('2026-01-10', 50_000), cost('2026-06-01', 70_000)];
  assert.ok(!find([cost('2025-03-01', 80_000), ...thisYear]).some(f => /on the year before/.test(f)), 'the books start in the middle of it');
  assert.ok(find([cost('2024-06-01', 100), cost('2025-03-01', 80_000), ...thisYear]).some(f => f === 'Costs are up 50% on the year before: $1,200.00 against $800.00.'));
});

test('an unusually large payment, entries entered twice, and a project near its budget', () => {
  const hosting = ['2026-03-01', '2026-04-01', '2026-05-01'].map(d => cost(d, 2_000, { payee: 'Hosting Co' }, 'web'));
  const twin = { payee: 'Print shop', description: 'Flyers' };
  const found = find([...hosting, cost('2026-06-01', 9_000, { payee: 'Hosting Co' }, 'web'),
    cost('2026-06-02', 3_000, { ...twin, id: 'a' }, 'misc'), cost('2026-06-02', 3_000, { ...twin, id: 'b' }, 'misc'),
    { ...cost('2026-06-03', 1, {}, 'misc'), lines: [{ accountId: 'misc', amountCents: 5_000, dimensions: { project: 'p1' } }, { accountId: 'web', amountCents: 4_500, dimensions: { project: 'p1' } }, { accountId: 'bank', amountCents: -9_500 }] } as unknown as Transaction,
  ], 'USD', [{ id: 'p1', name: 'Roof', status: 'active', budgetCents: 10_000 } as unknown as Project]);
  assert.ok(found.includes('Hosting Co: $90.00 on 2026-06-01, against $20.00 on average before.'), found.join('\n'));
  assert.ok(found.some(f => /^Maybe entered twice: 1, for example Print shop on 2026-06-02/.test(f)));
  assert.ok(found.includes('Project Roof: $95.00 spent of a budget of $100.00.'), 'every line of an entry counts');
});

test('nothing in the books, nothing said; a cheaper supplier is not "arbitrage"', () => {
  assert.deepEqual(find([]), []);
  const sale = cost('2026-06-01', -90_000, {}, 'inc');
  const two = [cost('2026-06-01', 10_000, { payee: 'A', description: 'paper white' }, 'misc'), cost('2026-06-02', 30_000, { payee: 'B', description: 'paper for the shop' }, 'web')];
  assert.deepEqual(find([sale, ...two]), []);
});
