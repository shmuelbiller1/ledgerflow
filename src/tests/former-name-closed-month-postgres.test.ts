/**
 * SF-06: taking a former name of a company with a closed month for another company must warn with the affected entry
 * count and months, and change nothing until the person confirms.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { callApi } from './helpers/liveApiServer';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const url = process.env.LF_TEST_DATABASE_URL;
const nodesFor = (betaAliases: string[]) => [
  { id: 'ALPHA', dimensionId: 'world', description: 'Alpha Ltd', aliases: ['Old Alpha'] },
  { id: 'BETA', dimensionId: 'world', description: 'Beta Ltd', ...(betaAliases.length ? { aliases: betaAliases } : {}) },
];

describe('a former name of a closed company', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('former-name'); });
  after(async () => { await app?.stop(); });

  const open = async (labels: Row[]) => {
    const c: Company = await app.company({ name: 'Two firms', currency: 'JPY', timezone: 'Asia/Tokyo', labels: {}, kinds: ['holding_company'] } as never);
    // More companies than the Free plan includes, as the agency postgres test does.
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    await c.run('workspace.dimensionnodes', { nodes: labels });
    return c;
  };
  const worldNode = async (c: Company, id: string) => (await app.db.collection('dimensionNodes').doc(`${c.id}_world_${id}`).get()).data();
  const beta = (c: Company) => worldNode(c, 'BETA');

  test('batch save warns with the entry count and months, changes nothing until confirmed, then saves', async () => {
    const c = await open(nodesFor([]));
    await c.entry('2026-01-15', 'old January', [['1010', 500, { world: 'Old Alpha' }], ['4000', -500, { world: 'Old Alpha' }]]);
    await c.entry('2026-02-10', 'old February', [['1010', 700, { world: 'Old Alpha' }], ['4000', -700, { world: 'Old Alpha' }]]);
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'ALPHA' });

    const nodes = nodesFor(['Old Alpha']);
    const preview = await callApi(app.base, 'POST', '/api/v1/commands/workspace.dimensionnodes/preview', {
      token: app.token, body: { workspaceId: c.id, input: { nodes } },
    });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.match(JSON.stringify(preview.json), /Entries affected: 2; months: 2026-01, 2026-02/);

    const refused = await c.refused('workspace.dimensionnodes', { nodes });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.body.message), /Former name Old Alpha|former name Old Alpha/);
    assert.match(String(refused.body.message), /Entries affected: 2; months: 2026-01, 2026-02/);
    assert.equal((await beta(c))?.aliases, undefined, 'nothing changed before the person confirmed');

    await c.run('workspace.dimensionnodes', { nodes, confirmFormerName: true });
    assert.deepEqual((await beta(c))?.aliases, ['Old Alpha']);
  });

  test('single label change waits for the same confirmation, and an open company does not warn', async () => {
    const c = await open([
      ...nodesFor([]),
      { id: 'GAMMA', dimensionId: 'world', description: 'Gamma Ltd', aliases: ['Old Gamma'] },
    ]);
    await c.entry('2026-01-15', 'old alpha', [['1010', 300, { world: 'Old Alpha' }], ['4000', -300, { world: 'Old Alpha' }]]);
    await c.entry('2026-01-15', 'old gamma', [['1010', 300, { world: 'Old Gamma' }], ['4000', -300, { world: 'Old Gamma' }]]);
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'ALPHA' });

    const refused = await c.refused('workspace.dimensionnode', {
      dimensionId: 'world', nodeId: 'BETA', fields: { aliases: ['Old Alpha'] },
    });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.body.message), /Entries affected: 1; months: 2026-01/);
    assert.equal((await beta(c))?.aliases, undefined);

    const saved = await c.run('workspace.dimensionnode', {
      dimensionId: 'world', nodeId: 'BETA', fields: { aliases: ['Old Alpha'] }, confirmFormerName: true,
    });
    assert.equal(saved.id, 'BETA');
    assert.deepEqual((await beta(c))?.aliases, ['Old Alpha']);

    await c.run('workspace.dimensionnode', {
      dimensionId: 'world', nodeId: 'BETA', fields: { aliases: ['Old Alpha', 'Old Gamma'] },
    });
    assert.deepEqual((await beta(c))?.aliases, ['Old Alpha', 'Old Gamma'], 'a company with no closed month needs no confirmation');
  });

  test('a new company whose ID is a former name still waits for confirmation', async () => {
    const c = await open(nodesFor([]));
    await c.entry('2026-01-15', 'old january', [['1010', 400, { world: 'Old Alpha' }], ['4000', -400, { world: 'Old Alpha' }]]);
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'ALPHA' });

    const node = { id: 'Old Alpha', dimensionId: 'world', description: 'New company' };
    const refused = await c.refused('workspace.dimensionnode', { node });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.body.message), /Former name Old Alpha|former name Old Alpha/);
    assert.match(String(refused.body.message), /Entries affected: 1; months: 2026-01/);
    assert.equal(await worldNode(c, 'Old Alpha'), undefined, 'nothing changed before the person confirmed');

    await c.run('workspace.dimensionnode', { node, confirmFormerName: true });
    assert.equal((await worldNode(c, 'Old Alpha'))?.description, 'New company');
  });

  test('a whole-workspace close also protects a former name', async () => {
    const c = await open(nodesFor([]));
    await c.entry('2026-01-15', 'old january', [['1010', 600, { world: 'Old Alpha' }], ['4000', -600, { world: 'Old Alpha' }]]);
    await c.run('period.close', { month: '2026-01', mode: 'hard' });

    const nodes = [
      { id: 'ALPHA', dimensionId: 'world', description: 'Alpha Ltd' },
      { id: 'BETA', dimensionId: 'world', description: 'Beta Ltd', aliases: ['Old Alpha'] },
    ];
    const refused = await c.refused('workspace.dimensionnodes', { nodes });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'CONFIRM_REQUIRED');
    assert.match(String(refused.body.message), /Former name Old Alpha|former name Old Alpha/);
    assert.match(String(refused.body.message), /Entries affected: 1; months: 2026-01/);
    assert.equal((await beta(c))?.aliases, undefined, 'nothing changed before the person confirmed');
    assert.deepEqual((await worldNode(c, 'ALPHA'))?.aliases, ['Old Alpha']);

    await c.run('workspace.dimensionnodes', { nodes, confirmFormerName: true });
    assert.deepEqual((await beta(c))?.aliases, ['Old Alpha']);
  });
});
