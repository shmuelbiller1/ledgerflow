// OPEN-157 (truth check 16 Dec): quick entry and the command palette read "$12,000" as $12.00, because the
// amount stopped at the first comma. The whole number, thousands separators included, is the amount, in
// the books' own currency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNaturalLanguageEntry } from '../lib/algorithms/nl-parser';

const cases: Array<[string, string, number, string]> = [
  ['paid $12,000 rent', 'USD', 1_200_000, 'rent'],
  ['paid $12,000.50 rent', 'USD', 1_200_050, 'rent'],
  ['paid 1,234,567 to Acme', 'USD', 123_456_700, 'Expense Event'],
  ['spent 12,000 rent', 'JPY', 12_000, 'rent'],
  ['spent 1,250.500 rent', 'KWD', 1_250_500, 'rent'],
  ['spent 12,50 lunch', 'EUR', 1_250, 'lunch'],
  ['spent 1.234,56 rent', 'EUR', 123_456, 'rent'],
  // unchanged: plain numbers, three-decimal books, two decimals kept for USD
  ['spent 5000 coffee', 'USD', 500_000, 'coffee'],
  ['spent 5000 coffee', 'JPY', 5_000, 'coffee'],
  ['spent 1.234 rent', 'KWD', 1_234, 'rent'],
  ['paid $45.678 lunch', 'USD', 4_567, 'lunch'],
  ['paid 50, coffee', 'USD', 5_000, 'coffee'],
];

for (const [text, currency, minor, description] of cases) {
  test(`quick entry: "${text}" in ${currency} is ${minor} minor units`, () => {
    const r = parseNaturalLanguageEntry(text, currency);
    assert.equal(r.type, 'transaction');
    assert.equal(r.amountCents, minor);
    assert.equal(r.description, description);
  });
}
