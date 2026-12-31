/**
 * Mutation-testing contracts for currency conversion and home-currency settlement (step 1 of the testing plan,
 * 30 Nov): `currencyMinorUnits.ts` and `lineAmount` / `toHomeMinor` / `settleHomeCurrency` in `txFilters.ts`.
 * Every figure is worked by hand; each test pins one branch so a changed operator or constant is caught.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { amountStep, convertMinorUnits, currencyDigits, minorToMajor, minorUnitRate } from '../lib/currencyMinorUnits';
import { lineAmount, settleHomeCurrency } from '../lib/txFilters';
import type { Transaction, TransactionLine } from '../types';

test('stored decimals: dinars 3, accounting units 4, yen-like 0, everything else and nothing 2', () => {
  assert.equal(currencyDigits('KWD'), 3);
  assert.equal(currencyDigits('kwd'), 3, 'case and spaces do not matter');
  assert.equal(currencyDigits(' kwd '), 3);
  assert.equal(currencyDigits('CLF'), 4);
  assert.equal(currencyDigits('JPY'), 0);
  assert.equal(currencyDigits('USD'), 2);
  assert.equal(currencyDigits('XYZ'), 2);
  assert.equal(currencyDigits(''), 2);
  assert.equal(currencyDigits(undefined), 2);
});

test('the conversion factor: rate × 10^(to digits − from digits); a bad rate counts as 1', () => {
  assert.equal(minorUnitRate(150, 'EUR', 'JPY'), 1.5, '€0.01 at 150 is ¥1.5');
  assert.equal(minorUnitRate(0.0067, 'JPY', 'USD'), 0.67, '¥1 at 0.0067 is 0.67 cents');
  assert.equal(minorUnitRate(0.25, 'EUR', 'KWD'), 2.5, '€0.01 at 0.25 is 2.5 fils');
  assert.equal(minorUnitRate(1.1, 'EUR', 'USD'), 1.1, 'same digits: the rate itself');
  assert.equal(minorUnitRate(0, 'EUR', 'USD'), 1);
  assert.equal(minorUnitRate(-2, 'EUR', 'USD'), 1);
  assert.equal(minorUnitRate(Number.NaN, 'EUR', 'USD'), 1);
  assert.equal(minorUnitRate(Number.POSITIVE_INFINITY, 'EUR', 'USD'), 1);
});

test('converting rounds half away from zero, keeps the sign, and treats junk as 0', () => {
  assert.equal(convertMinorUnits(1000, 150, 'EUR', 'JPY'), 1500);
  assert.equal(convertMinorUnits(-1000, 150, 'EUR', 'JPY'), -1500);
  assert.equal(convertMinorUnits(1, 1.5, 'EUR', 'USD'), 2, '1.5 rounds up');
  assert.equal(convertMinorUnits(-1, 1.5, 'EUR', 'USD'), -2, '-1.5 rounds away from zero, not to -1');
  assert.equal(convertMinorUnits(1, 1.4, 'EUR', 'USD'), 1);
  assert.equal(convertMinorUnits(Number.NaN, 2, 'EUR', 'USD'), 0);
  assert.equal(Object.is(convertMinorUnits(0, 2, 'EUR', 'USD'), -0), false, 'zero is not negative zero');
});

test('input fields: major units and the step follow the currency', () => {
  assert.equal(minorToMajor(1000, 'JPY'), 1000);
  assert.equal(minorToMajor(12345, 'KWD'), 12.345);
  assert.equal(minorToMajor(1230, 'USD'), 12.3);
  assert.equal(minorToMajor(Number.NaN, 'USD'), 0);
  assert.equal(amountStep('JPY'), '1');
  assert.equal(amountStep('KWD'), '0.001');
  assert.equal(amountStep('USD'), '0.01');
  assert.equal(amountStep('CLF'), '0.0001');
});

const line = (amountCents: number, extra: Partial<TransactionLine> = {}): TransactionLine => ({ accountId: 'a', amountCents, ...extra } as TransactionLine);
const entry = (lines: TransactionLine[], extra: Partial<Transaction> & { currency?: string } = {}) =>
  ({ id: 't', date: '2026-01-01', lines, ...extra }) as unknown as Transaction & { currency?: string };

test('lineAmount: a stored home amount wins; else the line rate, then the entry rate, then 1', () => {
  assert.equal(lineAmount(line(1000, { baseAmountCents: 777 }), entry([], { exchangeRate: 2 }), 'USD'), 777);
  assert.equal(lineAmount(line(1000, { baseAmountCents: 0 }), entry([], { exchangeRate: 2 }), 'USD'), 0, 'a stored zero is still stored');
  assert.equal(lineAmount(line(1000, { exchangeRate: 3 }), entry([], { exchangeRate: 2 }), 'USD'), 3000, 'the line rate wins');
  assert.equal(lineAmount(line(1000), entry([], { exchangeRate: 2 }), 'USD'), 2000);
  assert.equal(lineAmount(line(1000), undefined, 'USD'), 1000);
  assert.equal(lineAmount(line(0), undefined, 'USD'), 0);
  assert.equal(lineAmount(undefined as unknown as TransactionLine, undefined, 'USD'), 0);
  // the books' currency scales a foreign line by its own decimals (CUR-1)
  assert.equal(lineAmount(line(1000), entry([], { exchangeRate: 150, currency: 'EUR' }), 'JPY'), 1500);
  assert.equal(lineAmount(line(1000), entry([], { exchangeRate: 150, currency: 'EUR' }), 'USD'), 150000, 'no books currency: the documented USD default');
  assert.equal(lineAmount(line(1000), entry([], { exchangeRate: 150 }), 'JPY'), 150000, 'no entry currency: the bare rate');
  assert.equal(lineAmount(line(1000), entry([], { exchangeRate: 1, currency: 'EUR' }), 'JPY'), 1000, 'rate 1 is already home');
  assert.equal(lineAmount(line(3), entry([], { exchangeRate: 0.5 }), 'USD'), 2, 'Math.round: 1.5 → 2');
});

test('settle: nothing to do for no lines, all rate 1, or a balanced exact conversion in same-digit currencies', () => {
  const empty = entry([]); settleHomeCurrency(empty, 'USD'); assert.deepEqual(empty.lines, []);
  const home = entry([line(500), line(-500)]); settleHomeCurrency(home, 'USD');
  assert.equal(home.lines.some(l => 'baseAmountCents' in l), false);
  const euro = entry([line(1000), line(-1000)], { exchangeRate: 1.1, currency: 'EUR' }); settleHomeCurrency(euro, 'USD');
  assert.equal(euro.lines.some(l => 'baseAmountCents' in l), false, 'same digits and no residual: reports convert at the rate');
});

test('settle: across decimals every line gets its home amount even when it balances exactly', () => {
  const tx = entry([line(1000), line(-1000)], { exchangeRate: 150, currency: 'EUR' });
  settleHomeCurrency(tx, 'JPY');
  assert.deepEqual(tx.lines.map(l => l.baseAmountCents), [1500, -1500]);
});

test('settle: a rounding residual at one rate goes to the largest line', () => {
  // 4 × 0.5 → 2, -1 × 0.5 → -1 and -3 × 0.5 → -2 (half away from zero); sum 2 - 1 - 2 = -1 → largest (index 0) takes it
  const tx = entry([line(4), line(-1), line(-3)], { exchangeRate: 0.5, currency: 'EUR' });
  settleHomeCurrency(tx, 'USD');
  const base = tx.lines.map(l => l.baseAmountCents ?? 0);
  assert.equal(base.reduce((a, b) => a + b, 0), 0, 'balances in the home currency');
  assert.equal(base[0], 3, 'the largest line absorbed the residual');
  assert.deepEqual(base.slice(1), [-1, -2]);
});

test('settle: explicit home amounts must be on every line and balance', () => {
  assert.throws(() => settleHomeCurrency(entry([line(1, { baseAmountCents: 1 }), line(-1)]), 'USD'), /every line or none/);
  assert.throws(() => settleHomeCurrency(entry([line(1, { baseAmountCents: 5 }), line(-1, { baseAmountCents: -4 })]), 'USD'), /do not balance \(\$0\.01\)/);
  const ok = entry([line(1, { baseAmountCents: 5 }), line(-1, { baseAmountCents: -5 })], { exchangeRate: 9 });
  settleHomeCurrency(ok, 'USD');
  assert.deepEqual(ok.lines.map(l => l.baseAmountCents), [5, -5], 'kept as given, not converted again');
});

test('settle: two foreign rates, or a residual larger than the line count, are refused', () => {
  assert.throws(
    () => settleHomeCurrency(entry([line(1000, { exchangeRate: 1.1 }), line(-1000, { exchangeRate: 1.2 })], { currency: 'EUR' }), 'USD'),
    /different rates/,
  );
  // one rate, but a residual of 5 on 2 lines (needs an exchange-difference line)
  assert.throws(
    () => settleHomeCurrency(entry([line(100, { exchangeRate: 1.05 }), line(-100, { exchangeRate: 1 })], { currency: 'EUR' }), 'USD'),
    /exchange-difference line/,
  );
});
