/**
 * What closing does with days that were opened "for a while", and with drafts (#1659, found by closing-play-postgres.test.ts):
 * closing the year shuts opened days as closing a month does, no draft is left where nobody may touch it, and opening a
 * company's month says so when it is the whole books that are closed. Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('closing days that were open again', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies('closing-opened-days'); });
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

  test('closing the year shuts the days that were open in it', async () => {
    await c.run('period.close', { month: '2025-10', mode: 'hard' });
    await open('2025-10-10', '2025-10-12');
    assert.equal((await post('2025-10-11')).status, 200);
    await c.run('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true });
    const late = await post('2025-10-11');
    assert.match(String(late.body.message), /2025-10-11 is in a closed period \(closed through 2025-12-31\)/);
  });

  test('closing the year counts a draft invoice, as closing a month does', async () => {
    await c.run('document.post', { action: 'create', collection: 'invoices', docId: `${c.id}_D1`, data: {
      number: 'D1', customerName: 'Ivy Lane Books', date: '2025-11-20', dueDate: '2025-12-20', status: 'draft', currency: 'JPY', amountCents: 900,
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 900, amountCents: 900, accountId: (await codes()).get('4000') }],
    } });
    assert.match(await says('period.close', { month: '2025-12', mode: 'hard' }), /1 draft is dated in the period being closed/);
    assert.match(await says('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true }), /Cannot lock the year: 1 draft/);
    await c.run('invoice.delete', { id: `${c.id}_D1` });
    assert.equal(await says('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true }), 'done');
  });

  for (const world of [undefined, 'NORTH']) test(`a draft in opened days keeps them open${world ? ', for one company' : ''}`, async () => {
    const whose = world ? { world } : {};
    await c.run('period.close', { month: '2025-10', mode: 'hard', ...whose });
    await open('2025-10-10', '2025-10-12', whose);
    const draft = await post('2025-10-11', world, 'draft');
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const stuck = /1 draft is dated in the period being closed/;
    assert.match(await says('period.relock', whose), stuck);
    assert.match(await says('period.close', { month: '2025-11', mode: 'hard', ...whose }), stuck);
    assert.match(await says('period.unlock', { fromDate: '2025-10-20', toDate: '2025-10-22', reason: 'Another bill', ...whose }), stuck, 'one stretch is open at a time, so this would shut the other');
    assert.equal(await says('period.unlock', { fromDate: '2025-10-11', toDate: '2025-10-22', reason: 'Another bill', ...whose }), 'done', 'the draft stays in open days');
    const { data = draft.body } = draft.body;
    await c.run('journal.delete', { id: (data.transaction ?? data).id });
    assert.equal(await says('period.relock', whose), 'done');
  });

  test('another company’s draft does not keep a company’s days open', async () => {
    await c.run('period.close', { month: '2025-10', mode: 'hard', world: 'NORTH' });
    await open('2025-10-10', '2025-10-12', { world: 'NORTH' });
    assert.equal((await post('2025-10-11', 'SOUTH', 'draft')).status, 200);
    assert.equal(await says('period.relock', { world: 'NORTH' }), 'done');
  });

  test('a company’s month that only the whole books closed says where to open it', async () => {
    await c.run('period.close', { month: '2025-10', mode: 'hard' });
    assert.equal(await says('period.reopen', { month: '2025-10', reason: 'A bill came late', world: 'NORTH' }), '2025-10 is closed for the whole books, not for world NORTH alone. Reopen it for the whole books.');
    assert.equal(await says('period.reopen', { month: '2025-10', reason: 'A bill came late' }), 'done');
    assert.equal((await post('2025-10-11', 'NORTH')).status, 200);
  });
});
