import './helpers/dom';
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeCsvCell } from '../lib/csv';
import { formatCurrency, formatSignedAmount, parseAmountToCents } from '../lib/moneyFormat';

const SHOWN = { locale: 'en-US' };

describe('the sign of an amount stays in front on a right-to-left page', () => {
  afterEach(() => { document.documentElement.dir = 'ltr'; });

  for (const [currency, negative, positive] of [['USD', '-$12.00', '$12.00'], ['JPY', '-¥1,200', '¥1,200'], ['KWD', '-KWD\u00A01.200', 'KWD\u00A01.200']] as const) {
    test(`${currency}: a mark nobody sees, only on such a page and only where there is a sign`, () => {
      assert.equal(formatCurrency(-1200, currency, SHOWN), negative);
      document.documentElement.dir = 'rtl';
      assert.equal(formatCurrency(-1200, currency, SHOWN), `\u200E${negative}`);
      assert.equal(formatCurrency(1200, currency, SHOWN), positive);
      assert.equal(formatSignedAmount(1200, 'in', currency, SHOWN), `\u200E+${positive}`);
      assert.equal(parseAmountToCents(formatCurrency(-1200, currency, SHOWN), { currency }), -1200, 'copied back, it is the same amount');
    });
  }

  test('a file never gets the mark, and it cannot hide a formula', () => {
    document.documentElement.dir = 'rtl';
    assert.equal(sanitizeCsvCell(`$6.00 / ${formatCurrency(-600, 'USD', SHOWN)}`), '"$6.00 / -$6.00"');
    assert.equal(sanitizeCsvCell('\u200E-1+cmd'), sanitizeCsvCell('-1+cmd'));
    assert.equal(sanitizeCsvCell('\u200Ename'), '"\u200Ename"');
  });
});
