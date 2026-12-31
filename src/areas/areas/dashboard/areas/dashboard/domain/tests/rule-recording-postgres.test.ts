/**
 * An approved bank rule records alone (docs/PLAN.md §20) on real PostgreSQL: once, in the right accounts and currency, marked,
 * and only while the rule, the switch, the line and the people are what they were when an owner said yes.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { autoRuleUpdateCommand } from '../server/commands/autoRules';
import { journalReverseCommand } from '../server/commands/journalReverse';
import { bankLineSplitCommand } from '../areas/banking/commands/reconciliations';
import { ruleRecordAloneCommand } from '../server/commands/ruleRecording';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { syntheticReq } from '../server/services/agentRunWorkerSupport';
import { findBankLineMatches } from '../areas/banking/server/bankLineMatchService';
import { recordByRuleAlone, recordClearMatches } from '../server/services/matchRecordingService';
import { whoDidWhat } from '../server/services/whoDidWhatService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { mayRecordByRule } from '../areas/banking/domain/bankLineRules';
import { recordMatchesOn } from '../lib/scheduledWork';

const url = process.env.LF_TEST_DATABASE_URL;
const TABLES = ['bankLines', 'autoRules', 'bills', 'vendors', 'chartAccounts', 'transactions', 'notifications', 'outboxEvents', 'auditLogs'];
type Row = Record<string, unknown>;

describe('an approved bank rule on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const made: string[] = [];
  before(() => { db = new Firestore({ connectionString: url, max: 6 }); });
  after(async () => {
    for (const table of TABLES) await db.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = any($1)`, [made]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [made]);
    await db.terminate();
  });

  async function books(currency = 'USD', over: Row = {}) {
    const id = `ruled-${randomUUID()}`; const owner = `${id}-owner`; const keeper = `${id}-keeper`;
    made.push(id);
    const put = (table: string, name: string, row: Row) => db.doc(`${table}/${id}-${name}`).set({ id: `${id}-${name}`, workspaceId: id, ...row });
    await db.doc(`workspaces/${id}`).set({ uid: owner, name: 'Juniper Pottery Studio', members: [owner, keeper], roles: { [owner]: 'owner', [keeper]: 'bookkeeper' }, currency, timezone: 'UTC',
      scheduledWorkflows: { recordMatches: { enabled: true, byUid: owner, at: '2026-12-01T00:00:00.000Z', askAboveCents: 100_000, currency } }, ...over });
    for (const [name, code, title, type, category] of [['cash', '1000', 'Operating bank', 'asset', 'Cash'], ['phone', '6100', 'Phone', 'expense', 'Expense'], ['travel', '6200', 'Travel', 'expense', 'Expense']]) {
      await put('chartAccounts', name, { code, name: title, type, category, balanceCents: 0 });
    }
    await put('vendors', 'nw', { name: 'Northwind Telecom' });
    await put('autoRules', 'r', { uid: owner, name: 'Phone company', condition: { descriptionContains: 'NORTHWIND' }, action: { targetAccountId: `${id}-phone`, contactId: `${id}-nw`, targetDimensions: { location: 'studio' }, addTags: ['utilities'] }, confidence: 1, isHardened: true });
    const line = (name: string, cents: number, row: Row = {}) => put('bankLines', name, { date: '2026-12-10', description: 'CARD NORTHWIND TELECOM', status: 'pending', amountCents: cents, accountId: `${id}-cash`, source: 'plaid', ...row });
    const read = async (path: string) => (await db.doc(path).get()).data() as Row;
    const entries = async () => (await db.collection('transactions').where('workspaceId', '==', id).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }) as Row);
    const command = (definition: unknown, input: Row, who = owner) => runRegisteredCommand(syntheticReq(who, `k:${randomUUID()}`, input), { definition: definition as never, workspaceId: id, input }, { getDb: () => db });
    const approve = (who = owner, on = true) => command(ruleRecordAloneCommand, { id: `${id}-r`, on }, who);
    const found = async () => (await findBankLineMatches(db, id, await read(`workspaces/${id}`))).ruled;
    return { id, owner, keeper, put, line, read, entries, command, approve, found, on: { enabled: true, byUid: owner, at: '2026-12-01T00:00:00.000Z', askAboveCents: 100_000, currency } as const, of: (table: string, name: string) => read(`${table}/${id}-${name}`) };
  }
  const daily = () => recordClearMatches(db);

  for (const currency of ['USD', 'JPY', 'KWD']) test(`${currency} books: a covered line is recorded once, to the rule’s account, with its labels, marked and told`, { timeout: 60_000 }, async () => {
    const b = await books(currency);
    await b.line('a', -4_501);
    await daily();
    assert.equal((await b.entries()).length, 0, 'nobody approved the rule yet');
    assert.equal((await b.approve()).ok, true);
    await daily(); await daily();
    const [entry, ...rest] = await b.entries();
    assert.equal(rest.length, 0);
    const lines = entry.lines as Array<{ accountId: string; amountCents: number; dimensions?: Row }>;
    assert.deepEqual(lines.map(row => [row.accountId, row.amountCents]), [[`${b.id}-cash`, -4_501], [`${b.id}-phone`, 4_501]]);
    assert.equal(lines[1].dimensions?.location, 'studio');
    assert.deepEqual([entry.currency, entry.payee, String(entry.date).slice(0, 10), entry.tags], [currency, 'Northwind Telecom', '2026-12-10', ['utilities']]);
    const origin = entry.entryOrigin as Row;
    assert.deepEqual([origin.via, origin.switchedOnBy, origin.rule], ['auto_rule', b.owner, { id: `${b.id}-r`, name: 'Phone company', approvedBy: b.owner }]);
    const line = await b.of('bankLines', 'a');
    assert.deepEqual([line.status, line.matchedTransactionId, (line.recordedAlone as Row).ruleId], ['matched', entry.id, `${b.id}-r`]);
    const said = (await db.collection('notifications').where('workspaceId', '==', b.id).get()).docs.map(doc => doc.data()).filter(row => row.uid === b.owner).map(row => row.title);
    assert.deepEqual(said, ['1 bank line was recorded by a rule you approved']);
  });

  test('only an owner approves; a bookkeeper who then changes the rule ends the approval', { timeout: 60_000 }, async () => {
    const b = await books();
    assert.equal((await b.approve(b.keeper)).ok, false);
    assert.equal((await b.of('autoRules', 'r')).recordAlone ?? null, null);
    await b.approve();
    await b.line('a', -4_500);
    assert.equal((await b.found()).length, 1);
    assert.equal((await b.command(autoRuleUpdateCommand, { id: `${b.id}-r`, data: { action: { targetAccountId: `${b.id}-travel` } } }, b.keeper)).ok, true);
    assert.deepEqual(await b.found(), []);
    await daily();
    assert.equal((await b.entries()).length, 0);
  });

  test('a browser has no right to write a rule, so an approval cannot be made up there', async () => {
    const { rows } = await db.pool.query(`select has_table_privilege('authenticated', 'public."autoRules"', 'insert, update, delete') as may`);
    assert.equal(rows[0].may, false);
  });

  test('above the owner’s amount, with the switch off, or approved by someone who is no longer an owner: nothing', { timeout: 60_000 }, async () => {
    const [above, off, left] = await Promise.all([books(), books('USD', { scheduledWorkflows: {} }), books()]);
    for (const b of [above, off, left]) { await b.approve(); await b.line('a', b === above ? -100_001 : -4_500); }
    const rule = await left.of('autoRules', 'r');
    await db.doc(`autoRules/${left.id}-r`).set({ ...rule, recordAlone: { ...(rule.recordAlone as Row), byUid: left.keeper } });
    await daily();
    for (const b of [above, off, left]) assert.equal((await b.entries()).length, 0);
  });

  test('two workers at once record it once', { timeout: 60_000 }, async () => {
    const b = await books(); await b.approve(); await b.line('a', -4_500);
    const [found] = await b.found();
    const both = await Promise.all([1, 2].map(() => recordByRuleAlone(db, b.id, b.on, found)));
    assert.ok(both.some(answer => 'transactionId' in answer), JSON.stringify(both));
    assert.equal((await b.entries()).length, 1);
  });

  test('a rule, a line or the switch changed after it was looked at stops the save', { timeout: 60_000 }, async () => {
    const stopped = async (change: (b: Awaited<ReturnType<typeof books>>) => Promise<unknown>) => {
      const b = await books(); await b.approve(); await b.line('a', -4_500);
      const [found] = await b.found();
      assert.equal(mayRecordByRule(found, b.on, await b.read(`workspaces/${b.id}`)), true);
      await change(b);
      const answer = await recordByRuleAlone(db, b.id, b.on, found);
      assert.ok('refused' in answer, JSON.stringify(answer));
      assert.equal((await b.entries()).filter(entry => !entry.madeByTest).length, 0);
      return answer.refused;
    };
    const said = await Promise.all([
      stopped(b => db.doc(`autoRules/${b.id}-r`).update({ isActive: false })),
      stopped(b => b.approve(b.owner, false)),
      stopped(b => db.doc(`bankLines/${b.id}-a`).update({ amountCents: -9_900 })),
      stopped(b => db.doc(`workspaces/${b.id}`).update({ scheduledWorkflows: { recordMatches: { ...b.on, askAboveCents: 100 } } })),
      stopped(b => b.command(autoRuleUpdateCommand, { id: `${b.id}-r`, data: { stopProcessingOnMatch: true } }, b.keeper)),
      // the same money turned up somewhere else
      stopped(b => b.put('bills', 'late', { status: 'open', number: 'B-9', vendorId: `${b.id}-nw`, vendorName: 'Northwind Telecom', currency: 'USD', amountCents: 4_500, totalAmountCents: 4_500, amountPaidCents: 0, date: '2026-12-09' })),
      stopped(b => b.line('twin', -4_500)),
      stopped(b => b.line('done', -4_500, { status: 'matched', matchedTransactionId: 'other' })),
      stopped(b => b.put('transactions', 'byhand', { date: '2026-12-09', status: 'completed', type: 'actual', currency: 'USD', totalAmountCents: 4_500, madeByTest: true,
        lines: [{ accountId: `${b.id}-cash`, amountCents: -4_500 }, { accountId: `${b.id}-phone`, amountCents: 4_500 }] })),
      stopped(b => db.doc(`workspaces/${b.id}`).update({ lockDate: '2026-12-31' })),
    ]);
    const unsure = 'Something else may fit this bank line now';
    assert.deepEqual(said.slice(4, 9), ['The rule was changed', unsure, unsure, unsure, unsure]);
    assert.deepEqual(said.slice(0, 4), ['The rule was changed', 'The rule was changed', 'The bank line changed', 'The switch was changed']);
  });

  test('taken back on its own day, the line waits again and is not recorded a second time', { timeout: 60_000 }, async () => {
    const b = await books(); await b.approve(); await b.line('a', -4_500); await daily();
    const [entry] = await b.entries();
    // the way "Who did what" offers it
    const { rows } = await whoDidWhat(db, b.id, {});
    const row = rows.find(each => each.action === 'BANK_LINE_SPLIT')!;
    assert.deepEqual([row.who, row.undo], ['self', { command: 'journal.reverse', input: { id: entry.id, reversalDate: '2026-12-10' } }]);
    const undone = await b.command(journalReverseCommand, row.undo!.input);
    assert.equal(undone.ok, true, JSON.stringify(undone));
    const line = await b.of('bankLines', 'a');
    assert.deepEqual([line.status, line.matchedTransactionId ?? null], ['pending', null]);
    await daily();
    assert.equal((await b.entries()).length, 2, 'the entry and its reversal');
    assert.deepEqual((await b.found()).map(found => found.reasons), [['undone']]);
  });

  test('reversed on a later day the line stays matched: that day’s money has its own bank line', { timeout: 60_000 }, async () => {
    const b = await books(); await b.approve(); await b.line('a', -4_500); await daily();
    const [entry] = await b.entries();
    assert.equal((await b.command(journalReverseCommand, { id: entry.id, reversalDate: '2026-12-14' })).ok, true);
    assert.equal((await b.of('bankLines', 'a')).status, 'matched');
  });

  test('the preview counts what would be recorded and what would still ask, and saves nothing', { timeout: 60_000 }, async () => {
    const b = await books(); await b.line('a', -4_500); await b.line('b', 2_000); await b.line('c', -200_000);
    const workspace = await b.read(`workspaces/${b.id}`);
    const preview = await ruleRecordAloneCommand.preview!({ db, workspace, workspaceId: b.id, actor: b.owner } as never, { id: `${b.id}-r`, on: true });
    assert.deepEqual(preview.counts, { recorded: 1, asked: 2 });
    assert.match(preview.lines[0], /2026-12-10 CARD NORTHWIND TELECOM.*45\.00.*Phone/);
    assert.equal((await b.of('autoRules', 'r')).recordAlone ?? null, null);
    assert.ok(recordMatchesOn(workspace, 'USD'));
  });

  test('a label that must be there is asked for on the parts a person fills in, not on the bank’s own side', { timeout: 60_000 }, async () => {
    const id = (accounts: string[]) => ({ dimensions: [{ id: 'location', name: 'Location', requiredOn: { accountIds: accounts, since: '2026-01-01', refuse: true } }] });
    const b = await books(); await b.line('a', -4_500);
    await db.doc(`workspaces/${b.id}`).update(id([`${b.id}-cash`, `${b.id}-phone`]));
    const split = (dimensions?: Row) => b.command(bankLineSplitCommand, { id: `${b.id}-a`, bankAccountId: `${b.id}-cash`, splits: [{ accountId: `${b.id}-phone`, amountCents: 4_500, ...(dimensions ? { dimensions } : {}) }] }, b.keeper);
    assert.equal((await split()).ok, false);
    const answer = await split({ location: 'studio' });
    assert.equal(answer.ok, true, JSON.stringify(answer));
  });

  test('ANY-14: a line split by a person carries each part’s own label', { timeout: 60_000 }, async () => {
    const b = await books(); await b.line('a', -4_500);
    const answer = await b.command(bankLineSplitCommand, { id: `${b.id}-a`, bankAccountId: `${b.id}-cash`, splits: [
      { accountId: `${b.id}-phone`, amountCents: 3_000, dimensions: { location: 'studio' } }, { accountId: `${b.id}-travel`, amountCents: 1_500 }] }, b.keeper);
    assert.equal(answer.ok, true, JSON.stringify(answer));
    const [entry] = await b.entries();
    assert.deepEqual((entry.lines as Array<{ dimensions?: Row }>).map(row => row.dimensions?.location), [undefined, 'studio', undefined]);
  });

  test('a named-account approval stays bound to its account id across chart renames and duplicate names', { timeout: 60_000 }, async () => {
    const b = await books();
    await b.put('autoRules', 'r', {
      uid: b.owner, name: 'Phone by name',
      condition: { descriptionContains: 'NORTHWIND' },
      action: { targetCategory: 'Phone' },
      confidence: 1, isHardened: true,
    });
    assert.equal((await b.approve()).ok, true);
    const saved = await b.of('autoRules', 'r');
    assert.equal((saved.recordAlone as Row | undefined)?.accountId, `${b.id}-phone`);
    await b.line('a', -4_500);
    assert.equal((await b.found()).length, 1);

    const { chartAccountCreateCommand, chartAccountUpdateCommand } = await import('../server/commands/chartAccounts');
    assert.equal((await b.command(chartAccountUpdateCommand, { id: `${b.id}-phone`, name: 'Old Phone' })).ok, true);
    assert.equal((await b.command(chartAccountUpdateCommand, { id: `${b.id}-travel`, name: 'Phone' })).ok, true);
    assert.deepEqual(await b.found(), []);
    await daily();
    assert.equal((await b.entries()).length, 0);

    assert.equal((await b.command(chartAccountUpdateCommand, { id: `${b.id}-travel`, name: 'Travel' })).ok, true);
    assert.equal((await b.command(chartAccountUpdateCommand, { id: `${b.id}-phone`, name: 'Phone' })).ok, true);
    assert.equal((await b.found()).length, 1);
    assert.equal((await b.command(chartAccountCreateCommand, { code: '6199', name: 'Phone', type: 'expense', category: 'Expense' })).ok, true);
    assert.deepEqual(await b.found(), []);
  });
});
