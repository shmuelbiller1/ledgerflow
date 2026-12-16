/**
 * OPEN-148 (BL1) against real migrated PostgreSQL: the registered reconciliation commands refuse to clear a
 * bank line with an entry that is not posted, and the refusal leaves the saved rows exactly as they were.
 * The MemoryDb cases are in open148-bank-line-posted-entry.test.ts; this file proves the persisted result
 * through the real transaction runner (AGENTS.md: real-database tests for anything saved).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { pgWorkspaceCommands } from './helpers/pgWriteBoundary';

describe('OPEN-148 bank line clears only a posted entry (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `open148_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'open148-owner';
  const BANK = `${WS}_bank`;
  const SUPPLIES = `${WS}_supplies`;
  const LINE = `${WS}_line`;
  // −$50.00 in USD cents
  const WITHDRAWAL = -5000;
  let client: pg.Client;
  let commands: ReturnType<typeof pgWorkspaceCommands>;

  const row = async (table: string, id: string) =>
    (await client.query<{ data: Record<string, unknown> }>(`select data from public."${table}" where id = $1`, [id])).rows[0]?.data;
  const entry = (id: string, extra: Record<string, unknown>) => ({
    workspaceId: WS, uid: OWNER, date: '2026-10-18', description: id, currency: 'USD', type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: WITHDRAWAL }], ...extra,
  });
  const UNPOSTED: Record<string, Record<string, unknown>> = {
    void: { status: 'void' },
    draft: { status: 'draft' },
    deleted: { status: 'failed', deletedAt: '2026-10-19T00:00:00Z' },
    ghost: { metadata: { isGhost: true } },
  };
  const REFUSAL = 'Only a posted entry can clear a bank line. This entry is void, a draft, deleted or a simulation: match the posted entry instead.';
  const run = (name: string, input: Record<string, unknown>) => commands.run(OWNER, WS, name, { workspaceId: WS, ...input });

  before(async () => {
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    commands = pgWorkspaceCommands();
    await client.query('insert into public.workspaces (id, data) values ($1, $2)', [WS, {
      uid: OWNER, name: 'BL1 Postgres', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' },
    }]);
    await client.query('insert into public."chartAccounts" (id, data) values ($1, $2), ($3, $4)', [
      BANK, { workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash' },
      SUPPLIES, { workspaceId: WS, name: 'Supplies', type: 'expense', category: 'Expense' },
    ]);
    await client.query('insert into public."bankLines" (id, data) values ($1, $2)', [LINE, {
      workspaceId: WS, accountId: BANK, date: '2026-10-20', status: 'pending', amountCents: WITHDRAWAL, currency: 'USD',
    }]);
    await client.query('insert into public.transactions (id, data) values ($1, $2)', [`${WS}_posted`, entry(`${WS}_posted`, {})]);
    for (const [kind, extra] of Object.entries(UNPOSTED)) {
      await client.query('insert into public.transactions (id, data) values ($1, $2)', [`${WS}_${kind}`, entry(`${WS}_${kind}`, extra)]);
    }
  });

  after(async () => {
    await commands?.close();
    if (!client) return;
    for (const table of ['auditLogs', 'outboxEvents', 'reconciliations', 'bankLines', 'transactions', 'chartAccounts']) {
      await client.query(`delete from public."${table}" where workspace_id = $1`, [WS]);
    }
    await client.query('delete from public.workspaces where id = $1', [WS]);
    await client.end();
  });

  test('single-line match refuses each unposted entry and saves nothing', async () => {
    const lineBefore = await row('bankLines', LINE);
    for (const kind of Object.keys(UNPOSTED)) {
      const id = `${WS}_${kind}`;
      const entryBefore = await row('transactions', id);
      const refused = await run('reconciliations.bankline', { id: LINE, data: { status: 'matched', matchedTransactionId: id } });
      assert.ok(!refused.ok, `${kind}: ${JSON.stringify(refused)}`);
      assert.equal(refused.status, 409, kind);
      assert.equal(refused.message, REFUSAL);
      assert.deepEqual(await row('bankLines', LINE), lineBefore, `${kind}: saved line unchanged`);
      assert.deepEqual(await row('transactions', id), entryBefore, `${kind}: saved entry unchanged`);
    }
  });

  test('a batch with a valid operation before the refused match writes nothing; the valid request then succeeds', async () => {
    const lineBefore = await row('bankLines', LINE);
    const postedBefore = await row('transactions', `${WS}_posted`);
    const refused = await run('reconciliations.reconcile', { operations: [
      { id: `${WS}_posted`, type: 'updateTransaction', data: { status: 'reconciled' } },
      { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: `${WS}_draft` } },
      { id: `${WS}_draft`, type: 'updateTransaction', data: { status: 'reconciled' } },
    ] });
    assert.ok(!refused.ok, JSON.stringify(refused));
    assert.equal(refused.status, 409);
    assert.equal(refused.message, REFUSAL);
    assert.deepEqual(await row('bankLines', LINE), lineBefore, 'line unchanged');
    assert.deepEqual(await row('transactions', `${WS}_posted`), postedBefore, 'the earlier valid operation was not saved');
    assert.equal((await row('transactions', `${WS}_draft`))?.status, 'draft', 'the draft was not revived');

    const ok = await run('reconciliations.reconcile', { operations: [
      { id: LINE, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: `${WS}_posted` } },
      { id: `${WS}_posted`, type: 'updateTransaction', data: { status: 'reconciled' } },
    ] });
    assert.ok(ok.ok, JSON.stringify(ok));
    assert.equal((await row('bankLines', LINE))?.status, 'matched');
    assert.equal((await row('bankLines', LINE))?.matchedTransactionId, `${WS}_posted`);
    assert.equal((await row('transactions', `${WS}_posted`))?.status, 'reconciled');
  });

  test('completing a reconciliation with a deleted or ghost entry is refused and leaves no record', async () => {
    for (const kind of ['deleted', 'ghost']) {
      const id = `${WS}_${kind}`;
      const entryBefore = await row('transactions', id);
      const refused = await run('reconciliations.complete', {
        accountId: BANK, statementDate: '2026-10-31', statementBalanceCents: WITHDRAWAL, reconciledTransactionIds: [id],
      });
      assert.ok(!refused.ok, `${kind}: ${JSON.stringify(refused)}`);
      assert.equal(refused.status, 409, kind);
      assert.equal(refused.message, `Transaction ${id} cannot clear account ${BANK}: ${REFUSAL}`, kind);
      assert.deepEqual(await row('transactions', id), entryBefore, `${kind}: entry not marked`);
      const records = await client.query('select count(*)::int as count from public.reconciliations where workspace_id = $1', [WS]);
      assert.equal(records.rows[0].count, 0, `${kind}: no reconciliation record`);
    }
  });
});
