/**
 * A month opened again can leave days "open for a while" further than the books are closed. A draft on such a day is not
 * stuck when those days close (bot review of #1667). Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('closing after a month was opened again', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies('closing-reopened-drafts'); });
  after(() => app?.stop());
  beforeEach(async () => {
    c = await app.company({ name: 'Heron Supplies', currency: 'JPY', timezone: 'UTC', labels: {}, kinds: ['holding_company'] } as never);
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // the free plan is for two companies
    await c.run('workspace.dimensionnodes', { nodes: ['NORTH', 'SOUTH'].map(id => ({ id, dimensionId: 'world', description: `${id} Ltd` })) });
  });
  const codes = async () => new Map((await c.rows('chartAccounts')).map(a => [String(a.code), String(a.id)]));
  const post = async (date: string, world?: string, status = 'completed') => {
    const at = await codes(), label = world ? { dimensions: { world } } : {};
    return c.refused('journal.create', { transaction: { workspaceId: c.id, date, description: 'Work', currency: 'JPY', type: 'actual', status, lines: [{ accountId: at.get('1010'), amountCents: 700, ...label }, { accountId: at.get('4000'), amountCents: -700, ...label }] } });
  };
  const says = async (name: string, input: Record<string, unknown>) => { const { status, body } = await c.refused(name, input); return status < 300 ? 'done' : String(body.message ?? body.error); };
  const open = (fromDate: string, toDate: string, more = {}) => c.run('period.unlock', { fromDate, toDate, reason: 'A bill came late', ...more });

  for (const world of [undefined, 'NORTH']) test(`a draft in a month that was opened again holds nothing up${world ? ', for one company' : ''}`, async () => {
    const whose = world ? { world } : {}, shut = (month: string) => says('period.close', { month, mode: 'hard', ...whose });
    assert.equal(await shut('2025-12'), 'done');
    await open('2025-11-15', '2025-12-15', whose);
    assert.equal(await says('period.reopen', { month: '2025-11', reason: 'A bill came late', ...whose }), 'done');
    assert.equal((await post('2025-12-10', world, 'draft')).status, 200);
    // December is open: neither opening other days nor closing November shuts it
    if (world) assert.equal(await says('period.unlock', { fromDate: '2025-10-01', toDate: '2025-10-05', reason: 'Another bill', ...whose }), 'done');
    assert.equal(await shut('2025-11'), 'done');
    assert.equal((await post('2025-12-10', world)).status, 200);
    assert.match(await shut('2025-12'), /1 draft is dated in the period being closed/);
  });
});
