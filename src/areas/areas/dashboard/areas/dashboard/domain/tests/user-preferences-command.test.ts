/**
 * `user.preferences` — the person's own profile settings, as a command.
 *
 * Two browser writes became one: `useNotificationFeed.saveNotificationPrefs` (the notice toggles) and
 * `reportPreferencesDb.save` (one report's layout). Both `updateDoc`'d `users/{uid}` from the tab, which meant the
 * tab typed `updatedAt`, a save of one report wrote the whole `reportPreferences` map, and nothing was audited.
 * These tests hold the command to what replaces them: the row is always the caller's own, the merge is per key,
 * and one report's layout cannot erase another's.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeCommand } from '../server/utils/commandExecutor';
import { userPreferencesCommand, userPreferencesInput } from '../server/commands/userPreferences';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies } from './helpers/commandTestUtils';

const run = (input: unknown, db: MemoryDb) =>
  executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: userPreferencesCommand, workspaceId: '', input: userPreferencesInput.parse(input) }, runnerDependencies(db));

test('the notices are saved on the caller’s own profile and the row is typed by the server', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid, email: 'owner@example.test', role: 'owner', createdAt: '2020-01-01T00:00:00.000Z' });

  const result = await run({ notificationPrefs: { emailDigest: true, digestHour: 8 } }, db);
  assert.equal(result.ok, true);
  const row = db.read(`users/${owner.uid}`)!;
  assert.deepEqual(row.notificationPrefs, { emailDigest: true, digestHour: 8 });
  assert.equal(row.createdAt, '2020-01-01T00:00:00.000Z', 'the rest of the profile is untouched');
  assert.match(String(row.updatedAt), /^\d{4}-\d{2}-\d{2}T/, 'the server types the timestamp');
});

test('a save that names one notice keeps the ones it did not mention', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid, notificationPrefs: { emailDigest: true, digestHour: 8, mentions: false } });

  const result = await run({ notificationPrefs: { mentions: true } }, db);
  assert.equal(result.ok, true);
  assert.deepEqual(db.read(`users/${owner.uid}`)!.notificationPrefs, { emailDigest: true, digestHour: 8, mentions: true },
    'a merge, not a replacement');
});

test('one report’s layout does not erase another’s, and the layout cannot claim to be someone else’s', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, {
    uid: owner.uid,
    reportPreferences: { 'ws-a:user-a': { uid: 'user-a', workspaceId: 'ws-a', recentReportIds: ['pnl'] } },
  });

  const result = await run({
    reportPreferences: { scopeKey: 'ws-b:owner', workspaceId: 'ws-b', preferences: { recentReportIds: ['balance'], uid: 'somebody-else' } },
  }, db);
  assert.equal(result.ok, true);
  const saved = db.read(`users/${owner.uid}`)!.reportPreferences as Record<string, Record<string, unknown>>;
  assert.deepEqual(saved['ws-a:user-a'], { uid: 'user-a', workspaceId: 'ws-a', recentReportIds: ['pnl'] }, 'the other book is kept');
  assert.deepEqual(saved['ws-b:owner'].recentReportIds, ['balance']);
  assert.equal(saved['ws-b:owner'].uid, owner.uid, 'the row’s owner comes from the session, not the payload');
  assert.equal(saved['ws-b:owner'].workspaceId, 'ws-b');
});

test('a save with nothing in it is refused, and the refusal is the input', async () => {
  const db = new MemoryDb();
  const result = await run({}, db);
  assert.equal(result.ok, false);
  assert.equal((result as unknown as { code: string }).code, 'INVALID_INPUT');
  assert.equal(db.read(`users/${owner.uid}`), undefined, 'nothing is written');
});

test('a report layout with no scope key, or a notice that is not a scalar, is not input the screen could have sent', () => {
  assert.equal(userPreferencesInput.safeParse({ reportPreferences: { workspaceId: 'ws-a', preferences: {} } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ notificationPrefs: { emailDigest: { on: true } } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ workspaceId: 'ws-1' }).success, false, 'a workspace setting is not a profile setting');
  assert.equal(userPreferencesCommand.scope, 'person');
});

test('the change is audited as the person’s own, and names which half changed', async () => {
  const db = new MemoryDb();
  const counters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const input = userPreferencesInput.parse({ notificationPrefs: { mentions: true } });
  const result = await executeCommand(fakeRequest(owner, { input }), captureResponse().response,
    { definition: userPreferencesCommand, workspaceId: '', input }, runnerDependencies(db, counters));
  assert.equal(result.ok, true);
  assert.equal(counters.audits, 1, 'one line, written by the runner');
  const summary = userPreferencesCommand.audit(input, { changed: ['notificationPrefs'] })!;
  assert.equal(summary.action, 'USER_PREFERENCES_CHANGED');
  assert.equal(summary.entityId, 'self', 'the row is the caller’s own, not a workspace’s');
  assert.deepEqual(summary.details, { changed: ['notificationPrefs'] });
});

test('the screen layout is saved whole on the caller’s profile, so a reset elsewhere clears the old keys', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid, notificationPrefs: { mentions: true },
    layoutPreferences: { values: { lf_pinned_pages: '["a"]', lf_speed_dials: '{}' }, updatedAt: '2020-01-01T00:00:00.000Z' } });
  const result = await run({ layoutPreferences: { values: { lf_pinned_pages: '["b"]' } } }, db);
  assert.equal(result.ok, true);
  const row = db.read(`users/${owner.uid}`)!;
  assert.deepEqual((row.layoutPreferences as { values: unknown }).values, { lf_pinned_pages: '["b"]' });
  assert.notEqual((row.layoutPreferences as { updatedAt: string }).updatedAt, '2020-01-01T00:00:00.000Z');
  assert.deepEqual(row.notificationPrefs, { mentions: true });
  const tooMany = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`lf_columns:${i}`, '[]']));
  assert.equal(userPreferencesInput.safeParse({ layoutPreferences: { values: tooMany } }).success, false);
});

/**
 * #1226: the first-month checklist's marks travel with the person, per book.
 *
 * The contract agreed on the issue: bounded step ids and booleans, the caller's own row only, per-step
 * writes so two devices marking different steps both land, nothing else on the row disturbed, and the
 * browser copy never presented as proof that the work was done.
 */
test('#1226: two devices marking different steps both land, and nothing else is rewritten', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid, email: 'owner@example.test', notificationPrefs: { mentions: true } });
  const ws = 'ws-1';

  assert.equal((await run({ firstMonthProgress: { workspaceId: ws, steps: { bank: true } } }, db)).ok, true);
  // The second device read the row before the first one wrote: it names only its own step.
  assert.equal((await run({ firstMonthProgress: { workspaceId: ws, steps: { 'first-invoice': true } } }, db)).ok, true);

  const row = db.read(`users/${owner.uid}`)!;
  assert.deepEqual(row.firstMonthProgress, { [ws]: { bank: true, 'first-invoice': true } });
  assert.deepEqual(row.notificationPrefs, { mentions: true }, 'the other settings are untouched');
});

test('#1226: another book’s marks are kept, and a repeated mark does not move the timestamp', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid });
  await run({ firstMonthProgress: { workspaceId: 'ws-a', steps: { bank: true } } }, db);
  await run({ firstMonthProgress: { workspaceId: 'ws-b', steps: { bank: true, 'first-vat-report': true } } }, db);
  await run({ firstMonthProgress: { workspaceId: 'ws-a', steps: { 'opening-balances': true } } }, db);

  const row = db.read(`users/${owner.uid}`)!;
  assert.deepEqual(row.firstMonthProgress, {
    'ws-a': { bank: true, 'opening-balances': true },
    'ws-b': { bank: true, 'first-vat-report': true },
  });

  const before = db.read(`users/${owner.uid}`)!.updatedAt;
  await new Promise(resolve => setTimeout(resolve, 5));
  const again = await run({ firstMonthProgress: { workspaceId: 'ws-a', steps: { bank: true } } }, db);
  assert.equal(again.ok, true);
  assert.deepEqual(db.read(`users/${owner.uid}`)!.firstMonthProgress, {
    'ws-a': { bank: true, 'opening-balances': true },
    'ws-b': { bank: true, 'first-vat-report': true },
  }, 'a repeated mark changes nothing');
  assert.equal(db.read(`users/${owner.uid}`)!.updatedAt, before, 'a no-op does not rewrite the row');
});

test('#1226: an unmark removes only that step, and the row cannot be used as a general store', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid });
  await run({ firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: true, 'first-reconciliation': true } } }, db);
  const unmarked = await run({ firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: false } } }, db);
  assert.equal(unmarked.ok, true);
  assert.deepEqual(db.read(`users/${owner.uid}`)!.firstMonthProgress, { 'ws-1': { 'first-reconciliation': true } });

  // Bounded: only the five steps, only booleans, and at least one step named.
  assert.equal(userPreferencesInput.safeParse({ firstMonthProgress: { workspaceId: 'ws-1', steps: { 'not-a-step': true } } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: 'yes' } } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ firstMonthProgress: { workspaceId: 'ws-1', steps: {} } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ firstMonthProgress: { workspaceId: '', steps: { bank: true } } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: true }, extra: 1 } }).success, false);
});

test('#1226: the row written is always the caller’s, never the workspace’s or another person’s', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid });
  db.seed('users/someone-else', { uid: 'someone-else', createdAt: '2020-01-01T00:00:00.000Z' });
  const other = { ...owner, uid: 'someone-else' };
  await executeCommand(fakeRequest(other, { input: { firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: true } } } }),
    captureResponse().response,
    { definition: userPreferencesCommand, workspaceId: '', input: userPreferencesInput.parse({ firstMonthProgress: { workspaceId: 'ws-1', steps: { bank: true } } }) },
    runnerDependencies(db));

  assert.deepEqual(db.read(`users/${owner.uid}`), { uid: owner.uid }, 'the first person’s row was not written');
  assert.deepEqual(db.read('users/someone-else')!.firstMonthProgress, { 'ws-1': { bank: true } });
  assert.equal(db.read('users/someone-else')!.createdAt, '2020-01-01T00:00:00.000Z');
});

test('#1223: the setup emails are asked for per book, and a change of language does not start the days again', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid });
  const choice = () => db.read(`users/${owner.uid}`)!.setupEmails as Record<string, { since: string; language: string }>;
  await run({ setupEmails: { workspaceId: 'ws-1', on: true, language: 'en' } }, db);
  await run({ setupEmails: { workspaceId: 'ws-2', on: true, language: 'he' } }, db);
  const since = choice()['ws-1'].since;
  assert.ok(Number.isFinite(Date.parse(since)));
  await new Promise(resolve => setTimeout(resolve, 5));
  await run({ setupEmails: { workspaceId: 'ws-1', on: true, language: 'he' } }, db);
  assert.deepEqual(choice()['ws-1'], { since, language: 'he' });

  await run({ setupEmails: { workspaceId: 'ws-1', on: false, language: 'he' } }, db);
  assert.deepEqual(Object.keys(choice()), ['ws-2'], 'only this book was turned off');
  assert.equal(userPreferencesInput.safeParse({ setupEmails: { workspaceId: 'ws-1', on: true, language: 'fr' } }).success, false);
  assert.equal(userPreferencesInput.safeParse({ setupEmails: { workspaceId: 'ws-1', on: true, language: 'en', since: '2020-01-01' } }).success, false, 'the server sets the day');
});

test('the Connect your AI reminder is hidden per book on the person’s own profile', async () => {
  const db = new MemoryDb();
  db.seed(`users/${owner.uid}`, { uid: owner.uid });
  const hidden = () => db.read(`users/${owner.uid}`)!.connectAiDismissed as Record<string, boolean>;
  assert.equal((await run({ connectAiDismissed: { workspaceId: 'ws-1', dismissed: true } }, db)).ok, true);
  await run({ connectAiDismissed: { workspaceId: 'ws-2', dismissed: true } }, db);
  assert.deepEqual(hidden(), { 'ws-1': true, 'ws-2': true });
  await run({ connectAiDismissed: { workspaceId: 'ws-1', dismissed: false } }, db);
  assert.deepEqual(hidden(), { 'ws-2': true }, 'showing it again touches only that book');
  assert.equal(userPreferencesInput.safeParse({ connectAiDismissed: { workspaceId: 'ws-1', dismissed: 'yes' } }).success, false);
});
