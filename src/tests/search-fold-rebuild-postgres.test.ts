/**
 * #1620 SF-57: the migration replaces lf_search_fold and rebuilds the stored search_text columns.
 * A row written before the migration with the old fold must be found after it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/pgFirestore';

describe('search fold rebuild on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;

  before(() => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 2 });
  });

  after(async () => {
    await db.terminate();
  });

  test('a row written before the migration is found after it', async () => {
    const client = await db.pool.connect();
    const id = `search-rebuild-${process.pid}-${Date.now()}`;
    try {
      await client.query('begin');
      // The old fold kept only Latin and Hebrew letters, so Cyrillic and Japanese words were lost.
      await client.query(`
        create or replace function public.lf_search_fold(p_text text) returns text
        language sql immutable parallel safe set search_path = '' as $$
          select btrim(regexp_replace(
            regexp_replace(
              lower(translate(coalesce(p_text, ''), 'áàâäãåéèêëíìîïóòôöõúùûüñç', 'aaaaaaeeeeiiiiooooouuuunc')),
              E'[\\u0591-\\u05c7]', '', 'g'
            ),
            E'[^a-z0-9\\u0590-\\u05ff]+', ' ', 'g'
          ))
        $$
      `);
      await client.query(
        'insert into public."invoices" (id, data) values ($1, $2::jsonb)',
        [id, JSON.stringify({ workspaceId: id, name: 'Привет МИР ガス', currency: 'USD' })],
      );

      const before = await client.query(
        "select search_text, search_text like '%привет%' as found from public.\"invoices\" where id = $1",
        [id],
      );
      assert.equal(before.rows[0]?.found, false, 'the old fold does not store Cyrillic words');

      const migration = fs.readFileSync(
        path.join(process.cwd(), 'supabase/migrations/20261229030000_search_fold_unicode_and_crm_grants.sql'),
        'utf8',
      );
      await client.query(migration);

      const afterRun = await client.query(
        "select search_text, search_text like '%привет мир%' as russian, search_text like '%カス%' as japanese from public.\"invoices\" where id = $1",
        [id],
      );
      assert.equal(afterRun.rows[0]?.russian, true, 'the rebuilt search_text finds the Cyrillic words');
      assert.equal(afterRun.rows[0]?.japanese, true, 'the rebuilt search_text folds and finds the Japanese words');
    } finally {
      await client.query('rollback').catch(() => { /* transaction may already be closed */ });
      client.release();
    }
  });
});
