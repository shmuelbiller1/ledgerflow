/**
 * CUR-4: the `transaction_lines` projection (and the restore check's in-memory fallback) converts a line that has
 * no `baseAmountCents` across minor-unit exponents, the CUR-1 rule. Worked by hand:
 *   EUR 10.00 = 1000 cents at 150 JPY/EUR in yen books  → 1000 × 150 × 10^(0−2) = 1500 yen (the bare rate gave 150000);
 *   EUR 10.00 = 1000 cents at 1.08 in USD books         → 1080 cents (unchanged);
 *   EUR 10.00 = 1000 cents at 0.33 KWD/EUR in KWD books → 1000 × 0.33 × 10^(3−2) = 3300 fils (the bare rate gave 330).
 * The database half (the SQL functions on real Postgres) is in supabase/tests/rls.test.sql, block "CUR-4".
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { RestoreError, verifyAndRebuildWorkspaceTransactionLines } from '../server/services/workspaceRestoreService';
import { MemoryDb } from './helpers/commandTestUtils';

const MIGRATION = 'supabase/migrations/20261202120000_cur4_projection_minor_unit_rate.sql';

async function booksWith(currency: string | undefined, lines: Array<Record<string, unknown>>, entry: Record<string, unknown>) {
  const db = new MemoryDb();
  await db.collection('workspaces').doc('ws_cur4').set(currency ? { name: 'CUR-4', currency } : { name: 'CUR-4' });
  await db.collection('transactions').doc('tx_cur4').set({ workspaceId: 'ws_cur4', date: '2026-12-01', status: 'completed', ...entry, lines });
  return db;
}

describe('CUR-4: the projection converts with rate × 10^(books digits − entry digits)', () => {
  test('a balanced EUR entry in yen books nets to zero (both sides shift the same way)', async () => {
    const db = await booksWith('JPY', [{ accountId: 'exp', amountCents: 1000 }, { accountId: 'bank', amountCents: -1000 }], { currency: 'EUR', exchangeRate: 150 });
    const check = await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4');
    assert.deepEqual([check.projectedLines, check.postableNetBaseCents], [2, 0]);
  });

  test('a EUR line against a yen line is measured in yen: 1000 cents at 150 is 1500 yen, so −1500 balances', async () => {
    // the bare rate made the EUR line 150000 and this entry 148500 out of balance
    const db = await booksWith('JPY', [
      { accountId: 'exp', amountCents: 1000 },
      { accountId: 'bank', amountCents: -1500, exchangeRate: 1 },
    ], { currency: 'EUR', exchangeRate: 150 });
    const check = await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4');
    assert.equal(check.postableNetBaseCents, 0);
  });

  test('the same entry in KWD books: 1000 cents at 0.33 is 3300 fils', async () => {
    const db = await booksWith('KWD', [
      { accountId: 'exp', amountCents: 1000 },
      { accountId: 'bank', amountCents: -3300, exchangeRate: 1 },
    ], { currency: 'EUR', exchangeRate: 0.33 });
    assert.equal((await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4')).postableNetBaseCents, 0);
  });

  test('USD books are unchanged: 1000 cents at 1.08 is 1080 cents', async () => {
    const db = await booksWith('USD', [
      { accountId: 'exp', amountCents: 1000 },
      { accountId: 'bank', amountCents: -1080, exchangeRate: 1 },
    ], { currency: 'EUR', exchangeRate: 1.08 });
    assert.equal((await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4')).postableNetBaseCents, 0);
  });

  test('an old workspace with no currency is in USD; a yen entry at 0.0067 is 670000 cents for ¥1,000,000', async () => {
    const db = await booksWith(undefined, [
      { accountId: 'exp', amountCents: 1_000_000 },
      { accountId: 'bank', amountCents: -670_000, exchangeRate: 1 },
    ], { currency: 'JPY', exchangeRate: 0.0067 });
    assert.equal((await verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4')).postableNetBaseCents, 0);
  });

  test('a real imbalance is still refused (the conversion does not hide drift)', async () => {
    const db = await booksWith('JPY', [
      { accountId: 'exp', amountCents: 1000 },
      { accountId: 'bank', amountCents: -1490, exchangeRate: 1 },
    ], { currency: 'EUR', exchangeRate: 150 });
    await assert.rejects(() => verifyAndRebuildWorkspaceTransactionLines(db as never, 'ws_cur4'),
      (err: unknown) => err instanceof RestoreError && /do not balance: they are off by 10 in/.test(err.message));
  });

  test('the migration is new (the applied DB-1 migration is not edited), reads the books currency and re-runs the backfill', () => {
    const sql = fs.readFileSync(path.join(process.cwd(), MIGRATION), 'utf8');
    assert.match(sql, /create or replace function public\.lf_extract_transaction_lines_in\(tx_id text, ws text, data jsonb, books_currency text\)/);
    assert.match(sql, /public\.lf_currency_digits\(tx_currency\)/);
    assert.match(sql, /if line_rate <> 1 and digit_shift <> 0 then\s+line_rate := line_rate \* power\(10::numeric, digit_shift\);/);
    assert.match(sql, /from sandbox_read\.workspaces w/, 'sandbox rows read the sandbox view of the workspace, as the balance trigger does');
    assert.match(sql, /select public\.lf_rebuild_workspace_transaction_lines\(null\);\s*$/);
    const db1 = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261130020000_db1_projections_and_extension_records.sql'), 'utf8');
    assert.match(db1, /base_amt := floor\(amt::numeric \* line_rate \+ 0\.5\)::bigint;/, 'the applied migration stays as it ran');
  });
});
