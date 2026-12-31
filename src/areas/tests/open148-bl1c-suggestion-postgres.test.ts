/**
 * #1329 BL1c against real migrated PostgreSQL: a bank line imported with an AI categorisation is pending,
 * with the draft entry as its suggestion (BL1b). When that line is matched to a different entry by any
 * path — "create entry & match" (reconcile createTransaction), matching an existing entry (reconcile or
 * the single-line update), splitting the line, or paying a bill from it — the suggested draft is voided
 * in the same transaction, so approving it later cannot book the same money twice. A posted entry,
 * another workspace's draft, and a draft the same request changes itself are never touched.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { pgWorkspaceCommands } from './helpers/pgWriteBoundary';

describe('BL1c a replaced bank-line suggestion is voided (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `bl1c_${crypto.randomBytes(5).toString('hex')}`;
  const OTHER_WS = `${WS}_other`;
  const OWNER = 'bl1c-owner';
  const BANK = `${WS}_bank`;
  const SUPPLIES = `${WS}_supplies`;
  const PAYABLE = `${WS}_ap`;
  // −$50.00 in USD cents
  const WITHDRAWAL = -5000;
  let client: pg.Client;
  let commands: ReturnType<typeof pgWorkspaceCommands>;

  const row = async (table: string, id: string) =>
    (await client.query<{ data: Record<string, unknown> }>(`select data from public."${table}" where id = $1`, [id])).rows[0]?.data;
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({
    workspaceId: WS, uid: OWNER, date: '2026-10-18', description: id, currency: 'USD', type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: WITHDRAWAL }], ...extra,
  });
  const run = (name: string, input: Record<string, unknown>) => commands.run(OWNER, WS, name, { workspaceId: WS, ...input });

  /** A pending line whose suggestion is a fresh draft of `workspace` (this one unless given). */
  async function suggestedLine(name: string, opts: { draftWorkspace?: string; draftStatus?: string } = {}) {
    const line = `${WS}_line_${name}`;
    const draft = `${WS}_draft_${name}`;
    await client.query('insert into public.transactions (id, data) values ($1, $2)', [draft, entry(draft, {
      status: opts.draftStatus ?? 'draft', workspaceId: opts.draftWorkspace ?? WS,
    })]);
    await client.query('insert into public."bankLines" (id, data) values ($1, $2)', [line, {
      workspaceId: WS, accountId: BANK, date: '2026-10-20', status: 'pending', amountCents: WITHDRAWAL, currency: 'USD', matchedTransactionId: draft,
    }]);
    return { line, draft };
  }
  async function posted(name: string) {
    const id = `${WS}_posted_${name}`;
    await client.query('insert into public.transactions (id, data) values ($1, $2)', [id, entry(id)]);
    return id;
  }
  const assertRetired = async (draft: string, line: string) => {
    const stored = await row('transactions', draft);
    assert.equal(stored?.status, 'void', `${draft} voided`);
    assert.match(String(stored?.voidedReason), new RegExp(`bank line ${line} was matched to another entry`));
    assert.equal((stored?.lines as unknown[] | undefined)?.length, 2, 'its lines are kept as they were');
  };

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    commands = pgWorkspaceCommands();
    for (const id of [WS, OTHER_WS]) {
      await client.query('insert into public.workspaces (id, data) values ($1, $2)', [id, {
        uid: OWNER, name: 'BL1c Postgres', currency: 'USD', members: [OWNER], roles: { [OWNER]: 'owner' },
      }]);
    }
    await client.query('insert into public."chartAccounts" (id, data) values ($1, $2), ($3, $4), ($5, $6)', [
      BANK, { workspaceId: WS, name: 'Checking', type: 'asset', category: 'Cash', subtype: 'Checking' },
      SUPPLIES, { workspaceId: WS, name: 'Supplies', type: 'expense', category: 'Expense' },
      PAYABLE, { workspaceId: WS, name: 'Accounts Payable', type: 'liability', category: 'Accounts Payable' },
    ]);
  });

  after(async () => {
    await commands?.close();
    if (!client) return;
    for (const ws of [WS, OTHER_WS]) {
      for (const table of ['auditLogs', 'outboxEvents', 'payments', 'bills', 'bankLines', 'transactions', 'chartAccounts']) {
        await client.query(`delete from public."${table}" where workspace_id = $1`, [ws]);
      }
      await client.query('delete from public.workspaces where id = $1', [ws]);
    }
    await client.end();
  });

  test('create entry & match: the new entry clears the line and the suggested draft is voided', async () => {
    const { line, draft } = await suggestedLine('create');
    const newId = `${WS}_created`;
    const result = await run('reconciliations.reconcile', { operations: [
      { type: 'createTransaction', id: newId, data: entry(newId, { id: newId, status: 'reconciled' }) },
      { type: 'updateBankLine', id: line, data: { status: 'matched', matchedTransactionId: newId } },
    ] });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal((await row('bankLines', line))?.matchedTransactionId, newId);
    assert.equal((await row('transactions', newId))?.status, 'reconciled');
    await assertRetired(draft, line);
  });

  test('matching an existing posted entry, in a batch or on its own, voids the suggestion', async () => {
    const batch = await suggestedLine('batch');
    const target = await posted('batch');
    const viaBatch = await run('reconciliations.reconcile', { operations: [
      { type: 'updateBankLine', id: batch.line, data: { status: 'matched', matchedTransactionId: target } },
      { type: 'updateTransaction', id: target, data: { status: 'reconciled' } },
    ] });
    assert.ok(viaBatch.ok, JSON.stringify(viaBatch));
    await assertRetired(batch.draft, batch.line);

    const single = await suggestedLine('single');
    const other = await posted('single');
    const viaSingle = await run('reconciliations.bankline', { id: single.line, data: { status: 'matched', matchedTransactionId: other } });
    assert.ok(viaSingle.ok, JSON.stringify(viaSingle));
    assert.equal((await row('bankLines', single.line))?.status, 'matched');
    await assertRetired(single.draft, single.line);
  });

  test('audit: one batch that edits the suggested draft and matches its line elsewhere is refused', async () => {
    const { line, draft } = await suggestedLine('editboth');
    const target = await posted('editboth');
    const refused = await run('reconciliations.reconcile', { operations: [
      { type: 'updateTransaction', id: draft, data: { isCleared: false } },
      { type: 'updateBankLine', id: line, data: { status: 'matched', matchedTransactionId: target } },
    ] });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal((await row('bankLines', line))?.status, 'pending');
    assert.equal((await row('transactions', draft))?.status, 'draft');

    // the same with an empty edit of the draft, in either order
    for (const order of ['draft-first', 'line-first'] as const) {
      const pair = await suggestedLine(`empty-${order}`);
      const other = await posted(`empty-${order}`);
      const edit = { type: 'updateTransaction', id: pair.draft, data: {} };
      const match = { type: 'updateBankLine', id: pair.line, data: { status: 'matched', matchedTransactionId: other } };
      const result = await run('reconciliations.reconcile', { operations: order === 'draft-first' ? [edit, match] : [match, edit] });
      assert.equal(result.ok, false, `${order}: ${JSON.stringify(result)}`);
      assert.equal(result.status, 409, `${order}: ${JSON.stringify(result)}`);
      assert.equal((await row('bankLines', pair.line))?.status, 'pending');
      assert.equal((await row('transactions', pair.draft))?.status, 'draft');
    }
  });

  test('splitting the line voids the suggestion', async () => {
    const { line, draft } = await suggestedLine('split');
    const result = await run('reconciliations.banklinesplit', { id: line, splits: [{ accountId: SUPPLIES, amountCents: 3000 }, { accountId: SUPPLIES, amountCents: 2000 }] });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal((await row('bankLines', line))?.status, 'matched');
    await assertRetired(draft, line);
  });

  test('paying a bill from the line voids the suggestion', async () => {
    const { line, draft } = await suggestedLine('pay');
    const bill = `${WS}_bill`;
    await client.query('insert into public.bills (id, data) values ($1, $2)', [bill, {
      workspaceId: WS, uid: OWNER, number: 'B-1', vendorId: `${WS}_vendor`, vendorName: 'Paper Ltd', amountCents: 5000, status: 'approved',
      date: '2026-10-01', dueDate: '2026-10-31', currency: 'USD', exchangeRate: 1, apAccountId: PAYABLE, amountPaidCents: 0, splits: [{ accountId: SUPPLIES, amountCents: 5000 }],
    }]);
    const result = await run('reconciliations.banklinepay', { id: line, allocations: [{ documentId: bill, amountCents: 5000 }] });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal((await row('bankLines', line))?.status, 'matched');
    await assertRetired(draft, line);
  });

  test('only a draft of this workspace is retired; a posted suggestion, another workspace and an unchanged match are left alone', async () => {
    const postedSuggestion = await suggestedLine('posted', { draftStatus: 'completed' });
    const target = await posted('posted');
    const ok = await run('reconciliations.bankline', { id: postedSuggestion.line, data: { status: 'matched', matchedTransactionId: target } });
    assert.ok(ok.ok, JSON.stringify(ok));
    assert.equal((await row('transactions', postedSuggestion.draft))?.status, 'completed', 'a posted entry is never voided here');

    const foreign = await suggestedLine('foreign', { draftWorkspace: OTHER_WS });
    const before = await row('transactions', foreign.draft);
    const target2 = await posted('foreign');
    const ok2 = await run('reconciliations.bankline', { id: foreign.line, data: { status: 'matched', matchedTransactionId: target2 } });
    assert.ok(ok2.ok, JSON.stringify(ok2));
    assert.deepEqual(await row('transactions', foreign.draft), before, 'another workspace\'s row is not changed');

    // a note on the line, or moving the suggestion to another draft, does not retire anything
    const kept = await suggestedLine('kept');
    const noted = await run('reconciliations.bankline', { id: kept.line, data: { notes: 'checked' } });
    assert.ok(noted.ok, JSON.stringify(noted));
    assert.equal((await row('transactions', kept.draft))?.status, 'draft');
  });

  test('a refused match retires nothing', async () => {
    const { line, draft } = await suggestedLine('refused');
    const otherDraft = `${WS}_another_draft`;
    await client.query('insert into public.transactions (id, data) values ($1, $2)', [otherDraft, entry(otherDraft, { status: 'draft' })]);
    const refused = await run('reconciliations.bankline', { id: line, data: { status: 'matched', matchedTransactionId: otherDraft } });
    assert.ok(!refused.ok, JSON.stringify(refused));
    assert.equal(refused.status, 409);
    assert.equal((await row('transactions', draft))?.status, 'draft', 'the suggestion is still there');
    assert.equal((await row('bankLines', line))?.status, 'pending');
  });
});
