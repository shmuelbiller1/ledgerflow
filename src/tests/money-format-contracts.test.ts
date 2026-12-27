/** Independent, literal contracts for the public money API. Included in the mutation runner. */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  moneyText, formatMoney, formatCurrency, formatDollars, formatSignedAmount,
  formatDecimal, currencyChartValue, getCurrencyDivisor, getCurrencyFractionDigits,
  isAmountText, parseAmountToCents, readAmountCents,
} from '../lib/moneyFormat';
import { registerBrowserWorkspacePrefs } from '../lib/workspacePrefs';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => {
  registerBrowserWorkspacePrefs(null);
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

for (const [currency, digits, divisor, positive, negative, decimal] of [
  ['USD', 2, 100, '$123.45', '-$123.45', '123.45'],
  ['JPY', 0, 1, '¥12,345', '-¥12,345', '12345'],
  ['KWD', 3, 1000, 'KWD\u00a012.345', '-KWD\u00a012.345', '12.345'],
  ['CLF', 4, 10000, 'CLF\u00a01.2345', '-CLF\u00a01.2345', '1.2345'],
] as const) {
  test(`${currency}: display, inputs, charts and signed amounts share the declared minor unit`, () => {
    assert.equal(getCurrencyFractionDigits(currency), digits);
    assert.equal(getCurrencyDivisor(currency), divisor);
    assert.equal(moneyText(12345, currency, digits, { locale: 'en-US' }), positive);
    assert.equal(formatMoney(-12345, currency, { locale: 'en-US' }), negative);
    assert.equal(formatMoney(-12345, currency, { locale: 'en-US', negativeStyle: 'accounting' }), `(${positive})`);
    assert.equal(formatMoney(12345, currency, { locale: 'en-US', negativeStyle: 'accounting' }), positive);
    assert.equal(formatCurrency(12345, currency, { locale: 'en-US' }), positive);
    assert.equal(currencyChartValue(12345, currency), Number(decimal));
    assert.equal(formatDollars(Number(decimal), currency, { locale: 'en-US' }), positive);
    assert.equal(formatDecimal(12345, currency), decimal);
    assert.equal(formatDecimal(-12345, currency), `-${decimal}`);
    assert.equal(parseAmountToCents(decimal, { currency }), 12345);
    assert.equal(readAmountCents(decimal, { currency }), 12345);
    for (const amount of [12345, -12345]) {
      assert.equal(formatSignedAmount(amount, 'in', currency, { locale: 'en-US' }), `+${positive}`);
      assert.equal(formatSignedAmount(amount, 'out', currency, { locale: 'en-US' }), `−${positive}`);
      assert.equal(formatSignedAmount(amount, 'none', currency, { locale: 'en-US' }), positive);
    }
  });
}

test('workspace defaults apply only to browser formatters, explicit settings win and pure formatting stays pure', () => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __ledgerBaseCurrency: 'KWD' } });
  registerBrowserWorkspacePrefs(() => ({ currency: 'JPY', moneyDisplay: { locale: 'de-DE', negativeStyle: 'accounting' } }));
  assert.equal(formatCurrency(-12345, undefined), '(12,345\u00a0KWD)');
  assert.equal(currencyChartValue(12345, undefined), 12.345);
  assert.equal(formatDollars(12.345, undefined), '12,345\u00a0KWD');
  assert.equal(formatCurrency(-12345, 'JPY'), '(12.345\u00a0¥)');
  assert.equal(formatCurrency(-12345, 'USD', { locale: 'en-US' }), '-$123.45');
  assert.equal(formatCurrency(-12345, 'USD', {}), formatMoney(-12345, 'USD', {}), 'empty explicit settings suppress workspace preferences');
  registerBrowserWorkspacePrefs(() => { throw new Error('backend must not read browser preferences'); });
  assert.equal(formatMoney(12345, undefined, { locale: 'en-US' }), '$123.45');
  assert.equal(formatMoney(12345, '', { locale: 'en-US' }), '$123.45');
});

test('missing browser context uses USD, malformed locale falls back, invalid currency has readable precision', () => {
  Reflect.deleteProperty(globalThis, 'window');
  assert.equal(currencyChartValue(12345, undefined), 123.45);
  assert.equal(formatCurrency(12345, undefined, { locale: 'en-US' }), '$123.45');
  const fallback = moneyText(12345, 'USD', 2);
  for (const locale of ['', 'not_a_locale', 'x'.repeat(65)]) assert.equal(moneyText(12345, 'USD', 2, { locale }), fallback);
  const atLimit = 'de-DE-x' + '-abcdefgh'.repeat(6) + '-xy';
  assert.equal(atLimit.length, 64);
  assert.equal(moneyText(12345, 'USD', 2, { locale: atLimit }), '123,45\u00a0$');
  assert.equal(moneyText(12345, 'USD', 2, { locale: atLimit + 'z' }), fallback);
  assert.equal(moneyText(-12345, 'INVALID', 3), 'INVALID -12.345');
  assert.equal(moneyText(-12345, 'INVALID', 0, { negativeStyle: 'accounting' }), '(INVALID 12345)');
  assert.equal(moneyText(12345, 'USD', 3, { locale: 'en-US' }), '$12.345', 'moneyText honors supplied digits rather than Intl currency defaults');
});

test('display handles missing/nonfinite/zero amounts without fabricating a signed nonzero balance', () => {
  for (const value of [undefined, null, NaN, Infinity, -Infinity, 0]) {
    assert.equal(formatMoney(value, 'USD', { locale: 'en-US', negativeStyle: 'accounting' }), '$0.00');
    assert.equal(formatDollars(value, 'JPY', { locale: 'en-US' }), '¥0');
  }
  assert.equal(formatSignedAmount(0, 'none', 'USD', { locale: 'en-US' }), '$0.00');
  assert.equal(formatSignedAmount(NaN, 'out', 'USD', { locale: 'en-US' }), '−$0.00');
  assert.equal(formatMoney(-0, 'USD', { locale: 'en-US' }), '-$0.00');
});

test('plain decimal output keeps exact safe integers, padding, rounding and no exponential notation', () => {
  for (const [amount, currency, expected] of [
    [1, 'USD', '0.01'], [-1, 'KWD', '-0.001'], [0, 'KWD', '0.000'],
    [-0, 'USD', '0.00'], [NaN, 'USD', '0.00'], [1.5, 'USD', '0.02'], [-1.5, 'USD', '-0.01'],
    [9007199254740991, 'USD', '90071992547409.91'], [1005, 'JPY', '1005'],
    [1005, undefined, '10.05'], [1005, null, '10.05'],
  ] as const) assert.equal(formatDecimal(amount, currency), expected);
  for (const value of [Infinity, -Infinity]) assert.throws(() => formatDecimal(value), RangeError);
});

test('exact parsing scales and rounds halves, including numeric versus text inputs', () => {
  for (const [value, currency, expected] of [
    ['1.005', 'USD', 101], ['-1.005', 'USD', -101], [1.005, 'USD', 101], [-1.005, 'USD', -101],
    ['1.5', 'JPY', 2], ['-1.5', 'JPY', -2], ['1.2345', 'KWD', 1235], ['-1.2345', 'KWD', -1235],
    ['(12.345)', 'KWD', -12345], ['+12.50', 'USD', 1250], ['0', 'JPY', 0],
  ] as const) assert.equal(parseAmountToCents(value, { currency }), expected);
  for (const value of [undefined, null, '', NaN, Infinity, -Infinity]) assert.equal(parseAmountToCents(value), 0);
  assert.equal(parseAmountToCents('abc'), 0);
  assert.equal(parseAmountToCents('10.05'), 1005);
});

test('localized pasted amounts preserve signs and Arabic/Persian digits', () => {
  for (const [value, expected] of [
    ['\u200f₪\u00a01,234.56\u200e', 123456], ['١٢٣٫٤٥', 12345], ['۱۲۳٫۴۵', 12345],
    ['١٬٢٣٤٫٥٦', 123456], ["CHF 1’234.56", 123456], ['1\u202f234,56 €', 123456],
    ['1.234,56 €', 123456], ['(1 234,56 €)', -123456], ['$-12.50', -1250],
  ] as const) {
    assert.equal(parseAmountToCents(value), expected, value);
    assert.equal(readAmountCents(value, { locale: 'de-DE' }), expected, value);
  }
});

test('complete input validation rejects typos rather than silently accepting prefixes or zero', () => {
  for (const value of ['', ' ', '.', '-', 'abc', '1.2.3', '1,2', '(100', '100)', '1+2', '1 / 2', '1×2', '1=2', '--1', '12 USD extra', 'a'.repeat(49) + '1']) {
    assert.equal(readAmountCents(value), null, value);
    assert.equal(isAmountText(value, { complete: true }), false, value);
  }
  for (const value of ['1+2', '1 / 2', '1×2', '1÷2', '1=2', '1.2.3', '--1']) assert.throws(() => parseAmountToCents(value), /not an amount/, value);
  assert.equal(readAmountCents(undefined), null);
  assert.equal(readAmountCents(null), null);
  assert.equal(isAmountText('1,', { complete: false }), true);
  assert.equal(isAmountText('1,'), true);
  assert.equal(isAmountText('1,', { complete: true }), false);
  assert.equal(isAmountText('(100', { complete: false }), true);
  assert.equal(isAmountText('12.50', { complete: true }), true);
  assert.equal(isAmountText('12,50', { complete: true, locale: 'de-DE' }), true);
  assert.equal(isAmountText('12,50', { complete: true, locale: 'en-US' }), false);
  assert.equal(readAmountCents('12,50', { locale: 'de-DE' }), 1250);
  assert.equal(readAmountCents('12,50', { locale: 'en-US' }), null);
  assert.equal(isAmountText('12,34,567.89', { complete: true }), true);
  assert.equal(readAmountCents('12,34,567.89'), 123456789);
  assert.equal(isAmountText('1,23,456', { complete: true }), true);
  assert.equal(isAmountText('1,23,45', { complete: true }), false);
  assert.equal(isAmountText("1,234'567", { complete: true }), false);
  assert.equal(readAmountCents('AB 12.50'), null, 'non-currency words are rejected by the finished reader');
});

test('incremental amount text accepts useful typing states but not embedded garbage or mixed separators', () => {
  for (const value of ['1', '12.50', '.5', '- 12', 'USD12.50', 'USD  12.50', '12.50USD', '12.50  USD', '12.50 USD $', '12,345.67', "12'345'678.90", '12 345 678.90']) {
    assert.equal(isAmountText(value), true, value);
  }
  for (const value of ['garbage 12.50', '12.50 garbage', '1,2345', '1@2', '1$2']) {
    assert.equal(isAmountText(value), false, value);
  }
  for (const value of ['.5', 'USD12.50', 'USD  12.50', '12.50USD', '12.50  USD', '12,345,678.90', '12,34,56,789.00']) {
    assert.equal(isAmountText(value, { complete: true }), true, value);
  }
  assert.equal(isAmountText('1,,2', { complete: true }), false);
  assert.equal(isAmountText('1,abc', { complete: true }), false);
  assert.equal(isAmountText('1,abc'), true, 'incomplete typing validation is permissive; saving uses complete validation');
  assert.equal(isAmountText('1'.repeat(48), { complete: true }), true);
  assert.equal(isAmountText('1'.repeat(49), { complete: true }), false);
  assert.equal(isAmountText('1'.repeat(49)), false);
  assert.equal(isAmountText('1'.repeat(49) + '.('), false);
  assert.equal(readAmountCents('USD$12.50'), 1250);
  assert.equal(readAmountCents('US$12.50'), 1250);
  assert.equal(readAmountCents('U$12.50'), 1250);
  assert.equal(readAmountCents('  12.50  '), 1250);
  assert.equal(readAmountCents('1234,50', { locale: 'en-US' }), 123450);
  assert.equal(parseAmountToCents('12,50', { locale: 'en-US' }), 1250, 'permissive paste parser differs from the completed input reader');
  assert.equal(parseAmountToCents('12.345.678,90'), 1234567890);
  assert.equal(parseAmountToCents('12 345 678,90'), 1234567890);
});

test('locale-dependent complete inputs use workspace preferences only when no override is supplied', () => {
  Reflect.deleteProperty(globalThis, 'window');
  registerBrowserWorkspacePrefs(null);
  assert.equal(formatCurrency(12345, undefined), formatMoney(12345, 'USD'));
  registerBrowserWorkspacePrefs(() => ({ moneyDisplay: { locale: 'de-DE' } }));
  assert.equal(readAmountCents('12,50'), 1250);
  assert.equal(readAmountCents('12,50', { locale: 'en-US' }), null);
  for (const locale of ['invalid_locale', 'x'.repeat(65)]) assert.equal(readAmountCents('12,50', { locale }), null);
  registerBrowserWorkspacePrefs(() => ({}));
  assert.equal(readAmountCents('12,50', { locale: 'de-DE' }), 1250);
  assert.equal(readAmountCents('12,50', { locale: 'bad_locale' }), null);
});

test('letters after an amount must be a known currency code', () => {
  for (const value of ['12abc', '12abc ', '10 qty', '1,234.56 XYZ']) assert.equal(readAmountCents(value), null, value);
  assert.equal(readAmountCents('1,234.56 USD'), 123456);
  assert.equal(readAmountCents('CHF1’234.56'), 123456);
  assert.equal(readAmountCents('12 CAD'), 1200);
  // every real ISO currency is accepted, not only the short document list
  assert.equal(readAmountCents('12 PEN', { currency: 'PEN' }), 1200);
  assert.equal(readAmountCents('12 RSD'), 1200);
  assert.equal(readAmountCents('12 AMD'), 1200);
  assert.equal(readAmountCents('12 KWD', { currency: 'KWD' }), 12000);
});
