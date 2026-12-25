/**
 * What restoring a backup must keep (#1659, found by backup-play-postgres.test.ts): a label's value comes back where it is
 * stored and with its code, whatever the code; and a closed month keeps its figures, also one company's own closed month and
 * a month that was opened, corrected and closed again since the backup. Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('restoring a backup', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies('restore-keeps'); });
  after(() => app?.stop());
  beforeEach(async () => {
    c = await app.company({ name: 'Wren Holdings', currency: 'KWD', timezone: 'UTC', labels: {}, kinds: ['holding_company'] } as never);
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for two companies
    await c.run('workspace.dimensionnodes', { nodes: ['NORTH', 'South Quay'].map(id => ({ id, dimensionId: 'world', description: `${id} Ltd` })) });
  });
  const post = (cents: number, date: string, world?: string) => c.refused('journal.create', { transaction: { workspaceId: c.id, date, description: 'Work', currency: 'KWD', type: 'actual', status: 'completed',
    lines: [['1010', cents], ['4000', -cents]].map(([code, amountCents]) => ({ accountId: c.account(String(code)), amountCents, ...(world ? { dimensions: { world } } : {}) })) } });
  const backup = () => c.get(`/api/v1/workspaces/${c.id}/export`, { format: 'json' });
  const restore = async (file: Row) => { const { status, body } = await c.refused('workspace.restorebackup', { backup: file }); return status < 300 ? 'done' : String(body.message); };
  const values = async () => (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs.map(d => [d.id, (d.data() as Row).id]).sort();
  const otherFigures = /2025-10 is closed, and this backup holds other figures for it/;

  test('a label’s value comes back in its own place, with its code', async () => {
    const own = [[`${c.id}_world_NORTH`, 'NORTH'], [`${c.id}_world_South Quay`, 'South Quay']];
    assert.deepEqual(await values(), own);
    assert.equal(await restore(await backup()), 'done');
    assert.deepEqual(await values(), own);
    assert.equal((await post(1500, '2025-10-04', 'South Quay')).status, 200);
    await c.run('period.close', { month: '2025-10', mode: 'hard', world: 'South Quay' });
    assert.match(String((await post(1500, '2025-10-05', 'South Quay')).body.message), /closed period for world South Quay/);
  });

  test('values that an earlier restore left under their bare code are put right', async () => {
    await app.db.pool.query(`update public."dimensionNodes" set id = data->>'id', data = data - 'id' where workspace_id = $1`, [c.id]);
    assert.deepEqual(await values(), [['NORTH', undefined], ['South Quay', undefined]]);
    assert.equal(await restore(await backup()), 'done');
    assert.deepEqual((await values()).map(([, code]) => code), ['NORTH', 'South Quay']);
  });

  test('one company’s closed month keeps its figures; the rest may go back', async () => {
    await post(1500, '2025-10-04', 'NORTH');
    const early = await backup();
    await post(2500, '2025-10-06', 'NORTH');
    await c.run('period.close', { month: '2025-10', mode: 'hard', world: 'NORTH' });
    assert.match(await restore(early), otherFigures);
    assert.equal((await c.rows('transactions')).length, 2, 'nothing was restored');

    const late = await backup();
    await post(900, '2025-10-07', 'South Quay');
    const { checksum: _c, lockSignature: _s, ...metadata } = late.metadata;
    assert.match(await restore({ ...late, metadata }), /Books are closed through 2025-10-31: only a backup exported by .+, unchanged/);
    assert.equal(await restore(late), 'done');
    assert.equal((await c.rows('transactions')).length, 2);
  });

  test('the reports right after a restore are of the restored books', async () => {
    await post(1500, '2025-10-04');
    const early = await backup();
    await post(2500, '2025-10-06');
    const profit = async () => [(await c.report('balance-sheet', { endDate: '2025-10-31' })).netIncome, (await c.report('profit-and-loss', { startDate: '2025-10-01', endDate: '2025-10-31' })).netIncome];
    assert.deepEqual(await profit(), [4000, 4000]);
    assert.equal(await restore(early), 'done');
    assert.deepEqual(await profit(), [1500, 1500]);
  });

  test('a backup never opens a company’s closed month', async () => {
    await post(1500, '2025-10-04', 'NORTH');
    const before = await backup();
    await c.run('period.close', { month: '2025-10', mode: 'hard', world: 'NORTH' });
    assert.equal(await restore(before), 'done', 'its closed month is the same');
    assert.match(String((await post(100, '2025-10-05', 'NORTH')).body.message), /closed period for world NORTH/);
    const closed = await backup();
    await c.run('period.reopen', { month: '2025-10', reason: 'A bill came late', world: 'NORTH' });
    assert.equal(await restore(closed), 'done');
    assert.match(String((await post(100, '2025-10-05', 'NORTH')).body.message), /closed period for world NORTH/, 'and one that was closed in the backup is closed again');
  });

  test('a month that was opened, corrected and closed again keeps the correction', async () => {
    await post(1500, '2025-10-04');
    await c.run('period.close', { month: '2025-10', mode: 'hard' });
    const early = await backup();
    await c.run('period.reopen', { month: '2025-10', reason: 'A bill came late' });
    await post(2500, '2025-10-06');
    await c.run('period.close', { month: '2025-10', mode: 'hard' });
    assert.match(await restore(early), otherFigures);
    await c.run('period.reopen', { month: '2025-10', reason: 'Go back to the backup' });
    assert.equal(await restore(early), 'done', 'a person who means it opens the month first');
    assert.equal((await c.rows('transactions')).length, 1);
  });
});
