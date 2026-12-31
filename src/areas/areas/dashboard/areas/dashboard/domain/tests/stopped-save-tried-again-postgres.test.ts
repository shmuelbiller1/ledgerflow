/**
 * Two people save at the same moment: PostgreSQL stops one of the two, and that one is tried again. It was not when the
 * code in between had put the failure in a sentence of its own: recording a payment answered "10 ABORTED … please retry"
 * to the person instead of trying again.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Firestore } from '../server/db/pgFirestore';

describe('a save the database stopped', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
  });
  after(async () => { await db.terminate(); });

  test('a read the database stopped is tried again when it was put in other words; a refusal of the program is not', { timeout: 30_000 }, async () => {
    let attempts = 0;
    const answer = await db.runTransaction(async t => {
      attempts += 1;
      if (attempts > 1) return 'saved';
      const read = t.readRows("do $$ begin raise exception 'stopped' using errcode = '40001'; end $$", []);
      return read.then(() => 'not stopped', () => { throw Object.assign(new Error('The payment was refused'), { status: 400 }); });
    });
    assert.deepEqual([answer, attempts], ['saved', 2]);

    let refused = 0;
    await assert.rejects(db.runTransaction(async () => { refused += 1; throw Object.assign(new Error('Too much'), { status: 400 }); }), { status: 400, message: 'Too much' });
    assert.equal(refused, 1);
  });
});
