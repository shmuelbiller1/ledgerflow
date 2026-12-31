/**
 * Step 4 "Choose the chart of accounts": ready-made charts hold the common accounts a
 * business needs (Bank Fees and Owner Contributions/Draws), and a setup plan says in words
 * which common accounts are missing instead of leaving the person to notice later.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import { mergedTemplateAccounts } from '../lib/templateMerge';
import { missingCommonAccounts } from '../areas/setup/domain/chartGaps';
import SetupPlanView from '../components/onboarding/SetupPlanView';
import type { SetupPlan } from '../lib/setupPlan';

type Row = { code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' };
const accounts: Row[] = [
  { code: '1010', name: 'Operating Account', type: 'asset' },
  { code: '4000', name: 'Sales', type: 'revenue' },
  { code: '5000', name: 'Direct Costs', type: 'expense' },
];
const plan = (list: Row[]): SetupPlan => ({
  business: { currency: 'USD' }, labels: [], accounts: list, oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [],
} as unknown as SetupPlan);

describe('Common accounts in the chart', () => {
  beforeEach(() => stubFetchWithBodies(200, {}));
  afterEach(() => cleanup());

  test('every ready-made chart holds Bank Fees and Owner Contributions/Draws, once, with its own code', () => {
    for (const [id, template] of Object.entries(BUSINESS_TEMPLATES)) {
      const codes = template.accounts.map(a => a.code);
      assert.equal(new Set(codes).size, codes.length, `${id}: every account number is used once`);
      assert.deepEqual(missingCommonAccounts(template.accounts), [], `${id} is not missing a common account`);
      const merged = mergedTemplateAccounts([id]);
      assert.deepEqual(missingCommonAccounts(merged), [], `${id}: merging keeps the common accounts`);
    }
    const retail = BUSINESS_TEMPLATES.retail.accounts;
    assert.ok(retail.some(a => a.type === 'expense' && /bank fees/i.test(a.name!)));
    assert.ok(retail.some(a => a.type === 'equity' && /owner contributions\/draws/i.test(a.name!)));
  });

  test('a chart that calls them by another common name is not flagged', () => {
    assert.deepEqual(missingCommonAccounts(accounts), ['bankFees', 'ownerDraws']);
    assert.deepEqual(missingCommonAccounts([
      ...accounts,
      { code: '6700', name: 'Bank Charges', type: 'expense' },
      { code: '3300', name: "Owner's Draws", type: 'equity' },
    ]), []);
  });

  test('the plan review says which common accounts are missing, and says nothing when they are there', () => {
    render(<SetupPlanView plan={plan(accounts)} language="en" currency="USD" answers={{}} onAnswer={() => {}} />);
    assert.ok(screen.getByText(/Common accounts not in this plan: Bank Fees, Owner Contributions\/Draws\./));
    cleanup();
    render(<SetupPlanView plan={plan([
      ...accounts,
      { code: '6800', name: 'Bank Fees', type: 'expense' },
      { code: '3300', name: 'Owner Contributions/Draws', type: 'equity' },
    ])} language="en" currency="USD" answers={{}} onAnswer={() => {}} />);
    assert.equal(screen.queryByText(/Common accounts not in this plan/), null);
  });
});
