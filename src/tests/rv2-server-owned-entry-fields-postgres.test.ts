/**
 * RV2 (#1322, OPEN-556) against real migrated PostgreSQL: `reversalEventId` (the entry was already undone) and
 * `parentEventId` (the entry corrects another) are set only by the server. A hand-made entry sent through
 * journal.create, journal.bulk, a reconcile createTransaction or a reversal's replacement keeps neither, so it can still be reversed, and
 * journal.edit keeps both as stored. A
 * replacement keeps no source-document link either, so it is never taken for that document's own posting.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { pgWorkspaceCommands } from './helpers/pgWriteBoundary';
import { seedBankAndSupplies } from './helpers/pgLedgerFixture';

describe('RV2 server-owned entry fields (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const WS = `rv2_${crypto.randomBytes(5).toString('hex')}`;
  const OWNER = 'rv2-owner';
  const BANK = `${WS}_bank`;
  const SUPPLIES = `${WS}_supplies`;
  let client: pg.Client;
  let commands: ReturnType<typeof pgWorkspaceCommands>;

  const row = async (table: string, id: string) =>
    (await client.query<{ data: Record<string, unknown> }>(`select data from public."${table}" where id = $1`, [id])).rows[0]?.data;
  // $50.00 in USD cents
  const entry = (id: string, extra: Record<string, unknown> = {}) => ({
    id: `${WS}_${id}`, workspaceId: WS, date: '2026-10-18', description: id, currency: 'USD', exchangeRate: 1, type: 'actual', status: 'completed',
    totalAmountCents: 5000, lines: [{ accountId: SUPPLIES, amountCents: 5000 }, { accountId: BANK, amountCents: -5000 }], ...extra,
  });
  const forged = { reversalEventId: 'somebody-elses-reversal', parentEventId: 'somebody-elses-entry' };
  // journal.bulk and reconcile name their workspace in the input; journal.create and journal.reverse take it from the command
  const run = (name: string, input: Record<string, unknown>) =>
    commands.run(OWNER, WS, name, ['journal.bulk', 'reconciliations.reconcile'].includes(name) ? { workspaceId: WS, ...input } : input);
  const reverse = (id: string, extra: Record<string, unknown> = {}) =>
    run('journal.reverse', { id, reversalDate: '2026-10-25', reason: 'Wrong account', ...extra });

  before(async () => {
    // journal.bulk reaches the shared database handle, as the app does
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    commands = pgWorkspaceCommands();
    await seedBankAndSupplies(client, WS, OWNER, 'RV2 Postgres');
  });

  after(async () => {
    await commands?.close();
    if (!client) return;
    for (const table of ['auditLogs', 'outboxEvents', 'transactions', 'chartAccounts']) {
      await client.query(`delete from public."${table}" where workspace_id = $1`, [WS]);
    }
    await client.query('delete from public.workspaces where id = $1', [WS]);
    await client.end();
  });

  test('journal.create drops a sent reversalEventId and parentEventId, and the entry can be reversed', async () => {
    const created = await run('journal.create', { transaction: entry('created', forged) });
    assert.ok(created.ok, JSON.stringify(created));
    const saved = await row('transactions', `${WS}_created`);
    assert.ok(saved, 'entry saved');
    assert.equal(saved.reversalEventId, undefined);
    assert.equal(saved.parentEventId, undefined);
    const reversed = await reverse(`${WS}_created`);
    assert.ok(reversed.ok, JSON.stringify(reversed));
  });

  test('journal.bulk drops them too', async () => {
    const bulk = await run('journal.bulk', { transactions: [entry('bulk', forged)] });
    assert.ok(bulk.ok, JSON.stringify(bulk));
    const saved = await row('transactions', `${WS}_bulk`);
    assert.ok(saved, 'entry saved');
    assert.equal(saved.reversalEventId, undefined);
    assert.equal(saved.parentEventId, undefined);
  });

  test('a replacement keeps neither forged field: it points at the entry it corrects and can itself be reversed', async () => {
    const created = await run('journal.create', { transaction: entry('original') });
    assert.ok(created.ok, JSON.stringify(created));
    const result = await reverse(`${WS}_original`, { replacement: { ...entry('replacement'), ...forged } });
    assert.ok(result.ok, JSON.stringify(result));
    const replacement = await row('transactions', `${WS}_replacement`);
    assert.ok(replacement, 'replacement saved');
    assert.equal(replacement.reversalEventId, undefined, 'not born already reversed');
    assert.equal(replacement.parentEventId, `${WS}_original`, 'the server sets the corrected entry');
    const again = await reverse(`${WS}_replacement`);
    assert.ok(again.ok, `the replacement can be reversed: ${JSON.stringify(again)}`);
  });

  test('a replacement keeps no source-document link, so it is not taken for that document\'s posting', async () => {
    const links = { invoiceId: 'inv-1', billId: 'bill-1', expenseId: 'exp-1', depositId: 'dep-1', estimateId: 'est-1', purchaseOrderId: 'po-1' };
    const created = await run('journal.create', { transaction: entry('doc_original') });
    assert.ok(created.ok, JSON.stringify(created));
    const result = await reverse(`${WS}_doc_original`, { replacement: entry('doc_replacement', { metadata: { ...links, type: 'bill-accrual', memo: 'keep me' } }) });
    assert.ok(result.ok, JSON.stringify(result));
    const saved = await row('transactions', `${WS}_doc_replacement`);
    assert.ok(saved, 'replacement saved');
    const metadata = saved.metadata as Record<string, unknown>;
    for (const key of Object.keys(links)) assert.equal(metadata[key], undefined, `${key} dropped`);
    assert.equal(metadata.memo, 'keep me');
    const again = await reverse(`${WS}_doc_replacement`);
    assert.ok(again.ok, `the replacement is not a document posting, so it can be reversed: ${JSON.stringify(again)}`);
  });

  test('journal.edit can neither set nor clear them: a partial update or a full rewrite keeps them as stored', async () => {
    const created = await run('journal.create', { transaction: entry('edited') });
    assert.ok(created.ok, JSON.stringify(created));
    const id = `${WS}_edited`;
    const partial = await run('journal.edit', { id, partialUpdate: { ...forged, 'parentEventId.x': 'y', 'reversalEventId.x': 'y', notes: 'checked' } });
    assert.ok(partial.ok, JSON.stringify(partial));
    let saved = await row('transactions', id);
    assert.equal(saved.reversalEventId, undefined, 'partial update cannot mark it reversed');
    assert.equal(saved.parentEventId, undefined);
    assert.equal(saved.notes, 'checked', 'the rest of the update is written');

    const reversed = await reverse(id);
    assert.ok(reversed.ok, JSON.stringify(reversed));
    const mark = (await row('transactions', id)).reversalEventId;
    assert.ok(mark, 'reversing marks the entry');
    const cleared = await run('journal.edit', { id, partialUpdate: { reversalEventId: null, notes: 'again' } });
    assert.ok(cleared.ok, JSON.stringify(cleared));
    assert.equal((await row('transactions', id)).reversalEventId, mark, 'partial update cannot clear the mark');
    const { reversalEventId: _dropped, ...rest } = await row('transactions', id);
    const rewrite = await run('journal.edit', { id, transaction: { ...rest, id, description: 'rewritten', parentEventId: 'somebody-elses-entry' } });
    assert.ok(rewrite.ok, JSON.stringify(rewrite));
    saved = await row('transactions', id);
    assert.equal(saved.description, 'rewritten');
    assert.equal(saved.reversalEventId, mark, 'a full rewrite keeps the mark it did not send');
    assert.equal(saved.parentEventId, undefined, 'a full rewrite cannot tie it to another entry');
    const twice = await reverse(id);
    assert.ok(!twice.ok, `still cannot be reversed twice: ${JSON.stringify(twice)}`);
  });

  test('a reconcile createTransaction drops them too, and the entry can be reversed', async () => {
    const id = `${WS}_reconciled`;
    const created = await run('reconciliations.reconcile', { operations: [{ type: 'createTransaction', id, data: entry('reconciled', forged) }] });
    assert.ok(created.ok, JSON.stringify(created));
    const saved = await row('transactions', id);
    assert.ok(saved, 'entry saved');
    assert.equal(saved.reversalEventId, undefined);
    assert.equal(saved.parentEventId, undefined);
    const reversed = await reverse(id);
    assert.ok(reversed.ok, JSON.stringify(reversed));
  });
});
