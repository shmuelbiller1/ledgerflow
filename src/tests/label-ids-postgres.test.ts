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
});
