/**
 * SEC-12 (owner, 3 Dec): alerts for unusual activity. A new API key, someone made an owner, the two-step
 * requirement turned off, and a large export each tell the workspace's owners in the app. That includes
 * the owner who did it, because a thief signed in as an owner is the case this is for. At most one notice
 * of each kind per workspace per hour; a large export is also audited every time. (The sign-in alerts
 * are older: new-sign-in-network-alert-945.test.ts, batch6-945-rpt1-xlsx-int1-eg2.test.tsx.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import type { CommandInvocation } from '../server/commands/types';
import type { Firestore } from '../server/db/firestore';
import { executeCommand } from '../server/utils/commandExecutor';
import { workspaceUpdateRoleCommand } from '../server/commands/workspaceAdmin';
import { apiKeyProvisionCommand } from '../server/commands/apiKeys';
import { setRequireTwoStep } from '../server/services/twoStepPolicyService';
import {
  alertLargeExport, LARGE_EXPORT_ROWS, SECURITY_ALERT_WINDOW_MS, securityAlertEventKey,
} from '../server/services/securityAlertService';
import { NOTIFICATION_TYPES, typesForRole } from '../lib/notifications';
import { captureResponse, fakeRequest, MemoryDb, owner, runnerDependencies, type TestCounters } from './helpers/commandTestUtils';

const ws = 'ws-sec12';
const counters = (): TestCounters => ({ runs: 0, previews: 0, afterCommit: 0, audits: 0 });

/** Two owners (the creator and owner-2), an accountant and a viewer. */
function seeded(fields: Record<string, unknown> = {}) {
  const db = new MemoryDb();
  db.seed(`workspaces/${ws}`, {
    uid: owner.uid, name: 'Alert Co', currency: 'USD',
    members: [owner.uid, 'owner-2', 'acct-1', 'view-1'],
    roles: { 'owner-2': 'owner', 'acct-1': 'accountant', 'view-1': 'viewer' },
    ...fields,
  });
  return db;
}

const notices = (db: MemoryDb, kind: string) => db.entries('notifications').map(e => e.data).filter(n => n.kind === kind);
const recipients = (db: MemoryDb, kind: string) => notices(db, kind).map(n => String(n.uid)).sort();
const owners = [owner.uid, 'owner-2'].sort();

const run = (db: MemoryDb, definition: CommandInvocation['definition'], input: unknown) => {
  const req = fakeRequest(owner, { workspaceId: ws, input }) as Request;
  return executeCommand(req, captureResponse().response, { definition, workspaceId: ws, input }, runnerDependencies(db, counters()));
};

test('the four alert kinds exist and reach owners only', () => {
  for (const kind of ['security.api_key_created', 'security.owner_added', 'security.two_step_off', 'security.large_export'] as const) {
    assert.deepEqual([...NOTIFICATION_TYPES[kind].roles], ['owner'], kind);
    assert.ok(typesForRole('owner').includes(kind));
    assert.equal(typesForRole('accountant').includes(kind), false);
  }
});

test('making someone an owner tells every owner, the one who did it included', async () => {
  const db = seeded();
  const outcome = await run(db, workspaceUpdateRoleCommand, { role: 'owner', targetUid: 'acct-1' });
  assert.equal(outcome.ok, true);
  // acct-1 is an owner by the time the notice goes out, so the new owner hears it too
  assert.deepEqual(recipients(db, 'security.owner_added'), [...owners, 'acct-1'].sort());
  assert.match(String(notices(db, 'security.owner_added')[0].message), /made member acct-1 an owner \(before: accountant\)/);
});

test('a role change that is not to owner raises no owner alert', async () => {
  const db = seeded();
  assert.equal((await run(db, workspaceUpdateRoleCommand, { role: 'bookkeeper', targetUid: 'acct-1' })).ok, true);
  assert.deepEqual(recipients(db, 'security.owner_added'), []);
});

test('a new API key tells the owners, and the notice never holds the secret', async () => {
  const db = seeded();
  const outcome = await run(db, apiKeyProvisionCommand, { workspaceId: ws, name: 'Reporting', scopes: ['read:transactions'], expiration: '30d' });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.deepEqual(recipients(db, 'security.api_key_created'), owners);
  const notice = notices(db, 'security.api_key_created')[0];
  assert.match(String(notice.message), /created the API key "Reporting" \(read:transactions\)/);
  const secret = String((outcome.data as { apiKey: string }).apiKey).split('.')[1];
  assert.equal(JSON.stringify(notice).includes(secret), false);
});

test('turning the two-step requirement off tells the owners; turning it on, or off when it was off, does not', async () => {
  const db = seeded();
  const fs = db as unknown as Firestore;
  await setRequireTwoStep(fs, { workspaceId: ws, uid: owner.uid, aal: 'aal2', required: true });
  assert.deepEqual(recipients(db, 'security.two_step_off'), []);
  await setRequireTwoStep(fs, { workspaceId: ws, uid: owner.uid, email: 'boss@example.com', aal: 'aal2', required: false });
  assert.deepEqual(recipients(db, 'security.two_step_off'), owners);
  assert.match(String(notices(db, 'security.two_step_off')[0].message), /^boss@example\.com turned off the two-step login requirement/);

  const quiet = seeded();
  await setRequireTwoStep(quiet as unknown as Firestore, { workspaceId: ws, uid: owner.uid, aal: 'aal2', required: false });
  assert.deepEqual(recipients(quiet, 'security.two_step_off'), []);
});

test(`a large export (more than ${LARGE_EXPORT_ROWS} rows, or everything) tells the owners and is audited`, async () => {
  const db = seeded();
  const fs = db as unknown as Firestore;
  const now = Date.UTC(2026, 11, 3, 21, 5);
  assert.equal(await alertLargeExport(fs, { workspaceId: ws, uid: 'acct-1', what: 'the transactions list', rows: LARGE_EXPORT_ROWS, format: 'CSV', now }), 0);
  assert.equal(db.entries('auditLogs').length, 0, 'a small export is not an event');

  assert.equal(await alertLargeExport(fs, { workspaceId: ws, uid: 'acct-1', email: 'acct@example.com', what: 'the transactions list', rows: LARGE_EXPORT_ROWS + 1, format: 'CSV', now }), 2);
  assert.deepEqual(recipients(db, 'security.large_export'), owners);
  assert.match(String(notices(db, 'security.large_export')[0].message), /^acct@example\.com downloaded the transactions list \(1001 rows, CSV\)\./);
  const audit = db.entries('auditLogs').map(e => e.data);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'LARGE_EXPORT');
  assert.equal(audit[0].uid, 'acct-1');

  await alertLargeExport(fs, { workspaceId: ws, uid: 'acct-1', what: 'a full backup of the workspace', rows: 'all', format: 'JSON', now: now + 60_000 });
  assert.equal(db.entries('auditLogs').length, 2, 'every large export is audited');
});

test('alerts are rate-limited: one notice of a kind per workspace per hour, then again the next hour', async () => {
  const db = seeded();
  const fs = db as unknown as Firestore;
  const hour = Date.UTC(2026, 11, 3, 21, 0);
  const big = (now: number) => alertLargeExport(fs, { workspaceId: ws, uid: 'acct-1', what: 'a full backup of the workspace', rows: 'all', format: 'JSON', now });
  assert.equal(await big(hour + 1_000), 2);
  for (let i = 2; i <= 20; i++) assert.equal(await big(hour + i * 60_000), 0, 'an attacker exporting in a loop does not flood the owners');
  assert.equal(notices(db, 'security.large_export').length, 2);
  assert.equal(db.entries('auditLogs').length, 20, 'yet every export is in the audit log');
  assert.equal(await big(hour + SECURITY_ALERT_WINDOW_MS + 1_000), 2, 'the next hour tells them again');
  assert.notEqual(securityAlertEventKey('security.large_export', hour), securityAlertEventKey('security.large_export', hour + SECURITY_ALERT_WINDOW_MS));
});

test('an owner who turned the kind off is not told; the audit line is still written', async () => {
  const db = seeded();
  db.seed('users/owner-2', { notificationPrefs: { 'security.large_export': false } });
  await alertLargeExport(db as unknown as Firestore, { workspaceId: ws, uid: 'acct-1', what: 'a full backup of the workspace', rows: 'all', format: 'JSON' });
  assert.deepEqual(recipients(db, 'security.large_export'), [owner.uid]);
  assert.equal(db.entries('auditLogs').length, 1);
});
