/**
 * A month opened again can leave days "open for a while" further than the books are closed. A draft on such a day is not
 * stuck when those days close (bot review of #1667). Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { closingBooks } from './helpers/closingBooks';

describe('closing after a month was opened again', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const { post, says, open } = closingBooks('closing-reopened-drafts');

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
