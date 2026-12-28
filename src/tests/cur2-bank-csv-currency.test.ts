/**
 * CUR-2: a bank CSV is read in the statement currency's decimals, never as fixed cents. A yen file's "¥1,500" was
 * 150,000 (×100) and a dinar file's "12.345" was refused. Worked figures (hand-checked):
 *   USD  1,234.56   → 123456 cents
 *   JPY  1,500      → 1500 yen;    1500.5 refused (yen has no decimals)
 *   KWD  (1,234.500) → -1234500;  12.3456 refused;  12.345 / 1,234 read by the file's style, refused when it has none
 *        (Codex on #1124: in a European-style file 12.345 is 12345 dinars, so it must never be guessed as 12.345)
 *   USD  1.234,56   → 123456 (European style unchanged)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bankCsvAmountMinor, bankCsvDecimalStyle, mapBankCsvRows } from '../areas/banking/domain/bankCsvRows';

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

test('dinars have three decimals; what could be read two ways follows the file, or is refused', () => {
  assert.equal(bankCsvAmountMinor('12.3', 3), 12300, 'one decimal can only be a decimal');
  assert.equal(bankCsvAmountMinor('12.3456', 3), null);
  assert.equal(bankCsvAmountMinor('(1,234.500)', 3), -1234500);
  assert.equal(bankCsvAmountMinor('1.234,500', 3), 1234500);
  assert.equal(bankCsvAmountMinor('12,345,678', 3), 12345678000, 'two groups can only be thousands');
  for (const ambiguous of ['12.345', '1,234', '1.234']) assert.equal(bankCsvAmountMinor(ambiguous, 3), null, `${ambiguous} alone is refused`);
  assert.equal(bankCsvAmountMinor('12.345', 3, 'dot'), 12345, 'a dot-decimal file: 12.345 dinars');
  assert.equal(bankCsvAmountMinor('12.345', 3, 'comma'), 12345000, 'a European file: 12,345 dinars');
  assert.equal(bankCsvAmountMinor('1,234', 3, 'dot'), 1234000);
  assert.equal(bankCsvAmountMinor('1,234', 3, 'comma'), 1234);
});

test('the file style is read from its unambiguous amounts', () => {
  assert.equal(bankCsvDecimalStyle(['12.345', '1,234.500']), 'dot');
  assert.equal(bankCsvDecimalStyle(['12.345', '7,5']), 'comma');
  assert.equal(bankCsvDecimalStyle(['12.345', '1.234']), null, 'no evidence');
  assert.equal(bankCsvDecimalStyle(['1,5', '2.5']), null, 'both styles: decide nothing');
  // Codex's case: a European-style dinar file whose 1.234 is 1,234 dinars imports 1,234,000 fils, not 1,234
  const rows = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Rent', '1.234'], ['2026-11-03', 'Fee', '2,5']];
  const mapping = { date: 0, description: 1, amount: 2, debit: -1, credit: -1 };
  assert.deepEqual(mapBankCsvRows(rows, mapping, 'KWD').map(r => r.amountCents), [1234000, 2500]);
  assert.throws(() => mapBankCsvRows([rows[0], rows[1]], mapping, 'KWD'), /could be read two ways/);
});

test('the mapped file uses the books currency, and refuses a file when no currency is set', () => {
  const rows = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Coffee', '¥1,500'], ['2026-11-03', 'Refund', '-300']];
  const mapping = { date: 0, description: 1, amount: 2, debit: -1, credit: -1 };
  assert.deepEqual(mapBankCsvRows(rows, mapping, 'JPY').map(r => r.amountCents), [1500, -300]);
  assert.throws(() => mapBankCsvRows(rows, mapping, ''), /no currency set/);
  const kwd = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Rent', '12.3456']];
  assert.throws(() => mapBankCsvRows(kwd, mapping, 'KWD'), /at most 3 decimals/);
});

test('four-decimal currencies resolve 1.234 / 1,234 the same way; long whole parts show the file style (Codex on #1124)', () => {
  assert.equal(bankCsvAmountMinor('1,234', 4), null, 'CLF: refused without a style');
  assert.equal(bankCsvAmountMinor('1,234', 4, 'comma'), 12340, 'a comma-decimal CLF file: 1.234');
  assert.equal(bankCsvAmountMinor('1,234', 4, 'dot'), 12340000, 'a dot-decimal CLF file: 1234');
  assert.equal(bankCsvDecimalStyle(['1234.567', '12.345']), 'dot');
  assert.equal(bankCsvDecimalStyle(['1234,567', '12,345']), 'comma');
  const rows = [['Date', 'Description', 'Amount'], ['2026-11-02', 'Rent', '1234.567'], ['2026-11-03', 'Fee', '12.345']];
  assert.deepEqual(mapBankCsvRows(rows, { date: 0, description: 1, amount: 2, debit: -1, credit: -1 }, 'KWD').map(r => r.amountCents), [1234567, 12345]);
});
