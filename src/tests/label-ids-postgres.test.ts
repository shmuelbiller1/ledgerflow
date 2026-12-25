/**
 * BUG-25 (#1671): "Branch" and "World" from an app or an import are the labels "branch" and "world", before anything is
 * checked. The closed month of one company and a label that every line needs hold however the label is written.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('a label written with capitals', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, cash: string, cost: string;
  const axes = [
    { id: 'world', name: 'Company', isWorld: true },
    { id: 'branch', name: 'Branch', requiredOn: { accountIds: [] as string[], since: '2026-01-01', refuse: true } },
  ];
  before(async () => {
    app = await startCompanies('label-ids');
    c = await app.company({ name: 'Two firms', kinds: ['holding_company'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: {} });
    const accounts = await c.rows('chartAccounts');
    cash = accounts.find(a => a.type === 'asset')!.id; cost = accounts.find(a => a.type === 'expense')!.id;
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
  /** The three doors an app can use: the command, the entry route, the batch route. */
  const doors = {
    command: async (transaction: Row) => (await c.refused('journal.create', { transaction })).status,
    route: async (transaction: Row) => (await callApi(app.base, 'POST', '/api/v1/transactions', { token: app.token, body: { transaction } })).status,
    batch: async (transaction: Row) => (await callApi(app.base, 'POST', '/api/v1/transactions/batch-create', { token: app.token, body: { workspaceId: c.id, transactions: [transaction] } })).status,
  };

  test('cannot post into the closed month of its company, by any door', { timeout: 60_000 }, async () => {
    for (const [name, post] of Object.entries(doors)) {
      for (const world of ['world', 'World', 'WORLD']) {
        const closed = await post(entry('2026-01-10', { [world]: 'W1', branch: 'north' }));
        assert.ok(closed >= 400 && closed < 500, `${name} ${world}: ${closed}`);
      }
      assert.ok(await post(entry('2026-01-10', { World: 'W2', Branch: 'north' })) < 300, `${name}: the other company's month is open`);
    }
    const stored = (await c.rows('transactions')).filter(t => t.description === 'Paper');
    assert.equal(stored.length, 3);
    for (const t of stored) for (const line of t.lines as Row[]) assert.deepEqual(line.dimensions, { world: 'W2', branch: 'north' });
  });

  test('counts for a label every line needs, and is found by the report', { timeout: 60_000 }, async () => {
    const without = await c.refused('journal.create', { transaction: entry('2026-02-10', { World: 'W1' }) });
    assert.equal(without.status, 400, 'a line without it is refused');
    await c.run('journal.create', { transaction: entry('2026-02-10', { World: 'W1' }, { World: 'W1', BRANCH: 'north' }) });
    const february = await c.report('profit-and-loss', { startDate: '2026-02-01', endDate: '2026-02-28', labelDimension: 'branch', labelValue: 'north' });
    assert.equal(february.netIncome, -500);
  });

  test('a new label cannot get an id with capitals', { timeout: 60_000 }, async () => {
    const refused = await c.refused('workspace.dimensionaxes', { dimensions: [...axes, { id: 'Region', name: 'Region' }] });
    assert.equal(refused.status, 400);
    assert.match(JSON.stringify(refused.body), /small letters: Region/);
    await app.db.collection('workspaces').doc(c.id).update({ dimensions: [...axes, { id: 'Region', name: 'Region' }] });
    await c.run('workspace.dimensionaxes', { dimensions: [...axes, { id: 'Region', name: 'Regions' }] });
  });

  test('a new label cannot move an entry into a closed month of that company', { timeout: 60_000 }, async () => {
    await c.run('journal.create', { transaction: { ...entry('2026-01-12', { world: 'W2', branch: 'north' }), description: 'Stays' } });
    const { id } = (await c.rows('transactions')).find(t => t.description === 'Stays')!;
    for (const partialUpdate of [{ dimensions: { world: 'W1' } }, { dimensions: { World: 'W1' } }, { 'dimensions.world': 'W1' }, { 'dimensions.World': 'W1' }]) {
      const moved = await c.refused('journal.edit', { id, partialUpdate });
      assert.ok(moved.status >= 400 && moved.status < 500 && /lock|closed/i.test(JSON.stringify(moved.body)), `${JSON.stringify(partialUpdate)}: ${moved.status} ${JSON.stringify(moved.body)}`);
    }
    await c.run('journal.edit', { id, partialUpdate: { 'dimensions.World': 'W2' } });
    const kept = (await c.rows('transactions')).find(t => t.id === id)!;
    assert.equal((kept.dimensions as Row).world, 'W2');
    assert.ok(!Object.keys(kept.dimensions as Row).includes('World'));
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

  test('a backup that holds an old label with capitals can still be restored', { timeout: 60_000 }, async () => {
    const { exportWorkspaceBackup } = await import('../server/services/workspaceRestoreService');
    const old = app.db.collection('chartAccounts').doc(cost);
    await old.update({ dimensions: { Branch: 'north' } });
    const backup = JSON.parse(JSON.stringify(await exportWorkspaceBackup(app.db, c.id, 'owner')));
    assert.match(JSON.stringify(backup), /"Branch":"north"/);
    await c.run('workspace.restorebackup', { backup });
    assert.deepEqual((await old.get()).data()?.dimensions, { Branch: 'north' });
  });

  test('a transfer to another company reads that company\'s own list of labels', { timeout: 60_000 }, async () => {
    const other = await app.company({ name: 'Sister', kinds: ['holding_company'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: {} });
    await app.db.collection('workspaces').doc(other.id).update({ dimensions: [{ id: 'Region', name: 'Region' }] });
    const cashOf = async (books: Company) => (await books.rows('chartAccounts')).find(a => a.type === 'asset')!.id;
    await c.run('journal.intercompany', { sourceWorkspaceId: c.id, targetWorkspaceId: other.id, amountCents: 700, date: '2026-03-03', sourceAccountId: cash, targetAccountId: await cashOf(other),
      sourceDimensions: { World: 'W1' }, targetDimensions: { Region: 'R1' } });
    const arrived = (await other.rows('transactions')).flatMap(t => t.lines as Row[]);
    assert.ok(arrived.length >= 2 && arrived.every(line => (line.dimensions as Row).Region === 'R1'), JSON.stringify(arrived));
    const sent = (await c.rows('transactions')).filter(t => (t.metadata as Row)?.isIntercompany).flatMap(t => t.lines as Row[]);
    assert.ok(sent.length >= 2 && sent.every(line => (line.dimensions as Row).world === 'W1'), JSON.stringify(sent));
  });
});
