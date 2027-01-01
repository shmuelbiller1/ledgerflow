/**
 * SF-70: a revised setup plan updates the bank rule saved by the earlier plan instead of adding
 * a second active rule that can still win. Three plans (A -> B -> A) leave one active rule, with
 * the newest account and labels.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import '../server/commands/defaultRegistry';
import { saveSetupPlan } from '../areas/setup/server/setupPlanSave';
import { suggestFromRules } from '../areas/banking/domain/bankRules';
import type { AutoRule, ChartAccount } from '../types';
import type { SetupPlan } from '../lib/setupPlan';
import type { Firestore } from '../server/db/firestore';
import { SerialDb } from './helpers/commandTestUtils';

const ws = 'ws-sf70';
const owner = 'owner-sf70';

const fresh = () => {
  const db = new SerialDb();
  db.seed(`workspaces/${ws}`, { id: ws, uid: owner, name: 'Test books', currency: 'USD', members: [owner], roles: { [owner]: 'owner' } });
  return db;
};

const planOf = (account: string, location: string): SetupPlan => ({
  business: { currency: 'USD', name: 'Test Books' },
  accounts: [
    { code: '1010', name: 'Bank', type: 'asset', kind: 'bank' },
    { code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' },
    { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
    { code: '4000', name: 'Sales', type: 'revenue' },
    { code: '5000', name: 'Office Supplies', type: 'expense' },
    { code: '5100', name: 'Delivery Costs', type: 'expense' },
  ],
  labels: [{
    id: 'location',
    name: 'Location',
    role: 'informational',
    why: 'Which location earned it?',
    values: [{ code: 'N', name: 'North' }, { code: 'S', name: 'South' }],
  }],
  rules: [{ contains: 'Harbor Paper', account, labels: { location } }],
  oldAccounts: [],
  owners: [],
  whatGoesWhere: [],
  questions: [],
} as SetupPlan);

const activeRules = (db: SerialDb) => db.entries('autoRules')
  .map(entry => ({ ...(entry.data as Record<string, unknown>), id: entry.id }) as unknown as AutoRule)
  .filter(rule => rule.isActive !== false);

const suggestionFor = (db: SerialDb, rules: AutoRule[]) => {
  const accounts = db.entries('chartAccounts').map(entry => ({ ...(entry.data as Record<string, unknown>), id: entry.id }) as unknown as ChartAccount);
  return suggestFromRules(rules, { description: 'Harbor Paper monthly', amountCents: -1200, date: '2026-02-01' }, { accounts });
};

test('SF-70: a revised plan updates its bank rule instead of adding a second active rule', async () => {
  const db = fresh();
  const save = (account: string, location: string) =>
    saveSetupPlan(db as unknown as Firestore, { workspaceId: ws, actor: { uid: owner }, plan: planOf(account, location) });

  await save('5000', 'N');
  let rules = activeRules(db);
  assert.equal(rules.length, 1, 'the first plan saves one active rule');
  assert.equal(suggestionFor(db, rules)?.accountName, 'Office Supplies');
  assert.equal(suggestionFor(db, rules)?.dimensions.location, 'N');

  await save('5100', 'S');
  rules = activeRules(db);
  assert.equal(rules.length, 1, 'the revised plan updates the rule instead of adding a second active rule');
  assert.equal(suggestionFor(db, rules)?.accountName, 'Delivery Costs', 'the revised account is suggested');
  assert.equal(suggestionFor(db, rules)?.dimensions.location, 'S', 'the revised label is suggested');

  await save('5000', 'N');
  rules = activeRules(db);
  assert.equal(rules.length, 1, 'saving A again still leaves one active rule');
  assert.equal(suggestionFor(db, rules)?.accountName, 'Office Supplies', 'the newest account is suggested, not an old target');
  assert.equal(suggestionFor(db, rules)?.dimensions.location, 'N', 'the newest label is suggested, not an old one');
});
