/**
 * CUR-3 (Codex on #1093): the generated exchange-difference line had no labels, so a gain/loss account with a
 * refusing required-label rule made the whole save fail. The line now takes the labels every source line agrees on
 * (or the ones the person chose in the review panel), and the same rule that refused it before accepts it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { includeExchangeDifference, previewExchangeDifference, sharedExchangeLabels } from '../lib/exchangeDifferenceDraft';
import { refusedLabels } from '../lib/requiredLabels';
import type { DimensionDefinition } from '../types';
import { makeChartAccount, makeTransaction } from './fixtures';

const fx = makeChartAccount({ id: 'fx', name: 'Realized exchange differences', type: 'income' });
// a Property label the server requires on the gain/loss account, refusing an entry typed without it
const dimensions = [{ id: 'property', name: 'Property', requiredOn: { accountIds: ['fx'], since: '2026-01-01', refuse: true } }] as unknown as DimensionDefinition[];
const entry = (lines: ReturnType<typeof includeExchangeDifference>) =>
  makeTransaction({ date: '2026-11-15', currency: 'USD', originalCurrency: 'EUR', exchangeRate: 1.08, lines });

test('without labels the gain/loss line is refused by a required Property rule (what failed before)', () => {
  const source = [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1 }];
  const lines = includeExchangeDifference(previewExchangeDifference(source, 'EUR', 'USD', 1.08)!, fx);
  assert.equal(refusedLabels(entry(lines), dimensions).map(m => m.dimensionName).join(), 'Property');
});

test('the labels every source line shares go on the line, and the entry is accepted', () => {
  const source = [
    { accountId: 'bank', amountCents: 10000, exchangeRate: 1.08, dimensions: { property: 'homes/maui', region: 'west' }, project: 'p1' },
    { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1, dimensions: { property: 'homes/maui', region: 'east' }, project: 'p1' },
  ];
  const preview = previewExchangeDifference(source, 'EUR', 'USD', 1.08)!;
  assert.deepEqual(sharedExchangeLabels(preview.lines), { project: 'p1', dimensions: { property: 'homes/maui' } }, 'region differs, so it is left for the person');
  const lines = includeExchangeDifference(preview, fx);
  assert.deepEqual(lines[2].dimensions, { property: 'homes/maui' });
  assert.equal(lines[2].project, 'p1');
  assert.deepEqual(refusedLabels(entry(lines), dimensions), []);
  assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0, 'the labels change nothing about the amounts');
});

test('labels the person chose are used, and only label fields are copied', () => {
  const source = [{ accountId: 'bank', amountCents: 10000, exchangeRate: 1.08 }, { accountId: 'ar', amountCents: -10000, exchangeRate: 1.1 }];
  const preview = previewExchangeDifference(source, 'EUR', 'USD', 1.08)!;
  const chosen = { dimensions: { property: 'homes/oahu' }, amountCents: 999, accountId: 'other' } as never;
  const lines = includeExchangeDifference(preview, fx, chosen);
  assert.deepEqual(lines[2].dimensions, { property: 'homes/oahu' });
  assert.equal(lines[2].accountId, 'fx');
  assert.equal(lines[2].amountCents, preview.differenceCents);
  assert.deepEqual(refusedLabels(entry(lines), dimensions), []);
});
