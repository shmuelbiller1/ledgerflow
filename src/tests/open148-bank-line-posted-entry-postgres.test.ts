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
    // journal.bulk reaches the shared database handle, as the app does
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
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

  test('BL1b: a statement import stores a line matched to a draft entry as pending, with the draft as its suggestion', async () => {
    const line = (name: string, matched: string) => ({
      id: `${WS}_${name}`, importIdentity: `${WS}-${name}`, date: '2026-10-21', amountCents: WITHDRAWAL, status: 'matched', matchedTransactionId: matched,
    });
    const journal = (name: string, status: string) => ({
      id: `${WS}_${name}`, workspaceId: WS, date: '2026-10-21', description: name, currency: 'USD', type: 'actual', status,
      lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: WITHDRAWAL }],
    });
    const imported = await run('journal.bulk', {
      transactions: [journal('ai_draft', 'draft'), journal('reviewed', 'pending')],
      bankLines: [line('line_ai', `${WS}_ai_draft`), line('line_reviewed', `${WS}_reviewed`)],
    });
    assert.ok(imported.ok, JSON.stringify(imported));
    const aiLine = await row('bankLines', `${WS}_line_ai`);
    assert.equal(aiLine?.status, 'pending', 'a line whose entry is a draft does not count as matched');
    assert.equal(aiLine?.matchedTransactionId, `${WS}_ai_draft`, 'the draft stays attached as the suggestion');
    assert.equal((await row('transactions', `${WS}_ai_draft`))?.status, 'draft');
    const reviewedLine = await row('bankLines', `${WS}_line_reviewed`);
    assert.equal(reviewedLine?.status, 'matched', 'a line whose entry was reviewed is still matched');
    assert.equal(reviewedLine?.matchedTransactionId, `${WS}_reviewed`);
  });

  test('BL1b: clearing a draft or ghost entry against the bank is refused and writes nothing; undoing the mark still works', async () => {
    for (const kind of ['draft', 'ghost', 'deleted', 'void'] as const) {
      const id = `${WS}_${kind}`;
      const before = await row('transactions', id);
      const refused = await run('reconciliations.clear', { transactionIds: [`${WS}_posted`, id], clearanceDate: '2026-10-31' });
      assert.ok(!refused.ok, `${kind}: ${JSON.stringify(refused)}`);
      if (kind === 'void') {
        // refused before this change too: void and failed are locked statuses
        assert.equal(refused.status, 400, `${kind}: ${JSON.stringify(refused)}`);
        assert.match(String(refused.message), /locked/i, `${kind}: ${refused.message}`);
      } else {
        assert.equal(refused.status, 409, `${kind}: ${JSON.stringify(refused)}`);
        assert.equal(refused.message, `Transaction ${id} cannot be cleared: ${REFUSAL}`, kind);
      }
      assert.deepEqual(await row('transactions', id), before, `${kind}: entry unchanged`);
      assert.notEqual((await row('transactions', `${WS}_posted`))?.isCleared, true, `${kind}: the posted entry in the same batch was not cleared either`);
    }
    // clearing the mark again is always allowed, also on an unposted entry
    const undoDraft = await run('reconciliations.clear', { transactionIds: [`${WS}_draft`], cleared: false });
    assert.ok(undoDraft.ok, JSON.stringify(undoDraft));
    assert.equal((await row('transactions', `${WS}_draft`))?.isCleared, false);
    const ok = await run('reconciliations.clear', { transactionIds: [`${WS}_posted`], clearanceDate: '2026-10-31' });
    assert.ok(ok.ok, JSON.stringify(ok));
    assert.equal((await row('transactions', `${WS}_posted`))?.isCleared, true);
    const undo = await run('reconciliations.clear', { transactionIds: [`${WS}_posted`], cleared: false });
    assert.ok(undo.ok, JSON.stringify(undo));
    assert.equal((await row('transactions', `${WS}_posted`))?.isCleared, false);
  });

  test('BL1b: a batch edit cannot mark a draft or ghost entry cleared or reconciled; a posted entry can be', async () => {
    for (const kind of ['draft', 'ghost'] as const) {
      const id = `${WS}_${kind}`;
      for (const flags of [{ isCleared: true }, { isReconciled: true }, { reconciled: true }]) {
        const before = await row('transactions', id);
        const refused = await run('journal.batchupdate', { updates: [{ id: `${WS}_posted`, data: { notes: 'first row' } }, { id, data: flags }] });
        assert.ok(!refused.ok, `${kind} ${JSON.stringify(flags)}: ${JSON.stringify(refused)}`);
        assert.equal(refused.status, 409, `${kind}: ${JSON.stringify(refused)}`);
        assert.equal(refused.message, `Transaction ${id} cannot be cleared or reconciled: ${REFUSAL}`);
        assert.deepEqual(await row('transactions', id), before, `${kind}: entry unchanged`);
        assert.notEqual((await row('transactions', `${WS}_posted`))?.notes, 'first row', 'the earlier row in the batch was not written');
      }
    }
    const reviewed = await run('journal.batchupdate', { updates: [{ id: `${WS}_draft`, data: { isReviewed: true } }] });
    assert.ok(reviewed.ok, `a flag that does not clear the bank still works on a draft: ${JSON.stringify(reviewed)}`);
  });

  test('BL1b: no other write can turn on the cleared or reconciled flag of a draft or ghost entry', async () => {
    // journal.* commands take the workspace from the command; their input has no workspaceId
    const runJournal = (name: string, input: Record<string, unknown>) => commands.run(OWNER, WS, name, input);
    const message = (id: string) => `Transaction ${id} cannot be cleared or reconciled: ${REFUSAL}`;
    const refusedAndUnchanged = async (label: string, id: string, result: { ok: boolean; status?: number; message?: string }) => {
      assert.ok(!result.ok, `${label}: ${JSON.stringify(result)}`);
      assert.equal(result.status, 409, `${label}: ${JSON.stringify(result)}`);
      assert.equal(result.message, message(id), label);
    };
    for (const kind of ['draft', 'ghost'] as const) {
      const id = `${WS}_${kind}`;
      const stored = await row('transactions', id);
      assert.ok(stored);
      await refusedAndUnchanged(`${kind} journal.edit partial`, id, await runJournal('journal.edit', { id, partialUpdate: { isCleared: true } }));
      await refusedAndUnchanged(`${kind} journal.edit partial reconciled`, id, await runJournal('journal.edit', { id, partialUpdate: { reconciled: true, isReconciled: true } }));
      await refusedAndUnchanged(`${kind} journal.edit rewrite`, id, await runJournal('journal.edit', { id, transaction: { ...stored, id, isCleared: true } }));
      await refusedAndUnchanged(`${kind} reconcile updateTransaction`, id, await run('reconciliations.reconcile', { operations: [{ type: 'updateTransaction', id, data: { isCleared: true } }] }));
      assert.deepEqual(await row('transactions', id), stored, `${kind}: entry unchanged`);

      const newId = `${WS}_new_${kind}`;
      const fresh = entry(newId, { ...UNPOSTED[kind], id: newId, isCleared: true, reconciled: true });
      await refusedAndUnchanged(`${kind} journal.create`, newId, await runJournal('journal.create', { transaction: fresh }));
      await refusedAndUnchanged(`${kind} journal.bulk`, newId, await run('journal.bulk', { transactions: [fresh] }).then(r => (r.ok ? r : { ...r, message: (r as { error?: { error?: string } }).error?.error ?? r.message })));
      await refusedAndUnchanged(`${kind} reconcile createTransaction`, newId, await run('reconciliations.reconcile', { operations: [{ type: 'createTransaction', id: newId, data: fresh }] }));
      assert.equal(await row('transactions', newId), undefined, `${kind}: no new entry written`);
    }
    // a posted entry can still be created cleared, and a flag that was already on stays allowed
    const postedId = `${WS}_new_posted`;
    const created = await runJournal('journal.create', { transaction: entry(postedId, { id: postedId, isCleared: true }) });
    assert.ok(created.ok, JSON.stringify(created));
    assert.equal((await row('transactions', postedId))?.isCleared, true);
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
