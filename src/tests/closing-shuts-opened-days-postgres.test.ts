/**
 * What closing does with days that were opened "for a while", and with drafts (#1659, found by closing-play-postgres.test.ts):
 * closing the year shuts opened days as closing a month does, no draft is left where nobody may touch it, and opening a
 * company's month says so when it is the whole books that are closed. Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { closingBooks } from './helpers/closingBooks';

describe('closing days that were open again', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const { books, codes, post, says, open } = closingBooks('closing-opened-days');

  test('closing the year shuts the days that were open in it', async () => {
    await books().run('period.close', { month: '2025-10', mode: 'hard' });
    await open('2025-10-10', '2025-10-12');
    assert.equal((await post('2025-10-11')).status, 200);
    await books().run('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true });
    const late = await post('2025-10-11');
    assert.match(String(late.body.message), /2025-10-11 is in a closed period \(closed through 2025-12-31\)/);
  });

  test('closing the year counts a draft invoice, as closing a month does', async () => {
    await books().run('document.post', { action: 'create', collection: 'invoices', docId: `${books().id}_D1`, data: {
      number: 'D1', customerName: 'Ivy Lane Books', date: '2025-11-20', dueDate: '2025-12-20', status: 'draft', currency: 'JPY', amountCents: 900,
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 900, amountCents: 900, accountId: (await codes()).get('4000') }],
    } });
    assert.match(await says('period.close', { month: '2025-12', mode: 'hard' }), /1 draft is dated in the period being closed/);
    assert.match(await says('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true }), /Cannot lock the year: 1 draft/);
    await books().run('invoice.delete', { id: `${books().id}_D1` });
    assert.equal(await says('period.yearclose', { closingDate: '2025-12-31', lockPeriod: true }), 'done');
  });

  for (const world of [undefined, 'NORTH']) test(`a draft in opened days keeps them open${world ? ', for one company' : ''}`, async () => {
    const whose = world ? { world } : {};
    await books().run('period.close', { month: '2025-10', mode: 'hard', ...whose });
    await open('2025-10-10', '2025-10-12', whose);
    const draft = await post('2025-10-11', world, 'draft');
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const stuck = /1 draft is dated in the period being closed/;
    assert.match(await says('period.relock', whose), stuck);
    assert.match(await says('period.close', { month: '2025-11', mode: 'hard', ...whose }), stuck);
    assert.match(await says('period.unlock', { fromDate: '2025-10-20', toDate: '2025-10-22', reason: 'Another bill', ...whose }), stuck, 'one stretch is open at a time, so this would shut the other');
    assert.equal(await says('period.unlock', { fromDate: '2025-10-11', toDate: '2025-10-22', reason: 'Another bill', ...whose }), 'done', 'the draft stays in open days');
    const { data = draft.body } = draft.body;
    await books().run('journal.delete', { id: (data.transaction ?? data).id });
    assert.equal(await says('period.relock', whose), 'done');
  });

  test('another company’s draft does not keep a company’s days open', async () => {
    await books().run('period.close', { month: '2025-10', mode: 'hard', world: 'NORTH' });
    await open('2025-10-10', '2025-10-12', { world: 'NORTH' });
    assert.equal((await post('2025-10-11', 'SOUTH', 'draft')).status, 200);
    assert.equal(await says('period.relock', { world: 'NORTH' }), 'done');
  });

  test('a company’s month that only the whole books closed says where to open it', async () => {
    await books().run('period.close', { month: '2025-10', mode: 'hard' });
    assert.equal(await says('period.reopen', { month: '2025-10', reason: 'A bill came late', world: 'NORTH' }), '2025-10 is closed for the whole books, not for world NORTH alone. Reopen it for the whole books.');
    assert.equal(await says('period.reopen', { month: '2025-10', reason: 'A bill came late' }), 'done');
    assert.equal((await post('2025-10-11', 'NORTH')).status, 200);
  });
});
