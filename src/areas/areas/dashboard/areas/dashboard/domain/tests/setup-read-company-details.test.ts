/**
 * Test-month step 3 (company details and settings): the setup read must say what the books already hold of the
 * company and its settings, in the setup plan's business shape, so the connected AI keeps it and asks the person
 * only for what is missing (src/design/test-month-gaps.md).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialDb } from './helpers/commandTestUtils';
import type { Firestore } from '../server/db/firestore';
import { readSetupState } from '../areas/setup/server/setupPlanSave';
import { setupPlanProblems, type SetupPlan } from '../lib/setupPlan';

const owner = 'owner-1';
const ws = 'ws-company-details';

test('the setup read returns the company details and settings the books already hold', async () => {
  const db = new SerialDb();
  db.seed(`workspaces/${ws}`, {
    id: ws, uid: owner, name: 'Tansy & Rye Bakery', currency: 'USD', businessType: 'retail', businessTypes: ['retail', 'hospitality'],
    timezone: 'America/New_York', fiscalYearStartMonth: 4, fiscalYearStartDay: 1,
    paymentTermDays: [15, 30], invoicePrefix: 'TRB-', defaultNotes: 'Thank you for your order',
    entityProfiles: { books: {
      legalName: 'Tansy & Rye Bakery LLC',
      address: { line1: '12 Harbour Gate', city: 'Portsmouth', country: 'US' },
      taxIds: [{ country: 'US', kind: 'tax', value: '12-3456789' }],
    } },
    taxProfiles: { books: {
      name: 'Tansy & Rye Bakery LLC', place: { country: 'US', state: 'NH' }, basis: 'accrual',
      registrations: [{ kind: 'sales_tax', number: 'NH-123', place: { country: 'US' } }],
    } },
    members: [owner], roles: { [owner]: 'owner' },
  });

  const state = await readSetupState(db as unknown as Firestore, ws);
  assert.deepEqual(state.business, {
    name: 'Tansy & Rye Bakery',
    legalName: 'Tansy & Rye Bakery LLC',
    currency: 'USD',
    country: 'US',
    timezone: 'America/New_York',
    businessType: 'retail',
    businessTypes: ['retail', 'hospitality'],
    accountingBasis: 'accrual',
    paymentTermDays: [15, 30],
    fiscalYearStartMonth: 4,
    invoiceSettings: { invoicePrefix: 'TRB-', defaultNotes: 'Thank you for your order' },
    address: { line1: '12 Harbour Gate', city: 'Portsmouth', country: 'US' },
  });
  assert.deepEqual(state.taxSettings, [{ country: 'US', kind: 'sales_tax', number: 'NH-123' }]);

  // the held details fit straight into a setup plan: the AI copies them and only asks what is missing
  const plan = {
    business: state.business,
    labels: [], accounts: [
      { code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' },
      { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
      { code: '4000', name: 'Sales', type: 'revenue' },
    ],
    oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [],
    taxSettings: state.taxSettings,
  } as unknown as SetupPlan;
  assert.deepEqual(setupPlanProblems(plan), []);
});

test('a new book reports only the settings it holds, with no guessed values', async () => {
  const db = new SerialDb();
  db.seed(`workspaces/${ws}`, {
    id: ws, uid: owner, name: 'Personal Workspace', currency: 'USD', businessType: 'personal',
    members: [owner], roles: { [owner]: 'owner' },
  });
  const state = await readSetupState(db as unknown as Firestore, ws);
  assert.deepEqual(state.business, { name: 'Personal Workspace', currency: 'USD', businessType: 'personal' });
  assert.equal('taxSettings' in state, false);
});
