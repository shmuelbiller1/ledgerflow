/**
 * Two people keep one settings list (#1659, "Several people at once"): price lists, sales reps, split rules, labels. Each list
 * is saved whole, so the second save used to remove what the first person had added, without a word.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Company } from './helpers/companyJourney';
import { listsFor, type PriceList } from '../lib/priceLists';
import { mergeSavedList } from '../server/services/savedListMerge';

const skip = process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL is not set (CI provides PostgreSQL)';
type Row = Record<string, unknown> & { id?: string };

describe('one settings list kept by two people', { skip, concurrency: false }, () => {
  let app: Awaited<ReturnType<typeof startCompanies>>, c: Company;
  before(async () => {
    app = await startCompanies('lists-together');
    c = await app.company({ name: 'Northwind Trading', currency: 'USD', timezone: 'UTC', labels: { project: { values: ['One'] } }, kinds: ['software_agency'] });
  });
  after(async () => { await app?.stop(); });

  const saved = async (field: string) => (await app.db.collection('workspaces').doc(c.id).get()).data()?.[field] as Row[];
  const names = async (field: string) => (await saved(field)).map(row => row.name);

  for (const [command, field, key, make] of [
    ['savedlist.pricelists', 'priceLists', 'lists', (name: string) => ({ name, discountPercent: 5 })],
    ['savedlist.salesreps', 'salesReps', 'reps', (name: string) => ({ name, commissionPercent: 3 })],
    ['savedlist.allocationrules', 'allocationRules', 'rules', (name: string) => ({ name, match: name, shares: [{ percent: 40 }, { percent: 60 }] })],
  ] as const) {
    test(`${field}: both additions stay, and only the same entry changed twice is refused`, async () => {
      await c.run(command, { [key]: [make('First'), make('Second')], opened: [] });
      const shown = await saved(field);

      await c.run(command, { [key]: [...shown, make('From Ann')], opened: shown });
      await c.run(command, { [key]: [...shown, make('From Ben')], opened: shown });
      assert.deepEqual(await names(field), ['First', 'Second', 'From Ben', 'From Ann']);

      // Ann renames the first, Ben removes the second, from the same old page
      await c.run(command, { [key]: [{ ...shown[0], name: 'First, renamed' }, shown[1]], opened: shown });
      await c.run(command, { [key]: [shown[0]], opened: shown });
      assert.deepEqual(await names(field), ['First, renamed', 'From Ben', 'From Ann']);

      const refusal = await c.refused(command, { [key]: [{ ...shown[0], name: 'Another name' }, shown[1]], opened: shown });
      assert.match(JSON.stringify(refusal), /Somebody changed this after you opened it/);
      assert.deepEqual(await names(field), ['First, renamed', 'From Ben', 'From Ann'], 'nothing was saved');

      // without `opened` (a program) the list is replaced, as before
      await c.run(command, { [key]: [make('Only one')] });
      assert.deepEqual(await names(field), ['Only one']);
    });
  }

  test('a price list keeps the currency its prices are in', async () => {
    await c.run('savedlist.pricelists', { lists: [{ name: 'Europe', currency: 'EUR', prices: { chair: 4500 }, customerIds: ['cust'] }] });
    const lists = await saved('priceLists') as unknown as PriceList[];
    assert.equal(lists[0].currency, 'EUR');
    assert.equal(listsFor(lists, { customerId: 'cust', currency: 'USD', home: 'USD' })[0], undefined, '45.00 euros is not the price on a dollar invoice');
    assert.equal(listsFor(lists, { customerId: 'cust', currency: 'EUR', home: 'USD' })[0]?.name, 'Europe');
  });

  test('hourly rates and month-end steps: what two people each add stays', async () => {
    const rates = async () => (await app.db.collection('documents').doc(`${c.id}_timeRates`).get()).data()?.rates;
    await c.run('time.rates', { rates: { projects: { bridge: 9000, tower: 8000 } }, opened: {} });
    const shown = await rates();
    await c.run('time.rates', { rates: { projects: { bridge: 9000, tower: 8000 }, people: { ann: 5000 } }, opened: shown });
    await c.run('time.rates', { rates: { projects: { bridge: 9500, tower: 8000 } }, opened: shown });
    assert.deepEqual(await rates(), { projects: { bridge: 9500, tower: 8000 }, customers: {}, people: { ann: 5000 } });
    await c.refused('time.rates', { rates: { projects: { bridge: 9900, tower: 8000 } }, opened: shown });
    await c.run('time.rates', { rates: { projects: { bridge: 9500 } }, opened: await rates() });
    assert.deepEqual(await rates(), { projects: { bridge: 9500 }, customers: {}, people: {} }, 'a rate that was taken out is gone');
    // CF-04: the hours a week are kept with the rates
    const before = await rates();
    await c.run('time.rates', { rates: { ...before, weekMinutes: { ann: 2_400 } }, opened: before });
    await c.run('time.rates', { rates: { ...before, weekMinutes: { ben: 1_200 } }, opened: before });
    assert.deepEqual((await rates()).weekMinutes, { ann: 2_400, ben: 1_200 }, 'hours two people each typed both stay');
    await c.run('time.rates', { rates: { projects: { bridge: 9_900 } } });
    assert.deepEqual(await rates(), { weekMinutes: { ann: 2_400, ben: 1_200 }, projects: { bridge: 9_900 } }, 'an app that sends rates alone does not wipe the hours');
    await c.refused('time.rates', { rates: { weekMinutes: { ann: 10_081 } } });

    await c.run('period.closesteps', { steps: [{ title: 'Count the stock', frequency: 'monthly' }], opened: [] });
    const steps = await saved('closeSteps');
    await c.run('period.closesteps', { steps: [...steps, { title: 'Ask for receipts', frequency: 'monthly' }], opened: steps });
    await c.run('period.closesteps', { steps: [{ ...steps[0], frequency: 'yearly' }], opened: steps });
    assert.deepEqual((await saved('closeSteps')).map(s => [s.title, s.frequency]), [['Count the stock', 'yearly'], ['Ask for receipts', 'monthly']]);
  });

  test('labels: a label a colleague added while the page was open stays', async () => {
    const shown = await saved('dimensions');
    await c.run('workspace.dimensionaxes', { dimensions: [...shown, { id: 'season', name: 'Season' }], opened: shown });
    await c.run('workspace.dimensionaxes', { dimensions: shown.map(axis => (axis.id === 'project' ? { ...axis, name: 'Job' } : axis)), opened: shown });
    const now = await saved('dimensions');
    assert.equal(now.find(axis => axis.id === 'project')?.name, 'Job');
    assert.equal(now.find(axis => axis.id === 'season')?.name, 'Season');
    await c.refused('workspace.dimensionaxes', { dimensions: shown.map(axis => (axis.id === 'project' ? { ...axis, name: 'Site' } : axis)), opened: shown });
  });
});

describe('mergeSavedList', () => {
  const a = { id: 'a', n: 1 }, b = { id: 'b', n: 1 }, changed = { id: 'a', n: 2 };
  test('an entry removed by somebody else stays removed, unless it was changed here', () => {
    assert.deepEqual(mergeSavedList([a, b], [b], [a, b]), [b]);
    assert.throws(() => mergeSavedList([a, b], [b], [changed, b]), /Somebody changed this/);
  });
  test('an entry removed here that somebody else changed is not removed unseen', () => {
    assert.throws(() => mergeSavedList([a, b], [changed, b], [b]), /Somebody changed this/);
  });
  test('the same change by both is no conflict; two new entries with one id are', () => {
    assert.deepEqual(mergeSavedList([a], [changed], [changed]), [changed]);
    assert.throws(() => mergeSavedList([], [a], [changed]), /Somebody changed this/);
  });
  test('a list that was never saved, or a caller that does not say what it opened, replaces it', () => {
    assert.deepEqual(mergeSavedList([a], undefined, [b]), [b]);
    assert.deepEqual(mergeSavedList(undefined, [a], [b]), [b]);
  });
});
