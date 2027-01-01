/** R4: scheduled reports allow external addresses, but never an address owned by a non-member account. */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { deliverableReportRecipients } from '../server/services/scheduledReportService';
import { withoutMember } from '../server/services/accountDeletionService';
import { runRegisteredCommand, withLegacyInputIdempotencyHash } from '../server/utils/commandExecutor';
import { workspaceMemberRemoveCommand } from '../server/commands/workspaceApi';
import { fakeRequest, MemoryDb, owner, runnerDependencies } from './helpers/commandTestUtils';

const WS = 'ws-report-recipients';
const REMOVED = 'removed-1';
const MEMBER = owner.uid;

function memory(includeRemoved = false): MemoryDb {
  const db = new MemoryDb();
  db.seed(`workspaces/${WS}`, {
    uid: MEMBER, name: 'Reports', currency: 'USD', members: includeRemoved ? [MEMBER, REMOVED] : [MEMBER],
    roles: includeRemoved ? { [MEMBER]: 'owner', [REMOVED]: 'accountant' } : { [MEMBER]: 'owner' },
    scheduledReports: [{
      id: 'pl', report: 'profit-and-loss', frequency: 'monthly',
      recipients: ['member@example.test', 'removed@example.test', 'external@partner.test'],
    }],
  });
  db.seed(`users/${MEMBER}`, { uid: MEMBER, email: 'member@example.test' });
  db.seed(`users/${REMOVED}`, { uid: REMOVED, email: 'removed@example.test' });
  return db;
}

test('a removed member address is skipped at send time while members and external addresses stay', async () => {
  const db = memory();
  const recipients = await deliverableReportRecipients(db as unknown as Firestore, WS, [
    'member@example.test', 'removed@example.test', 'external@partner.test',
  ]);
  assert.deepEqual(recipients, ['member@example.test', 'external@partner.test']);
});

test('a removed member address is pruned from stored schedules and account deletion', async () => {
  const db = memory(true);
  const counters = { runs: 0, previews: 0, audits: 0, afterCommit: 0 };
  const outcome = await runRegisteredCommand(
    fakeRequest(owner, { memberUid: REMOVED }, 'remove-recipient-test'),
    { definition: withLegacyInputIdempotencyHash(workspaceMemberRemoveCommand), workspaceId: WS, input: { memberUid: REMOVED } },
    runnerDependencies(db, counters),
  );
  assert.equal(outcome.ok, true, !outcome.ok ? outcome.message : '');
  const schedule = (db.read(`workspaces/${WS}`)!.scheduledReports as Array<{ recipients: string[] }>)[0];
  assert.deepEqual(schedule.recipients, ['member@example.test', 'external@partner.test']);

  const updated = withoutMember('x', {
    uid: 'x', members: ['x', 'y'], roles: { x: 'owner', y: 'accountant' },
    scheduledReports: [{ id: 'pl', recipients: ['x@example.test', 'partner@example.test'] }],
  }, 'x@example.test');
  assert.deepEqual((updated.scheduledReports as Array<{ recipients: string[] }>)[0].recipients, ['partner@example.test']);
});
