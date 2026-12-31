/** The switches for daily work (`workspace.scheduledwork`): only an owner in person turns them, and each keeps to itself. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceScheduledWorkCommand } from '../server/commands/scheduledWork';
import type { AnyCommandDefinition } from '../server/commands/types';
import { recordMatchesOn, SCHEDULED_WORK, scheduledWorkOn, type ScheduledWorkflows } from '../lib/scheduledWork';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';

const roles = { 'acct-1': 'accountant', 'book-1': 'bookkeeper', 'view-1': 'viewer' };
function setup(scheduledWorkflows?: ScheduledWorkflows) {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { roles, members: [owner.uid, ...Object.keys(roles)], ...(scheduledWorkflows ? { scheduledWorkflows } : {}) });
  return db;
}
const run = (db: MemoryDb, input: unknown, user: { uid: string } = owner) => runRegisteredCommand(fakeRequest(user as typeof owner, input),
  { definition: workspaceScheduledWorkCommand as unknown as AnyCommandDefinition, workspaceId, input }, runnerDependencies(db));
const stored = (db: MemoryDb) => db.read(`workspaces/${workspaceId}`)!.scheduledWorkflows as ScheduledWorkflows | undefined;

test('an owner turns each kind of work on and off, and the others stay as they were', async () => {
  const db = setup();
  for (const work of SCHEDULED_WORK) {
    assert.equal(scheduledWorkOn({ scheduledWorkflows: stored(db) }, work), false, `${work} is off until someone turns it on`);
    assert.equal((await run(db, { work, on: true })).ok, true);
  }
  assert.deepEqual(SCHEDULED_WORK.map(work => stored(db)![work]!.enabled), [true, true, true, true, true]);
  assert.equal((await run(db, { work: 'bankMatching', on: false })).ok, true);
  assert.deepEqual(SCHEDULED_WORK.filter(work => !stored(db)![work]!.enabled), ['bankMatching']);
  assert.equal(stored(db)!.prepareBills!.byUid, owner.uid);
  assert.ok(Date.parse(stored(db)!.prepareBills!.at!) > Date.now() - 60_000);
});

test('turning on what is on already keeps the person and the day it counts from', async () => {
  const first = { enabled: true, byUid: 'someone', at: '2026-12-01T00:00:00.000Z' };
  const db = setup({ prepareBills: first });
  assert.equal((await run(db, { work: 'prepareBills', on: true })).ok, true);
  assert.deepEqual(stored(db)!.prepareBills, first);
});

test('nobody but an owner in person turns it, and unknown work is refused', async () => {
  const db = setup();
  for (const uid of Object.keys(roles)) {
    const outcome = await run(db, { work: 'prepareBills', on: true }, { uid });
    assert.equal(outcome.ok ? 'ok' : outcome.code, 'ROLE_REQUIRED', uid);
  }
  assert.equal((await run(db, { work: 'prepareBills', on: true }, { ...owner, usedApiKeyId: 'key-1' } as never)).ok, false);
  const unknown = await run(db, { work: 'payBills', on: true });
  assert.equal(unknown.ok ? 'ok' : unknown.code, 'INVALID_INPUT');
  assert.equal(stored(db), undefined);
});

test('the change is in the audit log and can be put back', () => {
  const result = { workspaceId, work: 'bankMatching' as const, before: false, on: true };
  assert.match((workspaceScheduledWorkCommand.audit({ work: 'bankMatching', on: true }, result) as { description: string }).description, /turned on: a list of bank lines/);
  assert.deepEqual(workspaceScheduledWorkCommand.inverse!({ work: 'bankMatching', on: true }, result), { command: 'workspace.scheduledwork', input: { work: 'bankMatching', on: false } });
});

test('recording matches: only with an amount, in the currency of the books; the last owner who set it answers for it', async () => {
  const db = setup({ bankMatching: { enabled: true, byUid: 'someone', at: '2026-12-01T00:00:00.000Z' } });
  db.seed(`workspaces/${workspaceId}`, { ...db.read(`workspaces/${workspaceId}`), currency: 'KWD' });
  const code = async (input: unknown) => { const outcome = await run(db, input); return outcome.ok ? 'ok' : outcome.code; };
  for (const input of [{ work: 'recordMatches', on: true }, { work: 'recordMatches', on: true, askAboveCents: 0 }, { work: 'recordMatches', on: true, askAboveCents: 1.5 },
    { work: 'recordMatches', on: false, askAboveCents: 5 }, { work: 'bankMatching', on: true, askAboveCents: 5 }]) assert.equal(await code(input), 'INVALID_INPUT', JSON.stringify(input));
  assert.equal(stored(db)!.recordMatches, undefined);

  assert.equal(await code({ work: 'recordMatches', on: true, askAboveCents: 250125 }), 'ok');
  const first = recordMatchesOn(db.read(`workspaces/${workspaceId}`), 'KWD')!;
  assert.deepEqual([first.askAboveCents, first.currency, first.byUid], [250125, 'KWD', owner.uid]);
  assert.equal(recordMatchesOn(db.read(`workspaces/${workspaceId}`), 'USD'), null, 'an amount in another currency says nothing about these books');
  assert.equal(stored(db)!.bankMatching!.byUid, 'someone', 'the other work is untouched');

  assert.equal(await code({ work: 'recordMatches', on: true, askAboveCents: 90000 }), 'ok');
  assert.equal(stored(db)!.recordMatches!.askAboveCents, 90000, 'the amount can be changed while it is on');
  assert.equal(await code({ work: 'recordMatches', on: false }), 'ok');
  assert.equal(recordMatchesOn(db.read(`workspaces/${workspaceId}`), 'KWD'), null);
});

test('recording matches: the history says the amount, and undo puts the earlier one back', () => {
  const input = { work: 'recordMatches' as const, on: true, askAboveCents: 5000 };
  const result = { workspaceId, work: 'recordMatches' as const, before: true, on: true, askAboveCents: 5000, askedAboveCents: 1200, currency: 'JPY' };
  const said = workspaceScheduledWorkCommand.audit(input, result) as { description: string; details: Record<string, unknown> };
  assert.match(said.description, /without asking, always asking above \D*5,000$/);
  assert.deepEqual([said.details.askAboveCents, said.details.askedAboveCents, said.details.currency], [5000, 1200, 'JPY']);
  assert.deepEqual(workspaceScheduledWorkCommand.inverse!(input, result), { command: 'workspace.scheduledwork', input: { work: 'recordMatches', on: true, askAboveCents: 1200 } });
  assert.deepEqual(workspaceScheduledWorkCommand.inverse!(input, { ...result, before: false }), { command: 'workspace.scheduledwork', input: { work: 'recordMatches', on: false } });
});
