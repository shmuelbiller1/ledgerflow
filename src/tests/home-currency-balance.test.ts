import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAbsoluteTotal, lineAmount, settleHomeCurrency } from '../lib/txFilters';
import { checkLedgerEntry } from '../server/services/ledgerDoor';
import type { Transaction } from '../types';

// BUG-07: an entry in a foreign currency balances in the home currency too.
const sumHome = (t: Transaction) => t.lines.reduce((s, l) => s + lineAmount(l, t, 'USD'), 0);

test('rounding at one rate: the cent goes to the largest line and the entry balances at home', () => {
  const t = { lines: [{ accountId: 'a', amountCents: 33, exchangeRate: 1.015 }, { accountId: 'b', amountCents: 33, exchangeRate: 1.015 }, { accountId: 'c', amountCents: -66, exchangeRate: 1.015 }] } as Transaction;
  assert.notEqual(t.lines.reduce((s, l) => s + Math.round(l.amountCents * 1.015), 0), 0, 'converted line by line, it does not balance');
  settleHomeCurrency(t, 'USD');
  assert.equal(sumHome(t), 0);
  assert.ok(t.lines.every(l => Number.isInteger(l.baseAmountCents)));
});

test('INT-5: two rates even a cent apart are refused — the gap is an exchange difference, not rounding', () => {
  const t = { lines: [{ accountId: 'a', amountCents: 100, exchangeRate: 1.083 }, { accountId: 'b', amountCents: -100, exchangeRate: 1.087 }] } as Transaction;
  assert.throws(() => settleHomeCurrency(t, 'USD'), /exchange-difference/);
});

test('INT-5: different rates that balance through an exchange gain line are accepted unchanged', () => {
  // invoice 100 EUR at 1.08 settled at 1.10: bank +110.00, receivable -108.00, FX gain -2.00 (home)
  const home = { lines: [{ accountId: 'bank', amountCents: 11000 }, { accountId: 'ar', amountCents: -10800 }, { accountId: 'fx', amountCents: -200 }] } as Transaction;
  settleHomeCurrency(home, 'USD');
  assert.equal(sumHome(home), 0);
});

test('INT-5: opposite signs, several lines, one rate — fractional cents settled on one line, within a cent per line', () => {
  const lines = [333, 333, 334, -250, -750].map((c, i) => ({ accountId: `x${i}`, amountCents: c, exchangeRate: 3.6729 }));
  const t = { lines } as Transaction;
  settleHomeCurrency(t, 'USD');
  assert.equal(sumHome(t), 0);
  t.lines.forEach(l => assert.ok(Math.abs(lineAmount(l, t, 'USD') - l.amountCents * 3.6729) <= t.lines.length));
});

test('INT-5: a reversal (all signs flipped) settles to the exact mirror', () => {
  const make = (sign: number) => ({ lines: [33, 33, -66].map((c, i) => ({ accountId: `r${i}`, amountCents: sign * c, exchangeRate: 1.015 })) }) as Transaction;
  const a = make(1), b = make(-1);
  settleHomeCurrency(a, 'USD'); settleHomeCurrency(b, 'USD');
  assert.equal(sumHome(a), 0); assert.equal(sumHome(b), 0);
  assert.equal(a.lines.reduce((s, l) => s + Math.abs(lineAmount(l, a, 'USD')), 0), b.lines.reduce((s, l) => s + Math.abs(lineAmount(l, b, 'USD')), 0));
});

test('different rates far apart are refused: post an exchange difference instead', () => {
  const t = { lines: [{ accountId: 'a', amountCents: 100000, exchangeRate: 1.08 }, { accountId: 'b', amountCents: -100000, exchangeRate: 1.10 }] } as Transaction;
  assert.throws(() => settleHomeCurrency(t, 'USD'), /exchange-difference/);
});

test('home-currency entries are untouched', () => {
  const t = { lines: [{ accountId: 'a', amountCents: 100 }, { accountId: 'b', amountCents: -100 }] } as Transaction;
  settleHomeCurrency(t, 'USD');
  assert.ok(t.lines.every(l => l.baseAmountCents === undefined));
});


// Regression for #673: already-home-currency journal lines must never be converted again.
// For 101+101-102-100 @ 1.65, multiplying each rounded line yields a 1-cent residual;
// the old settleHomeCurrency then rewrote supplied home amounts, corrupting reports.
test('four-line FX journal preserves explicit home cents and posted total through server ledger checks', () => {
  const tx = {
    id: 'fx-four-lines',
    workspaceId: 'ws-fx',
    currency: 'USD',
    originalCurrency: 'EUR',
    exchangeRate: 1.65,
    totalAmountCents: 202,
    status: 'completed',
    lines: [
      { accountId: 'a', amountCents: 101, baseAmountCents: 101 },
      { accountId: 'b', amountCents: 101, baseAmountCents: 101 },
      { accountId: 'c', amountCents: -102, baseAmountCents: -102 },
      { accountId: 'd', amountCents: -100, baseAmountCents: -100 },
    ],
  } as Transaction;
  assert.equal(tx.lines.reduce((sum, l) => sum + Math.round(l.amountCents * 1.65), 0), 1, 'the old settlement path would rewrite these lines');
  const original = structuredClone(tx.lines);
  settleHomeCurrency(tx, 'USD');
  assert.deepEqual(tx.lines, original, 'keep the supplied home-currency figures');
  assert.equal(getAbsoluteTotal(tx, 'USD'), 202);
  assert.doesNotThrow(() => checkLedgerEntry(tx as unknown as Record<string, unknown>, 'USD'));
});

test('explicit but unbalanced home-currency lines are rejected instead of silently repaired', () => {
  const tx = {
    exchangeRate: 1.65,
    lines: [
      { accountId: 'a', amountCents: 100, baseAmountCents: 101 },
      { accountId: 'b', amountCents: -100, baseAmountCents: -100 },
    ],
  } as Transaction;
  assert.throws(() => settleHomeCurrency(tx, 'USD'), /explicit home-currency lines do not balance/);
});

test('partially supplied home-currency lines are rejected instead of mixing raw and settled amounts', () => {
  const tx = {
    exchangeRate: 1.65,
    lines: [
      { accountId: 'a', amountCents: 100, baseAmountCents: 165 },
      { accountId: 'b', amountCents: -100 },
    ],
  } as Transaction;
  assert.throws(() => settleHomeCurrency(tx, 'USD'), /present on every line or none/);
});

test('a yen journal into dollar books converts minor units by the digits too (¥1,000,000 at 0.0067 = $6,700.00)', () => {
  const t = { currency: 'JPY', exchangeRate: 0.0067, lines: [
    { accountId: 'bank', amountCents: 1_000_000 },
    { accountId: 'sales', amountCents: -1_000_000 },
  ] } as unknown as Parameters<typeof settleHomeCurrency>[0];
  settleHomeCurrency(t, 'USD');
  assert.deepEqual(t.lines!.map(l => l.baseAmountCents), [670_000, -670_000], 'written even though the lines balance');
});

test('a dinar journal (3 decimals) into dollar books: KWD 1,000.000 at 3.25 = $3,250.00', () => {
  const t = { currency: 'KWD', exchangeRate: 3.25, lines: [
    { accountId: 'bank', amountCents: 1_000_000 },
    { accountId: 'sales', amountCents: -1_000_000 },
  ] } as unknown as Parameters<typeof settleHomeCurrency>[0];
  settleHomeCurrency(t, 'USD');
  assert.deepEqual(t.lines!.map(l => l.baseAmountCents), [325_000, -325_000]);
});

test('same decimals (EUR into USD) behave exactly as before: balanced lines get no home amounts', () => {
  const t = { currency: 'EUR', exchangeRate: 1.1, lines: [
    { accountId: 'bank', amountCents: 10_000 },
    { accountId: 'sales', amountCents: -10_000 },
  ] } as unknown as Parameters<typeof settleHomeCurrency>[0];
  settleHomeCurrency(t, 'USD');
  assert.deepEqual(t.lines!.map(l => l.baseAmountCents), [undefined, undefined]);
});

test('books with no currency are USD: a yen journal still converts by the digits', () => {
  const t = { currency: 'JPY', exchangeRate: 0.0067, lines: [
    { accountId: 'bank', amountCents: 1_000_000 },
    { accountId: 'sales', amountCents: -1_000_000 },
  ] } as unknown as Parameters<typeof settleHomeCurrency>[0];
  settleHomeCurrency(t, undefined);
  assert.deepEqual(t.lines!.map(l => l.baseAmountCents), [670_000, -670_000]);
});

// LB-13: a reader that is not told the books' currency assumes two decimals; in yen or dinar books it never has to guess
test('books without two decimals keep the home amount of every foreign entry, so no reader is off by 100', () => {
  const entry = (currency: string, exchangeRate: number, home: string) => {
    const t = { id: 't', date: '2026-12-01', currency, exchangeRate, lines: [{ accountId: 'bank', amountCents: 10_000 }, { accountId: 'sales', amountCents: -10_000 }] } as unknown as Transaction;
    settleHomeCurrency(t, home);
    return t;
  };
  const yen = entry('KRW', 0.11, 'JPY');
  assert.deepEqual(yen.lines.map(l => l.baseAmountCents), [1_100, -1_100]);
  assert.equal(lineAmount(yen.lines[0], yen, undefined), 1_100);
  const dinar = entry('BHD', 0.81, 'KWD');
  assert.equal(lineAmount(dinar.lines[0], dinar, undefined), 8_100);
  const same = entry('JPY', 1, 'JPY');
  assert.equal(same.lines[0].baseAmountCents, undefined, 'an entry in the books\' own currency is untouched');
});

test('exactly half a cent rounds away from zero on both sides, so an entry keeps no cent less than its payment', () => {
  const home = (currency: string, exchangeRate: number, amounts: number[]) => {
    const t = { currency, exchangeRate, lines: amounts.map((amountCents, i) => ({ accountId: `a${i}`, amountCents })) } as unknown as Transaction;
    settleHomeCurrency(t, 'USD');
    return t.lines.map(l => lineAmount(l, t, 'USD'));
  };
  assert.deepEqual(home('EUR', 1.1, [5, -5]), [6, -6]); // 0.055
  assert.deepEqual(home('JPY', 0.00646, [110_750, -110_750]), [71_545, -71_545]); // 715.445
  assert.deepEqual(home('EUR', 1.1, [10, -5, -5]), [12, -6, -6]); // 0.11 against twice 0.055: the cent goes to the largest line
});
