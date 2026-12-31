/**
 * Opening a month opens every closed month after it. Their own records say so too; one still said "closed" while anybody
 * could post in it (found by the random play of several people at once, #1765). Fictional company, real PostgreSQL.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { closingBooks } from './helpers/closingBooks';

describe('the records of months opened again', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const { says, post, months } = closingBooks('closing-later-months');

  test('opening November opens December in its record as well; October keeps its own', async () => {
    for (const [month, mode] of [['2025-10', 'hard'], ['2025-11', 'hard'], ['2025-12', 'soft']]) assert.equal(await says('period.close', { month, mode }), 'done');
    assert.deepEqual(await months(), { '2025-10': 'closed', '2025-11': 'closed', '2025-12': 'soft_closed' });
    assert.equal(await says('period.reopen', { month: '2025-11', reason: 'A bill came late' }), 'done');
    assert.deepEqual(await months(), { '2025-10': 'closed', '2025-11': 'open', '2025-12': 'open' });
    assert.equal((await post('2025-12-10')).status, 200);
    assert.equal(await says('period.close', { month: '2025-12', mode: 'hard' }), 'done');
    assert.equal((await months())['2025-12'], 'closed');
  });
});
