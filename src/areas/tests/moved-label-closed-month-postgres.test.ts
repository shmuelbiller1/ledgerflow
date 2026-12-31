/**
 * A new label, or a tag with a new name, cannot move an entry into or out of the closed month of one company: the partial edit
 * and the tag rename looked at the company the entry had, or at none.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('the closed month of one company', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, cash: string, cost: string;
  const axes = [
    { id: 'world', name: 'Company', isWorld: true },
    { id: 'branch', name: 'Branch', requiredOn: { accountIds: [] as string[], since: '2026-01-01', refuse: true } },
  ];
  before(async () => {
    app = await startCompanies('moved-label');
    c = await app.company({ name: 'Two firms', kinds: ['holding_company'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: {} });
    const accounts = await c.rows('chartAccounts');
    // a cash account by what it is, not "the first asset": on some charts the receivable comes first, and TB-14
    // refuses an entry that credits what customers owe with nobody named — which this entry is not
    const assets = accounts.filter(a => a.type === 'asset');
    cash = (assets.find(a => /cash|bank/i.test(`${a.name ?? ''} ${a.category ?? ''}`))
      ?? assets.find(a => !/receivable/i.test(`${a.name ?? ''} ${a.category ?? ''}`))
      ?? assets[0])!.id;
    cost = accounts.find(a => a.type === 'expense')!.id;
    axes[1].requiredOn!.accountIds = [cost];
    await c.run('workspace.dimensionaxes', { dimensions: axes });
    await c.run('workspace.dimensionnodes', { nodes: [
      { id: 'W1', dimensionId: 'world', description: 'First' }, { id: 'W2', dimensionId: 'world', description: 'Second' },
      { id: 'north', dimensionId: 'branch', description: 'North' },
    ] });
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'W1' });
  });
  after(async () => { await app?.stop(); });

  const entry = (date: string, labels: Row, costLabels: Row = labels) => ({ workspaceId: c.id, date, description: 'Paper', status: 'completed', currency: 'JPY',
    lines: [{ accountId: cost, amountCents: 500, dimensions: costLabels }, { accountId: cash, amountCents: -500, dimensions: labels }] });
  test('a new label cannot move an entry into a closed month of that company', { timeout: 60_000 }, async () => {
    await c.run('journal.create', { transaction: { ...entry('2026-01-12', { world: 'W2', branch: 'north' }), description: 'Stays' } });
    const { id } = (await c.rows('transactions')).find(t => t.description === 'Stays')!;
    for (const partialUpdate of [{ dimensions: { world: 'W1' } }, { 'dimensions.world': 'W1' }]) {
      const moved = await c.refused('journal.edit', { id, partialUpdate });
      assert.ok(moved.status >= 400 && moved.status < 500 && /lock|closed/i.test(JSON.stringify(moved.body)), `${JSON.stringify(partialUpdate)}: ${moved.status} ${JSON.stringify(moved.body)}`);
    }
    await c.run('journal.edit', { id, partialUpdate: { 'dimensions.world': 'W2' } });
    const kept = (await c.rows('transactions')).find(t => t.id === id)!;
    assert.equal((kept.dimensions as Row).world, 'W2');
    await c.run('journal.edit', { id, partialUpdate: { notes: 'looked at' } });
  });

  test('renaming a tag cannot move an entry into or out of a closed month either', { timeout: 60_000 }, async () => {
    const add = async (date: string, tags: string[], description: string) => {
      await c.run('journal.create', { transaction: { ...entry(date, { branch: 'north' }), description, tags } });
      const row = (await c.rows('transactions')).find(t => t.description === description)!;
      assert.deepEqual(row.tags, tags);
      return row.id as string;
    };
    await app.db.collection('transactions').doc(await add('2026-02-12', ['errand', 'visit'], 'Tagged')).update({ date: '2026-01-12' });
    const into = await c.refused('tag.change', { from: 'errand', to: 'world:W1' });
    assert.equal(into.status, 409, JSON.stringify(into.body));
    assert.match(JSON.stringify(into.body), /lock|closed/i);
    await c.run('tag.change', { from: 'errand', to: 'journey' });
    await app.db.collection('transactions').doc((await c.rows('transactions')).find(t => t.description === 'Tagged')!.id).update({ tags: ['world:W1'] });
    for (const to of [null, 'world:W2']) assert.equal((await c.refused('tag.change', { from: 'world:W1', to })).status, 409);
    await app.db.collection('transactions').doc((await c.rows('transactions')).find(t => t.description === 'Tagged')!.id).update({ date: '2026-02-12' });
    await c.run('tag.change', { from: 'world:W1', to: 'world:W2' });
  });

  test('a label holds text only', { timeout: 60_000 }, async () => {
    const { id } = (await c.rows('transactions')).find(t => t.description === 'Stays')!;
    for (const partialUpdate of [{ 'dimensions.world.x': 'W2' }, { dimensions: { world: { x: 'W2' } } }, { 'dimensions.world': 5 }]) assert.equal((await c.refused('journal.edit', { id, partialUpdate })).status, 400, JSON.stringify(partialUpdate));
    await c.run('journal.edit', { id, partialUpdate: { notes: 'seen' } });
  });
});
