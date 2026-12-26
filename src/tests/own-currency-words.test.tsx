/** Words and examples name the books' own currency, never a fixed dollar. */
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import './helpers/dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { currencyName, typedAmountText } from '../lib/currencySign';
import { parseNaturalLanguageEntry } from '../lib/algorithms/nl-parser';
import { INTEREST_RATE_SENSITIVITY_ALGO } from '../lib/algorithms/interest-rate-sensitivity';
import { IntentResolver } from '../lib/intentResolver';
import { viewName } from '../lib/savedViewWords';
import FinancialCalculatorView from '../components/intelligence/FinancialCalculatorView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useSavedViewsStore } from '../stores/useSavedViewsStore';

afterEach(cleanup);

describe('How a currency is written', () => {
  test('the sign only where it names that currency; else the code', () => {
    assert.deepEqual(['USD', 'CAD', 'EUR', 'ILS', 'JPY', 'CNY', 'MXN', 'KWD'].map(currencyName), ['$', '$', '€', '₪', '¥', 'CNY', 'MXN', 'KWD']);
    assert.equal(typedAmountText(1500, 'USD'), '$1,500');
    assert.equal(typedAmountText(-20, 'EUR'), '-€20');
    assert.equal(typedAmountText(40, 'KWD'), '40 KWD');
    assert.equal(typedAmountText(1.2346, 'KWD'), '1.235 KWD');
    assert.equal(typedAmountText(1234.6, 'JPY'), '¥1,235');
  });

  test('every example amount is read back as that amount', () => {
    for (const [currency, minor] of [['USD', 150000], ['EUR', 150000], ['JPY', 1500], ['KWD', 1500000], ['MXN', 150000], ['CNY', 150000]] as const) {
      const read = parseNaturalLanguageEntry(`earned ${typedAmountText(1500, currency)} client retainer check today`, currency);
      assert.equal(read.type, 'transaction', currency);
      assert.equal(read.amountCents, minor, currency);
      const search = IntentResolver.resolve(`Transactions > ${typedAmountText(5000, currency)} in Q3`, [], [], currency);
      assert.equal(search.minAmountCents, Math.round(minor / 1500 * 5000), currency);
    }
  });

  test('no label or sentence outside prices and United States rules carries a fixed dollar amount', () => {
    // admin and plans: the program's own prices; tax words and the 1099 and Texas tables: rules written in dollars
    const dollarFiles = new Set(['admin.json', 'app-shared.json', 'tax-words.json']);
    const dollarRows = new Set(['r.box-2-royalties-10-box-10-attorney-600-otherwise', 'r.a-199-texas-sales-tax-year-four-quarters', 'r.a-106-us-1099-reporting-thresholds-by-year',
      'guestCountrySamplePicker.signOutBrowseAsGuest', 'compliance1099.reportingThreshold', 'nlParser.parsesNaturalSentencesLikePaid', 'receiptCapture.linesShop15092026', 'receiptCapture.positionalRulesNoVisionModel', 'receiptCapture.aloneAmbiguousReceiptSaysUsed']);
    const found: string[] = [];
    for (const language of ['en', 'he', 'es']) {
      for (const file of readdirSync(`src/locales/${language}`).filter(f => f.endsWith('.json') && !dollarFiles.has(f))) {
        const rows = JSON.parse(readFileSync(`src/locales/${language}/${file}`, 'utf8')) as Record<string, string>;
        for (const [key, text] of Object.entries(rows)) {
          if (/\$[\d{) ]|\d ?\$/.test(text) && !dollarRows.has(key)) found.push(`${language}/${file} ${key}: ${text}`);
        }
      }
    }
    assert.deepEqual(found, []);
  });
});

describe('Searching by an amount', () => {
  const least = (text: string, currency = 'USD') => IntentResolver.resolve(text, [], [], currency).minAmountCents;
  test('the size belongs to its own number', () => {
    assert.equal(least('mileage over 100'), 10000, '"mil" in a word is not a million');
    assert.equal(least('grand hotel over 200'), 20000);
    assert.equal(least('over 5k'), 500000);
    assert.equal(least('over 2.5k', 'JPY'), 2500);
    assert.equal(least('above 2 million'), 200000000);
    assert.equal(least('over 5kg'), 500);
    assert.equal(least('over US$100'), 10000);
    assert.equal(least('more than c$2k', 'CAD'), 200000);
    const between = (text: string) => { const r = IntentResolver.resolve(text, [], [], 'USD'); return [r.minAmountCents, r.maxAmountCents]; };
    assert.deepEqual(between('between 5 and 10k'), [500000, 1000000]);
    assert.deepEqual(between('between $500 and $2k'), [50000, 200000]);
  });
});

test('the interest-rate chart shows whole yen and three-decimal dinars, not hundredths', () => {
  for (const [currency, minor] of [['USD', 100000], ['JPY', 1000], ['KWD', 1000000]] as const) {
    const result = INTEREST_RATE_SENSITIVITY_ALGO.compute(
      { accounts: [{ id: 'a', name: 'Checking', type: 'asset', category: 'Bank', balanceCents: minor }], transactions: [], reportingCurrency: currency } as never, { rateShockBps: 100 });
    const chart = result.charts?.[0].data as Array<{ Balance: number }>;
    assert.equal(chart[0].Balance, 1000, currency);
  }
});

test('the calculators show the currency of the books, and follow it', () => {
  setComponentWorkspace('owner');
  const inBooks = (currency: string) => act(() => useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, currency })) })));
  inBooks('KWD');
  render(<FinancialCalculatorView type="roas" />);
  fireEvent.change(screen.getByLabelText('Total Ad Spend (KWD)'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Attributable Ad Revenue (KWD)'), { target: { value: '450' } });
  assert.ok(screen.getByText('For every 100 KWD spent on ads, 450 KWD revenue is generated'));
  inBooks('JPY');
  fireEvent.change(screen.getByLabelText('Total Ad Spend (¥)'), { target: { value: '200' } });
  assert.ok(screen.getByText('For every ¥100 spent on ads, ¥225 revenue is generated'), 'yen have no part of one to show 2.25 in');
  inBooks('EUR');
  assert.ok(screen.getByLabelText('Total Ad Spend (€)'));
});

test('a ready-made view saved with a dollar amount in its name loses it; a name a person typed stays', () => {
  const stored = useSavedViewsStore.getState().views.map(v => v.id === 'view-high-revenue' ? { ...v, name: 'High-Value Revenue (> $1,000)' } : v);
  localStorage.setItem('lf_saved_views_v2_ws-names', JSON.stringify([...stored, { ...stored[0], id: 'mine', name: 'Over $900' }]));
  useSavedViewsStore.getState().loadViewsForWorkspace('ws-names');
  const names = new Map(useSavedViewsStore.getState().views.map(v => [v.id, viewName(v)]));
  assert.equal(names.get('view-high-revenue'), 'High-Value Revenue');
  assert.equal(names.get('mine'), 'Over $900');
});
