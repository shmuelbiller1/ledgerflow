import test from 'node:test';
import assert from 'node:assert/strict';
import { previewExchangeDifference, includeExchangeDifference } from '../lib/exchangeDifferenceDraft';
import { settleHomeCurrency, lineAmount } from '../lib/txFilters';
import { DoubleEntryValidator } from '../kernel/validation/DoubleEntryValidator';
import { TransactionSchema } from '../schemas';
import { makeChartAccount, makeTransaction } from './fixtures';

for (const [homeCurrency, expected, difference] of [
  ['USD', [10800, -11000], 200], ['JPY', [108, -110], 2], ['KWD', [108000, -110000], 2000],
] as const) {
  test(`${homeCurrency}: reviewed mixed-rate draft balances in home units without changing source legs`, () => {
    const source = [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1 }];
    const original = structuredClone(source);
    const preview = previewExchangeDifference(source, 'EUR', homeCurrency, 1.08)!;
    assert.ok(preview); assert.equal(preview.differenceCents, difference);
    assert.deepEqual(preview.lines.map(line => line.amountCents), expected);
    const lines = includeExchangeDifference(preview, makeChartAccount({ id: 'fx', name: 'Realized exchange differences', type: 'income' }));
    const entry = makeTransaction({ currency: homeCurrency, originalCurrency: 'EUR', exchangeRate: 1.08, lines, metadata: { exchangeDifference: { sourceLines: preview.sourceLines } } });
    assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
    assert.equal(lines.reduce((sum, line) => sum + lineAmount(line, entry, homeCurrency), 0), 0);
    const parsed = TransactionSchema.parse(entry);
    assert.deepEqual(parsed.metadata?.exchangeDifference, entry.metadata?.exchangeDifference, 'source provenance survives the write schema');
    assert.doesNotThrow(() => DoubleEntryValidator.validateJournalEntry(entry));
    assert.doesNotThrow(() => settleHomeCurrency(entry, homeCurrency));
    assert.deepEqual(source, original);
    assert.deepEqual(preview.sourceLines[0], { accountId: 'bank', currency: 'EUR', amountCents: 10000, exchangeRate: 1.08 });
    assert.equal(lines[2].accountId, 'fx');
    const reverse = previewExchangeDifference(source.map(line => ({ ...line, amountCents: -line.amountCents })), 'EUR', homeCurrency, 1.08)!;
    assert.equal(reverse.differenceCents, -difference);
  });
}

test('draft assistance never repairs source imbalance, single-rate rounding, invalid rates, or explicit home amounts', () => {
  const source = [{ accountId: 'a', amountCents: 100, exchangeRate: 1.08 }, { accountId: 'b', amountCents: -100, exchangeRate: 1.1 }];
  assert.equal(previewExchangeDifference(source, 'USD', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference([], 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference([...source, { accountId: 'home', amountCents: 0, exchangeRate: 1 }], 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference([{ ...source[0], amountCents: 99 }, source[1]], 'EUR', 'USD', 1.08), null);
  for (const rate of [NaN, Infinity, 0, -1]) assert.equal(previewExchangeDifference([{ ...source[0], exchangeRate: rate }, source[1]], 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference(source.map(line => ({ ...line, exchangeRate: 1.08 })), 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference([{ ...source[0], baseAmountCents: 108 }, source[1]], 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference(source.map(line => ({ ...line, baseAmountCents: line.amountCents })), 'EUR', 'USD', 1.08), null);
  const preview = previewExchangeDifference(source, 'EUR', 'USD', 1.08)!;
  assert.throws(() => includeExchangeDifference(preview, makeChartAccount({ type: 'asset' })), /active income or expense/);
  assert.throws(() => includeExchangeDifference(preview, makeChartAccount({ type: 'income', isArchived: true })), /active income or expense/);
  // The posting gate is unchanged: unapproved mixed-rate lines still cannot pass.
  assert.throws(() => settleHomeCurrency(makeTransaction({ currency: 'EUR', lines: source }), 'USD'), /exchange-difference/);
});


for (const [currency, rateA, rateB, expected, difference] of [
  ['JPY', 0.0067, 0.0068, [670000, -680000], 10000],
  ['KWD', 3.25, 3.3, [325000, -330000], 5000],
] as const) {
  test(`${currency} source amounts also convert at the source minor-unit exponent`, () => {
    const preview = previewExchangeDifference([
      { accountId: 'bank', amountCents: 1000000, exchangeRate: rateA },
      { accountId: 'ar', amountCents: -1000000, exchangeRate: rateB },
    ], currency, 'USD', rateA)!;
    assert.ok(preview); assert.deepEqual(preview.lines.map(line => line.amountCents), expected);
    assert.equal(preview.differenceCents, difference);
    assert.throws(() => includeExchangeDifference(preview, makeChartAccount({ type: 'income', currency: 'KWD' })), /active income or expense/);
  });
}

test('draft assistance refuses invalid precision, unsafe home values, and entries with no room for the extra leg', () => {
  const pair = [{ accountId: 'a', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'b', amountCents: -10000, exchangeRate: 1.1 }];
  assert.equal(previewExchangeDifference(pair, '', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference(pair, 'EUR', 'INVALID', 1.08), null);
  assert.equal(previewExchangeDifference(pair.map(line => ({ ...line, amountCents: line.amountCents + 0.5 })), 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference(pair.map(line => ({ ...line, amountCents: Math.sign(line.amountCents) * Number.MAX_SAFE_INTEGER })), 'EUR', 'USD', 1.08), null);
  assert.equal(previewExchangeDifference(Array.from({ length: 50 }, () => pair).flat(), 'EUR', 'USD', 1.08), null);
  const atLimit = previewExchangeDifference(Array.from({ length: 49 }, () => pair).flat(), 'EUR', 'USD', 1.08)!;
  assert.ok(atLimit);
  assert.equal(includeExchangeDifference(atLimit, makeChartAccount({ type: 'expense' })).length, 99);
});
