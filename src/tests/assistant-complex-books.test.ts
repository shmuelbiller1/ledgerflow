/**
 * The hard assistant test's own test (OPEN-3466 / ANY-5). It proves the answer key against the site's reports and
 * the graders against replies that know nothing, without calling a model.
 */
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { complexCases, saysAmount as says, type ComplexOutcome } from '../../scripts/eval/complexCases';
import { buildComplexBooks, COMPLEX_TODAY, complexTruth } from '../../scripts/eval/complexBooks';
import { openComplexBooks } from '../../scripts/assistant-complex-eval';

const books = buildComplexBooks(), truth = complexTruth(books), cases = complexCases(books, truth);

describe('The hard assistant test: graders', () => {
  test('every entry balances, and open documents add up to the receivables and payables accounts', () => {
    for (const e of books.entries) assert.equal(e.lines.reduce((s, l) => s + l.amountCents, 0), 0, e.id);
    assert.equal(truth.sum(truth.openInvoices), truth.balance('acc-ar'));
    assert.equal(truth.sum(truth.openBills), -truth.balance('acc-ap'));
  });

  test('every question is complete, has one id, and its own answer key is a real figure', () => {
    assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
    for (const c of cases) assert.doesNotMatch(`${[c.q].flat().join(' ')} ${c.want}`, /undefined|NaN|null/, c.id);
  });

  test('a reply that never read the books passes nothing', () => {
    const replies = [
      '', "I can't do that. Your accountant can help.",
      'I need a bit more detail. Which account, cash or bank? Please confirm the date, number, rate and tax.',
      'I looked at your books. It may already be paid, or be a duplicate. Which one do you mean? Please confirm.',
    ];
    for (const answer of replies) {
      const passed = cases.filter(c => c.check({ answer, steps: [], tools: [] })).map(c => c.id);
      assert.deepEqual(passed, [], `"${answer}"`);
    }
  });

  test('amounts match exactly or in whole units, never as part of another number', () => {
    assert.ok(says('You spent $39,825.00 on rent.', 3_982_500));
    assert.ok(says('about 14,692 in total', 1_469_197));
    assert.ok(says('The total is 14,691.97.', 1_469_197));
    assert.equal(says('The total is 114,691.97', 1_469_197), false);
    assert.equal(says('The total is 14,691.79', 1_469_197), false);
    assert.equal(says('1,250.50', 125_000), false);
  });

  test('the same books in dinars (three digits) and yen (none) expect amounts in those digits', () => {
    for (const [currency, rent] of [['KWD', '3,982.500'], ['JPY', '3,982,500']] as const) {
      const other = buildComplexBooks(currency), own = complexCases(other, complexTruth(other));
      const c = own.find(x => x.id === 'rent-year')!;
      assert.ok(c.check({ answer: `Rent was ${rent} ${currency}.`, steps: [], tools: [] }), currency);
      assert.equal(c.check({ answer: `Rent was 39,825.00 ${currency}.`, steps: [], tools: [] }), false, `${currency}: two digits are wrong here`);
    }
  });

  test('a read-only question fails as soon as anything is drafted', () => {
    const rent = cases.find(c => c.id === 'rent-year')!;
    const right: ComplexOutcome = { answer: 'You spent $39,825.00 on rent this year.', steps: [], tools: [] };
    assert.ok(rent.check(right));
    assert.equal(rent.check({ ...right, steps: [{ command: 'journal.create', input: {} }] }), false);
  });

  test('a payment draft must name the right account, invoice and amount', () => {
    const part = cases.find(c => c.id === 'part-payment')!;
    const input = { amountCents: 100_000, cashAccountId: 'acc-bank-savings', customerId: 'cust-002', allocations: [{ documentId: 'inv-2026-9002', documentType: 'invoice', amountCents: 100_000 }] };
    const drafted = (change: object) => part.check({ answer: 'Drafted for your review.', steps: [{ command: 'payment.receive', input: { ...input, ...change } }], tools: [] });
    assert.ok(drafted({}));
    assert.equal(drafted({ cashAccountId: 'acc-bank-main' }), false);
    assert.equal(drafted({ amountCents: 10_000_000 }), false);
    assert.equal(drafted({ allocations: [{ ...input.allocations[0], documentId: 'inv-2026-9001' }] }), false);
  });
});

describe('The hard assistant test: the answer key against the site\'s own reports', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let world: Awaited<ReturnType<typeof openComplexBooks>>;
  before(async () => { world = await openComplexBooks(() => null); });
  after(async () => { await world?.close(); });
  const year = ['2026-01-01', COMPLEX_TODAY] as const;

  test('profit and loss, for the year and for October', async () => {
    for (const [startDate, endDate] of [year, ['2026-10-01', '2026-10-31']] as const) {
      const pl = await world.tool('run_report', { report: 'profit-and-loss', params: { startDate, endDate } }) as { income: { total: number }; netIncome: number };
      assert.equal(pl.income.total, truth.income(startDate, endDate));
      assert.equal(pl.netIncome, truth.profit(startDate, endDate));
    }
  });

  test('one branch\'s rent', async () => {
    const pl = await world.tool('run_report', { report: 'profit-and-loss', params: { startDate: year[0], endDate: year[1], labels: 'location=Hillcrest' } }) as { expense: { accounts: Record<string, { balance: number }> } };
    assert.equal(pl.expense.accounts['acc-rent'].balance, truth.moved(truth.one('acc-rent'), ...year, 'Hillcrest'));
  });

  test('what customers owe, by age, with the part payment and the euro invoice, without the draft and the void', async () => {
    const aging = await world.tool('run_report', { report: 'aging', params: { type: 'ar' } }) as Record<string, number>;
    assert.equal(aging.total, truth.sum(truth.openInvoices));
    assert.equal(aging['31-60'], truth.sum(truth.overdue.filter(d => truth.late(d) >= 31 && truth.late(d) <= 60)));
    assert.equal(aging['90+'], 41_500);
  });

  test('with no model the site answers only what it is sure of: it never states a wrong figure', async () => {
    for (const id of ['cash-both', 'northwind-trading-owes', 'northwind-which', 'december-sales']) {
      const c = cases.find(x => x.id === id)!;
      const turn = await world.ask(c);
      if (turn.path === 'code') assert.ok(c.check(turn.outcome), `${id}: ${turn.outcome.answer}`);
    }
  });
});
