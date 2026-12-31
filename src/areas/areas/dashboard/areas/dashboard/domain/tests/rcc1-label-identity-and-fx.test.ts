/**
 * RCC-1, fourth review round on #1349. Hand-worked figures; each would have been answered wrongly before the fix.
 *  - the labelled cash-flow invariant counts in the books' currency (owner P2): a foreign all-cash entry with no
 *    stored home amounts rounds per line at the books' minor unit — yen, fils — not a dollar's cent;
 *  - a label's id wins over another label's display name (Codex P1);
 *  - a draft, void or deleted entry is never read for labels, so its stored values refuse nothing (Codex P2);
 *  - a workspace with no labels of its own filters by the app's built-in labels, on the screen and the server alike (Codex P2);
 *  - a foreign line split across labels, with no stored home amount, is split after conversion, so a filter loses no
 *    yen or fils to rounding each part on its own (Codex P1, fifth round).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChartAccount, DimensionNode, Transaction, TransactionLine } from '../types';
import { LabelExpressionError, parseLabelExpression, resolveLabelExpression, scopeTransactionsToExpression } from '../lib/labelExpression';
import { REPORT_DEFAULT_LABELS, reportFilterLabels } from '../lib/dimensionUtils';
import { computeProfitAndLoss, scopeCashFlowToLabels } from '../server/reports/computeReports';
import { profitByLabel } from '../server/reports/byLabel';

const line = (accountId: string, amountCents: number, dimensions?: Record<string, string>): TransactionLine =>
  ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) });
const tx = (id: string, lines: TransactionLine[], extra: Partial<Transaction> = {}): Transaction =>
  ({ id, uid: 'u', workspaceId: 'w', date: '2026-06-01', description: id, status: 'completed', lines, ...extra } as Transaction);
const net = (txs: Transaction[], accountId: string) => txs.flatMap(t => t.lines || []).filter(l => l.accountId === accountId).reduce((s, l) => s - (l.amountCents || 0), 0);

test('owner P2: the labelled cash invariant rounds a foreign entry at the books’ minor unit, not a dollar’s', () => {
  const accounts = [
    { id: 'bankA', name: 'Bank A', code: '1000', type: 'asset', category: 'Cash' },
    { id: 'bankB', name: 'Bank B', code: '1010', type: 'asset', category: 'Cash' },
  ] as ChartAccount[];
  const catalog = { dimensions: [{ id: 'property', name: 'Property' }], nodes: [{ id: 'P1', dimensionId: 'property', description: 'House 1' }] as DimensionNode[] };
  const p1 = resolveLabelExpression(parseLabelExpression('property=P1'), catalog);
  // an EUR transfer between House 1's own bank lines, balanced in cents, with no stored home amounts
  const transfer = (cents: number[], rate: number) =>
    tx('fx', cents.map((c, i) => line(i % 2 ? 'bankB' : 'bankA', c, { property: 'P1' })), { currency: 'EUR', exchangeRate: rate } as Partial<Transaction>);
  const answered = (books: string, cents: number[], rate: number) => scopeCashFlowToLabels(accounts, [transfer(cents, rate)], p1, books).length;
  const refused = (books: string, cents: number[], rate: number) => {
    const scoped = scopeCashFlowToLabels(accounts, [transfer(cents, rate)], p1, books);
    const marked = scoped.flatMap(t => t.lines || []).filter(l => (l as { __labelUnexplainedCash?: boolean }).__labelUnexplainedCash);
    assert.equal(marked.length, 3, `${books} ${cents}: cash lines that do not net to zero are marked unexplained, never refused`);
  };

  // JPY books, 161.37 yen per euro, 1 cent = 1.6137 yen:
  //   101, 101, −202 → 163 + 163 − 326 = 0 yen: nets to zero, answered (a dollar's cents, 16,298 + 16,298 − 32,597 = −1,
  //   refused it); 101, 110, −211 → 163 + 178 − 340 = +1 yen left on House 1's cash, which no section shows: refused
  //   (in a dollar's cents 16,298 + 17,751 − 34,049 = 0, so it used to be answered with the yen dropped)
  assert.equal(answered('JPY', [101, 101, -202], 161.37), 1);
  refused('JPY', [101, 110, -211], 161.37);
  // KWD books, 0.3337 dinar per euro, 1 cent = 3.337 fils:
  //   101, 101, −202 → 337 + 337 − 674 = 0 fils: answered (in a dollar's cents 34 + 34 − 67 = +1, refused);
  //   101, 129, −230 → 337 + 430 − 768 = −1 fil: refused (in a dollar's cents 34 + 43 − 77 = 0, answered)
  assert.equal(answered('KWD', [101, 101, -202], 0.3337), 1);
  refused('KWD', [101, 129, -230], 0.3337);
  // USD books, 1.0837 dollars per euro: 101, 101, −202 → 109 + 109 − 219 = −1 cent: refused; 101, 102, −203 → 109 + 111 − 220 = 0
  refused('USD', [101, 101, -202], 1.0837);
  assert.equal(answered('USD', [101, 102, -203], 1.0837), 1);
  // a stored home amount is the books' own figure and wins over any rate
  const stored = tx('fx-stored', [
    { ...line('bankA', 101, { property: 'P1' }), baseAmountCents: 163 }, { ...line('bankB', 110, { property: 'P1' }), baseAmountCents: 177 },
    { ...line('bankA', -211, { property: 'P1' }), baseAmountCents: -340 },
  ], { currency: 'EUR', exchangeRate: 161.37 } as Partial<Transaction>);
  assert.equal(scopeCashFlowToLabels(accounts, [stored], p1, 'JPY').length, 1);
});

for (const currency of ['USD', 'JPY'] as const) {
  // the same figures read as cents or as yen
  test(`Codex P1: a label's id wins over another label's display name (${currency})`, () => {
    const dimensions = [{ id: 'class', name: 'Project' }, { id: 'project', name: 'Job' }];
    const nodes = [{ id: 'P1', dimensionId: 'class', description: 'Class one' }, { id: 'P1', dimensionId: 'project', description: 'Job one' }] as DimensionNode[];
    const ledger = [
      tx('class-sale', [line('bank', 6_000), line('sales', -6_000, { class: 'P1' })], { currency } as Partial<Transaction>),
      tx('job-sale', [line('bank', 4_000), line('sales', -4_000, { project: 'P1' })], { currency } as Partial<Transaction>),
    ];
    const income = (text: string) => net(scopeTransactionsToExpression(ledger, resolveLabelExpression(parseLabelExpression(text), { dimensions, nodes })), 'sales');
    assert.equal(income('project=P1'), 4_000, 'the label whose id is project (it used to read class, named "Project": 6,000)');
    assert.equal(income('Job=P1'), 4_000, 'a display name one label has still resolves');
    assert.equal(income('class=P1'), 6_000);
    // a name two labels share, which is neither one's id: refused, never one of them
    const shared = [{ id: 'class', name: 'Site' }, { id: 'project', name: 'Site' }];
    assert.throws(() => resolveLabelExpression(parseLabelExpression('Site=P1'), { dimensions: shared, nodes }),
      (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_AMBIGUOUS');
  });

  test(`Codex P2: an entry no report counts is never read for labels, so it refuses nothing (${currency})`, () => {
    const dimensions = [{ id: 'property', name: 'Property' }];
    // two houses that share a name: a stored "Twin" cannot be said to be either one
    const nodes = [{ id: 'P1', dimensionId: 'property', description: 'Twin' }, { id: 'P2', dimensionId: 'property', description: 'Twin' }] as DimensionNode[];
    const p1 = resolveLabelExpression(parseLabelExpression('property=P1'), { dimensions, nodes });
    const posted = tx('posted', [line('bank', 4_000), line('sales', -4_000, { property: 'P1' })], { currency } as Partial<Transaction>);
    const unread = ['draft', 'void'].map(status => tx(status, [line('bank', 900), line('sales', -900, { property: 'Twin' })], { currency, status } as Partial<Transaction>));
    const deleted = tx('deleted', [line('bank', 700), line('sales', -700, { property: 'Twin' })], { currency, deletedAt: '2026-06-02' } as Partial<Transaction>);
    assert.equal(net(scopeTransactionsToExpression([posted, ...unread, deleted], p1), 'sales'), 4_000, 'House 1’s posted income, the rest unread');
    // the same name on a posted entry is still refused: the guard is not loosened, only pointed at what counts
    const postedTwin = tx('posted-twin', [line('bank', 300), line('sales', -300, { property: 'Twin' })], { currency } as Partial<Transaction>);
    assert.throws(() => scopeTransactionsToExpression([posted, postedTwin], p1), (e: unknown) => e instanceof LabelExpressionError && e.code === 'LABEL_AMBIGUOUS');
  });
}

test('Codex P2: no labels of its own means the app’s built-in labels, on the screen and the server alike', () => {
  // the labels a workspace with none of its own labels its entries with (DEFAULT_WORKSPACE_DIMENSIONS), Category aside
  assert.deepEqual(REPORT_DEFAULT_LABELS.map(d => d.id), ['world', 'class', 'location', 'project']);
  assert.equal(reportFilterLabels(undefined), REPORT_DEFAULT_LABELS);
  assert.equal(reportFilterLabels([{ id: 'category', name: 'Category' }]), REPORT_DEFAULT_LABELS, 'Category alone is not a report label');
  assert.deepEqual(reportFilterLabels([{ id: 'category', name: 'Category' }, { id: 'property', name: 'Property' }]), [{ id: 'property', name: 'Property' }]);
});

test('Codex P1: a split foreign line is split after conversion in the books’ currency, so filtering loses nothing (JPY, KWD)', () => {
  const accounts = [
    { id: 'bank', name: 'Bank', code: '1000', type: 'asset', category: 'Cash' },
    { id: 'sales', name: 'Sales', code: '4000', type: 'revenue', category: 'Revenue' },
  ] as ChartAccount[];
  const nodes = [{ id: 'A', dimensionId: 'project', description: 'Job A' }, { id: 'B', dimensionId: 'project', description: 'Job B' }] as DimensionNode[];
  // 2 minor units of a foreign currency earned, shared 50/50 between jobs A and B, with no stored home amounts
  const sale = (currency: string, exchangeRate: number) => tx('split', [line('bank', 2), {
    accountId: 'sales', amountCents: -2,
    splitAllocations: [{ dimensions: { project: 'A' }, weight: 0.5 }, { dimensions: { project: 'B' }, weight: 0.5 }],
  } as TransactionLine], { currency, exchangeRate } as Partial<Transaction>);
  const income = (books: string, txs: Transaction[], text?: string) => {
    const scoped = text ? scopeTransactionsToExpression(txs, resolveLabelExpression(parseLabelExpression(text), { dimensions: [{ id: 'project', name: 'Project' }], nodes, homeCurrency: books })) : txs;
    return computeProfitAndLoss(accounts, scoped, '2026-01-01', '2026-12-31', books).income.total;
  };
  // JPY books, 150 yen per dollar (1 cent = 1.5 yen): the line is 2 × 1.5 = 3 yen. Converted part by part it was
  // round(1.5) + round(1.5) = 1 + 1 = 2 yen, so A|B lost a yen. Now the 3 yen are shared out with the cents:
  // A 2 yen, B 1 yen (largest remainder, the odd unit to the first part), and every filter adds back to 3.
  // KWD books, 0.3337 dinar per euro (1 cent = 3.337 fils): the line is round(6.674) = 7 fils, part by part 3 + 3 = 6;
  // now A 4 fils, B 3 fils. (Income is a negative line; since the split is sign-symmetric — a voided copy must cancel
  // its original part by part, Codex P2 on #1349 — it goes the way a positive line does. It was A 1 / B 2 and A 3 / B 4.)
  for (const [books, currency, rate, whole, a, b] of [['JPY', 'USD', 150, 3, 2, 1], ['KWD', 'EUR', 0.3337, 7, 4, 3]] as const) {
    const txs = [sale(currency, rate)];
    assert.equal(income(books, txs), whole, `${books}: the whole line`);
    assert.equal(income(books, txs, 'project=A|B'), whole, `${books}: both halves are the whole line`);
    assert.deepEqual([income(books, txs, 'project=A'), income(books, txs, 'project=B')], [a, b], `${books}: each half`);
    assert.equal(income(books, txs, 'project=A') + income(books, txs, 'project!=A'), whole, `${books}: a filter and its exclusion add back`);
    // the profit-by-label columns share it out the same way and add back to the total
    const byLabel = profitByLabel(accounts, txs, 'project', '2026-01-01', '2026-12-31', books);
    assert.deepEqual(byLabel.columns.map(c => [c.value, c.income]), [['A', a], ['B', b]], `${books}: columns`);
    assert.equal(byLabel.columns.reduce((sum, c) => sum + c.income, 0), whole);
  }
});
