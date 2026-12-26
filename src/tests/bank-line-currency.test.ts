/**
 * AF-001 money maths only: the parts of a bank-line split are brought to the line's currency before
 * they are summed and compared with the line's own amount. No database or screen is used here.
 *
 * Worked figures:
 * - USD books, EUR line -10.00 (1000 EUR cents), day rate 1.25 USD per EUR:
 *   USD 6.25 + USD 6.25 = 625 + 625 cents -> 500 + 500 EUR cents = 1000 EUR cents -> accepted.
 * - USD books, JPY line -10,000 yen (10000 JPY minor units), day rate 0.01 USD per JPY:
 *   USD 40.00 + USD 60.00 = 4000 + 6000 cents -> 4000 + 6000 yen = 10000 yen -> accepted.
 * - Off by one smallest unit: USD 6.24 + USD 6.25 -> 499 + 500 = 999 EUR cents -> refused.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBankLineParts, missingRateMessage } from '../areas/accounting/domain/bankLineCurrency';

test('same currency: the parts are summed in that currency with no rate needed', () => {
  const checked = checkBankLineParts({
    line: { amountCents: -10000, currency: 'USD' },
    parts: [
      { amountCents: 6000, currency: 'USD' },
      { amountCents: 4000, currency: 'USD' },
    ],
    booksCurrency: 'USD',
  });
  assert.deepEqual(checked, { ok: true, lineCurrency: 'USD', lineCents: 10000, totalLineCents: 10000, partsLineCents: [6000, 4000] });
});

test('foreign currency with a known rate: every part is converted to the line currency before summing', () => {
  const euro = checkBankLineParts({
    line: { amountCents: -1000, currency: 'EUR' },
    parts: [
      { amountCents: 625, currency: 'USD' },
      { amountCents: 625, currency: 'USD' },
    ],
    booksCurrency: 'USD',
    lineDayRate: 1.25,
    date: '2026-10-20',
  });
  assert.deepEqual(euro, { ok: true, lineCurrency: 'EUR', lineCents: 1000, totalLineCents: 1000, partsLineCents: [500, 500] });

  // zero-decimal currency: whole yen in the line, US cents in the parts
  const yen = checkBankLineParts({
    line: { amountCents: -10000, currency: 'JPY' },
    parts: [
      { amountCents: 4000, currency: 'USD' },
      { amountCents: 6000, currency: 'USD' },
    ],
    booksCurrency: 'USD',
    lineDayRate: 0.01,
    date: '2026-10-20',
  });
  assert.deepEqual(yen, { ok: true, lineCurrency: 'JPY', lineCents: 10000, totalLineCents: 10000, partsLineCents: [4000, 6000] });
});

test('foreign currency with a missing rate: refused, and the message names the missing rate', () => {
  const checked = checkBankLineParts({
    line: { amountCents: -1000, currency: 'EUR' },
    parts: [{ amountCents: 1250, currency: 'USD' }],
    booksCurrency: 'USD',
    date: '2026-10-20',
  });
  assert.equal(checked.ok, false);
  if (checked.ok) return;
  assert.equal(checked.code, 'MISSING_RATE');
  assert.equal(checked.from, 'EUR');
  assert.equal(checked.to, 'USD');
  assert.equal(checked.message, missingRateMessage('EUR', 'USD', '2026-10-20'));
  assert.match(checked.message, /exchange rate of EUR to USD on 2026-10-20 is missing/);
});

test('a split off by one smallest unit in the line currency is still refused', () => {
  const under = checkBankLineParts({
    line: { amountCents: -1000, currency: 'EUR' },
    parts: [
      { amountCents: 624, currency: 'USD' },
      { amountCents: 625, currency: 'USD' },
    ],
    booksCurrency: 'USD',
    lineDayRate: 1.25,
    date: '2026-10-20',
  });
  assert.deepEqual(under, { ok: false, code: 'AMOUNT_MISMATCH', lineCurrency: 'EUR', lineCents: 1000, totalLineCents: 999 });

  const over = checkBankLineParts({
    line: { amountCents: -1000, currency: 'EUR' },
    parts: [
      { amountCents: 626, currency: 'USD' },
      { amountCents: 625, currency: 'USD' },
    ],
    booksCurrency: 'USD',
    lineDayRate: 1.25,
    date: '2026-10-20',
  });
  assert.deepEqual(over, { ok: false, code: 'AMOUNT_MISMATCH', lineCurrency: 'EUR', lineCents: 1000, totalLineCents: 1001 });
});
