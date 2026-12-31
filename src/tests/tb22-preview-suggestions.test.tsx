/** TB-22 (3): saved rules suggest every matching line in a five-line import; a line with no rule gets no guessed account. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementImporter from '../components/ledger/StatementImporter';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { getSupabase } from '../lib/db/client';
import type { AutoRule, ChartAccount } from '../types';

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('five imported lines: every rule match gets its suggestion and an unmatched line stays open', async () => {
  setComponentWorkspace('owner', 'USD');
  stubFetch(200, {});
  const accounts = [
    { id: 'office', name: 'Office Supplies', code: '6000', type: 'expense' },
    { id: 'fuel', name: 'Fuel', code: '6100', type: 'expense' },
  ] as unknown as ChartAccount[];
  const rules = [
    { id: 'r-acme', uid: 'u', name: 'Acme supplies', priority: 10, confidence: 1, isHardened: true, isActive: true, createdAt: '2026-10-01', condition: { descriptionContains: 'acme supplies' }, action: { targetAccountId: 'office' } },
    { id: 'r-shell', uid: 'u', name: 'Shell fuel', priority: 10, confidence: 1, isHardened: true, isActive: true, createdAt: '2026-10-01', condition: { descriptionContains: 'shell' }, action: { targetAccountId: 'fuel' } },
    { id: 'r-depot', uid: 'u', name: 'Office depot', priority: 10, confidence: 1, isHardened: true, isActive: true, createdAt: '2026-10-01', condition: { descriptionContains: 'office depot' }, action: { targetAccountId: 'office' } },
  ] as unknown as AutoRule[];
  let saved: Array<{ description: string; suggestedAccount?: string }> = [];
  render(<StatementImporter isOpen onClose={() => {}} onImport={rows => { saved = rows; }} existingTransactions={[]} businessContext="" accounts={accounts} autoRules={rules} patternCache={{}} />);
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const csv = [
    'Date,Description,Amount',
    '2026-10-02,ACME SUPPLIES LTD,-125.00',
    '2026-10-03,SHELL OIL 42,-60.00',
    '2026-10-04,OFFICE DEPOT #9,-80.00',
    '2026-10-05,ACME SUPPLIES NORTH,-45.00',
    '2026-10-06,COFFEE SHOP,-5.00',
  ].join('\n');
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'october.csv', type: 'text/csv', text: async () => csv }] } }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review and continue' })); });
  await screen.findByText('COFFEE SHOP');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import 5 Entries' })); });
  assert.deepEqual(saved.map(row => row.suggestedAccount), ['Office Supplies', 'Fuel', 'Office Supplies', 'Office Supplies', undefined]);
});
