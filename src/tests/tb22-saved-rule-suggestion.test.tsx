/** TB-22 (2): a saved rule for a supplier suggests that supplier's account on a matching statement line. */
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

test('a saved supplier rule gives a suggestion on a matching line in the import review', async () => {
  setComponentWorkspace('owner', 'USD');
  stubFetch(200, {});
  const accounts = [{ id: 'office', name: 'Office Supplies', code: '6000', type: 'expense' }] as unknown as ChartAccount[];
  const rules = [{
    id: 'r-acme', uid: 'u', name: 'Acme supplies', priority: 10, confidence: 1, isHardened: true, isActive: true, createdAt: '2026-10-01',
    condition: { descriptionContains: 'acme supplies' },
    action: { targetAccountId: 'office' },
  }] as unknown as AutoRule[];
  render(<StatementImporter isOpen onClose={() => {}} onImport={() => {}} existingTransactions={[]} businessContext="" accounts={accounts} autoRules={rules} patternCache={{}} />);
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  const csv = 'Date,Description,Amount\n2026-10-02,ACME SUPPLIES LTD,-125.00\n';
  await act(async () => { fireEvent.change(input, { target: { files: [{ name: 'october.csv', type: 'text/csv', text: async () => csv }] } }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review and continue' })); });
  assert.ok(await screen.findByText('ACME SUPPLIES LTD'));
  assert.match(screen.getByText(/Rule Memory/).textContent || '', /Office Supplies/);
});
