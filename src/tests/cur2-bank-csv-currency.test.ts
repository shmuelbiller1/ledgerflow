/**
 * CUR-2: a bank CSV is read in the statement currency's decimals, never as fixed cents. A yen file's "¥1,500" was
 * 150,000 (×100) and a dinar file's "12.345" was refused. Worked figures (hand-checked):
 *   USD  1,234.56   → 123456 cents
 *   JPY  1,500      → 1500 yen;    1500.5 refused (yen has no decimals)
 *   KWD  12.345     → 12345 fils;  12.3456 refused;  (1,234.500) → -1234500;  1,234 refused (1234 or 1.234?)
 *   USD  1.234,56   → 123456 (European style unchanged)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bankCsvAmountMinor, mapBankCsvRows } from '../lib/bankCsvRows';

test('USD keeps two decimals, in both separator styles', () => {
  assert.equal(bankCsvAmountMinor('1,234.56', 2), 123456);
  assert.equal(bankCsvAmountMinor('1.234,56', 2), 123456);
  assert.equal(bankCsvAmountMinor('12.345', 2), null, 'three decimals in a two-decimal currency is refused, not rounded');
});

test('yen has no decimals: ¥1,500 is 1500, not 150000', () => {
  assert.equal(bankCsvAmountMinor('¥1,500', 0), 1500);
  assert.equal(bankCsvAmountMinor('1500', 0), 1500);
  assert.equal(bankCsvAmountMinor('-¥2,000', 0), -2000);
  assert.equal(bankCsvAmountMinor('1500.5', 0), null);
  assert.equal(bankCsvAmountMinor('1500,5', 0), null);
});

test('dinars have three decimals; what could be read two ways is refused', () => {
  assert.equal(bankCsvAmountMinor('12.345', 3), 12345);
  assert.equal(bankCsvAmountMinor('12.3', 3), 12300);
  assert.equal(bankCsvAmountMinor('12.3456', 3), null);
  assert.equal(bankCsvAmountMinor('(1,234.500)', 3), -1234500);
  assert.equal(bankCsvAmountMinor('1.234,500', 3), 1234500);
  assert.equal(bankCsvAmountMinor('1,234', 3), null, '1234 or 1.234: refused rather than guessed');
  assert.equal(bankCsvAmountMinor('12,345,678', 3), 12345678000, 'two groups can only be thousands');
});

test('the mapped file uses the books currency, and refuses a file when no currency is set', () => {
  const rows = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Coffee', '¥1,500'], ['2026-11-03', 'Refund', '-300']];
  const mapping = { date: 0, description: 1, amount: 2, debit: -1, credit: -1 };
  assert.deepEqual(mapBankCsvRows(rows, mapping, 'JPY').map(r => r.amountCents), [1500, -300]);
  assert.throws(() => mapBankCsvRows(rows, mapping, ''), /no currency set/);
  const kwd = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Rent', '12.3456']];
  assert.throws(() => mapBankCsvRows(kwd, mapping, 'KWD'), /at most 3 decimals/);
});
