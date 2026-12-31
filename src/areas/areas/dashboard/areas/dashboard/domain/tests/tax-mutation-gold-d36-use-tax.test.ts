/**
 * D-36 step 3: the US use-tax review (src/areas/tax/domain/tax/usUseTax.ts), for the mutants Stryker left alive: which
 * bills count, the workspace and period they must fall in, reduced-rate lines, the order of the rows, the
 * totals and the CSV. Tennessee, March 2026: 7% state rate, groceries at the reduced 4% (from 1 Jan 2026),
 * prescription medicine exempt. Every amount is worked by hand in cents. Tests only — no tax code changed.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { USE_TAX_CSV_HEADERS, reviewUseTax, reviewUseTaxCsvRows, usUseTaxPack, type UseTaxBill, type UseTaxReview } from '../areas/tax/domain/tax/usUseTax';

const items = [{ id: 'groceries', productTaxCategory: 'groceries' }, { id: 'general' }, { id: 'rx', productTaxCategory: 'prescription-medicine' }];
const line = (itemId: string, amountCents: number) => ({ itemId, amountCents });
const march = (bills: UseTaxBill[], extra: { workspaceId?: string; homeCurrency?: string } = {}) =>
  reviewUseTax({ bills, items, state: 'tn', from: '2026-03-01', to: '2026-03-31', homeCurrency: 'USD', ...extra });

const counted: UseTaxBill[] = [
  // groceries 100.00 at 4% = 4.00; general 200.00 at 7% = 14.00; prescription 50.00 exempt → 18.00
  { id: 'a', workspaceId: 'w1', vendorName: 'Beta Foods', number: 'B-1', date: '2026-03-05', status: 'approved', currency: 'USD', amountCents: 35_000,
    splits: [line('groceries', 10_000), line('general', 20_000), line('rx', 5_000)] },
  // no lines: the whole 300.00 is unclear and never estimated
  { id: 'b', vendorName: 'Alpha', number: 'A-9', date: '2026-03-01', status: 'paid', amountCents: 30_000 },
  // 10.00 at 7% = 0.70
  { id: 'c', vendorName: 'Zeta', number: 'Z-2', date: '2026-03-01', status: 'partially_paid', amountCents: 1_000, splits: [line('general', 1_000)] },
  // no vendor and no number on the bill: 20.00 at 7% = 1.40
  { id: 'd', issueDate: '2026-03-01', status: 'overdue', amountCents: 2_000, splits: [line('general', 2_000)] },
  // 50.00 at 7% = 3.50, on a bill still waiting for approval
  { id: 'f', vendorName: 'Foxtrot', number: 'F-1', date: '2026-03-20', status: 'pending', amountCents: 5_000, splits: [line('general', 5_000)] },
  // 1.00 at 7% = 0.07
  { id: 'e', vendorName: 'Echo', number: 'E-5', date: '2026-03-10', status: 'unpaid', amountCents: 100, splits: [line('general', 100)] },
];
const notCounted: UseTaxBill[] = [
  { id: 'draft', date: '2026-03-05', status: 'draft', amountCents: 9_999 },
  { id: 'odd', date: '2026-03-05', status: 'archived', amountCents: 9_999 },
  { id: 'tax-1', date: '2026-03-05', amountCents: 9_999, taxCents: 500 },
  { id: 'tax-2', date: '2026-03-05', amountCents: 9_999, salesTaxCents: 300 },
  { id: 'tax-3', date: '2026-03-05', amountCents: 9_999, taxAmountCents: 100 },
  { id: 'eur', date: '2026-03-05', currency: 'EUR', amountCents: 9_999 },
  { id: 'undated', amountCents: 9_999 },
  { id: 'after', date: '2026-04-01', amountCents: 9_999 },
  { id: 'before', date: '2026-02-28', amountCents: 9_999 },
  { id: 'timestamp', date: '2026-03-05T10:00:00Z', amountCents: 9_999 },
  { id: 'prefixed', date: 'x2026-03-05', amountCents: 9_999 },
  // garbled: it starts like a March date and ends like one, but is not a date
  { id: 'garbled', date: '2026-03-12026-03-05', amountCents: 9_999 },
  { id: 'other-books', workspaceId: 'w2', date: '2026-03-05', amountCents: 9_999 },
];

describe('D-36 use tax review', () => {
  test('March in Tennessee: the rows, newest first, then by vendor, with every base and estimate', () => {
    const review = march([...counted, ...notCounted], { workspaceId: 'w1' });
    assert.equal(review.problem, undefined);
    assert.deepEqual(review.rows.map(r => [r.billId, r.date, r.vendor, r.billNumber, r.currency, r.taxableCents, r.reducedCents, r.exemptCents, r.unclearCents, r.rate, r.estimatedUseTaxCents, r.note]), [
      ['f', '2026-03-20', 'Foxtrot', 'F-1', 'USD', 5_000, 0, 0, 0, 0.07, 350, ''],
      ['e', '2026-03-10', 'Echo', 'E-5', 'USD', 100, 0, 0, 0, 0.07, 7, ''],
      ['a', '2026-03-05', 'Beta Foods', 'B-1', 'USD', 20_000, 10_000, 5_000, 0, 0.07, 1_800, ''],
      ['d', '2026-03-01', '', '', 'USD', 2_000, 0, 0, 0, 0.07, 140, ''],
      ['b', '2026-03-01', 'Alpha', 'A-9', 'USD', 0, 0, 0, 30_000, 0.07, 0, 'some lines have no item category or one the state leaves open: review them, they are not estimated'],
      ['c', '2026-03-01', 'Zeta', 'Z-2', 'USD', 1_000, 0, 0, 0, 0.07, 70, ''],
    ]);
    // taxable and reduced bases together: 5,000 + 100 + 20,000 + 10,000 + 2,000 + 1,000 = 38,100; tax 350 + 7 + 1,800 + 140 + 70 = 2,367
    assert.deepEqual(review.totals, { taxableCents: 38_100, unclearCents: 30_000, estimatedUseTaxCents: 2_367 });
    assert.deepEqual(review.skipped, { taxCharged: 3, otherCurrency: 1, undated: 1, notRecorded: 2 });
  });

  test('without a workspace every bill counts, whichever books it came from', () => {
    const review = march([notCounted.find(b => b.id === 'other-books')!]);
    assert.deepEqual(review.rows.map(r => r.billId), ['other-books']);
  });

  test('the home currency defaults to USD and is read in any letter case', () => {
    assert.deepEqual(march([{ id: 'usd', date: '2026-03-05', currency: 'USD', amountCents: 1_000, splits: [line('general', 1_000)] }]).rows.map(r => [r.currency, r.estimatedUseTaxCents]), [['USD', 70]]);
    const shekels = march([{ id: 'ils', date: '2026-03-05', currency: 'ILS', amountCents: 1_000, splits: [line('general', 1_000)] }], { homeCurrency: 'ils' });
    assert.deepEqual(shekels.rows.map(r => [r.currency, r.estimatedUseTaxCents]), [['ILS', 70]]);
    assert.deepEqual(shekels.skipped.otherCurrency, 0);
  });

  test('a date with no state rate: listed for review, nothing estimated', () => {
    const review = reviewUseTax({ homeCurrency: 'USD', bills: [{ id: 'old', vendorName: 'Old Co', date: '1999-12-15', amountCents: 5_000 }], items, state: 'TN', from: '1999-12-01', to: '1999-12-31' });
    assert.deepEqual(review.rows.map(r => [r.rate, r.unclearCents, r.estimatedUseTaxCents, r.note]), [[undefined, 5_000, 0, 'no state rate is known for this date; review on the state’s own return']]);
    assert.equal(reviewUseTaxCsvRows(review)[0][7], '');
  });

  test('a request it cannot run says why, with empty totals', () => {
    const empty = { taxableCents: 0, unclearCents: 0, estimatedUseTaxCents: 0 };
    const ask = (state: string, from = '2026-03-01', to = '2026-03-31') => reviewUseTax({ homeCurrency: 'USD', bills: counted, items, state, from, to });
    assert.deepEqual([ask('').problem, ask('').totals, ask('').rows], ['Choose the state the purchases are used in.', empty, []]);
    assert.equal(ask('OR').problem, 'OR has no state sales tax, so this table has no state use tax for it; local rules are not concluded here.');
    assert.equal(ask('ZZ').problem, 'ZZ is not in the state sales-tax table (A-22), so no rate is known here.');
    for (const [from, to] of [['2026-04-01', '2026-03-31'], ['2026-03-01x', '2026-03-31'], ['x2026-03-01', '2026-03-31'], ['02026-03-01', '2026-03-31'], ['2026-03-01', '2026-03-31x'], ['2026-03-01', 'x2026-03-31']]) {
      const review = ask('TN', from, to);
      assert.equal(review.problem, 'The period needs two dates, from first.', `${from}..${to}`);
      assert.deepEqual(review.totals, empty);
    }
  });

  test('the CSV: headers, amounts in dollars and cents, and the rate without trailing zeros', () => {
    assert.deepEqual(USE_TAX_CSV_HEADERS, ['Bill date', 'Vendor', 'Bill number', 'Taxable base', 'Reduced-rate base', 'Exempt base', 'Unclear base (review)', 'State rate %', 'Estimated use tax', 'Currency', 'Note', 'Stock bought to resell']);
    const review = march(counted);
    assert.deepEqual(reviewUseTaxCsvRows(review)[2], ['2026-03-05', 'Beta Foods', 'B-1', '200.00', '100.00', '50.00', '0.00', '7', '18.00', 'USD', '', '0.00']);
    const row = { ...review.rows[2], rate: 0.105 };
    const withRate = (rate: number): UseTaxReview => ({ ...review, rows: [{ ...row, rate }] });
    assert.equal(reviewUseTaxCsvRows(withRate(0.105))[0][7], '10.5');
    assert.equal(reviewUseTaxCsvRows(withRate(0.0625))[0][7], '6.25');
    assert.equal(reviewUseTaxCsvRows(withRate(0.1))[0][7], '10');
  });

  test('the pack: one rule per dated rate, named for the state, with the state-level note', () => {
    const pack = usUseTaxPack();
    assert.deepEqual(pack.unmapped, []);
    const tn = pack.rules.find(r => r.id === 'us-use-tax-tn-2000-01-01');
    assert.equal(tn?.name, 'Tennessee: use tax where the seller charged no TN sales tax');
    assert.equal(tn?.scope, 'line');
    assert.deepEqual(tn?.effect, {
      kind: 'use-tax', state: 'TN', stateName: 'Tennessee', rate: 0.07,
      note: 'state-level rate only; local additions follow the state’s own use-tax rules, and category exemptions are the state’s own answers (A-31)',
    });
  });
});
