/**
 * A month closed after a later month already has an entry: the checklist's health check uses the
 * current day, as the browser health screen does, so a July entry does not future-date June and
 * block its close.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { monthEndChecklist } from '../server/services/monthEndChecklist';

describe('month-end health check uses the current day', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => {
    app = await startCompanies('tb14-review-health');
    c = await app.company({ name: 'Linden Works', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    const chart = await c.rows('chartAccounts');
    const cash = String(chart.find(a => a.category === 'Cash')!.code);
    const sales = String(chart.find(a => a.type === 'income' && !/exchange|rounding/i.test(`${a.name} ${a.category}`))!.code);
    await c.entry('2026-07-05', 'July sale', [[cash, 1000], [sales, -1000]]);
  });
  after(() => app?.stop());

  test('a July entry does not block closing June as a future-dated finding', { timeout: 120_000 }, async () => {
    const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Record<string, unknown>;
    const checklist = await monthEndChecklist(app.db, c.id, workspace, '2026-06');
    const health = checklist.items.find(i => i.id === 'health');
    assert.equal(health, undefined, 'no health blocker from a later month entry');
    const future = (checklist.items as Array<Row>).find(i => /future/i.test(String(i.detail)));
    assert.equal(future, undefined);
  });
});
