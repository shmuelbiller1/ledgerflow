import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  assertPlatformAdminAuthority,
  hasPlatformAdminOverride,
  withoutRevokedDirectoryAdmin,
} from '../areas/platform/server/platformAdminDirectory';
import type { RequestUser } from '../server/auth/requestUser';
import { COMMAND_ROLES, type CommandDefinition } from '../server/commands/types';
import { CommandRefusal, runRegisteredCommand } from '../server/utils/commandExecutor';
import { supportPlatformStatusCommand } from '../server/commands/supportThreads';
import { executeLegacyCommand } from '../areas/accounting/server/legacyCommand';
import { deriveScopedOperationKey, requestPayloadHash } from '../server/utils/idempotency';
import type { Firestore } from '../server/db/firestore';
import {
  fakeRequest,
  MemoryDb,
  recordingCommand,
  runnerDependencies,
  seedWorkspace,
  type TestCounters,
} from './helpers/commandTestUtils';

const uid = '11111111-1111-4111-8111-111111111111';
const targetId = 'must-not-commit';
const targetIdForReplay = 'must-not-replay';
const verifiedAdmin = (): RequestUser => ({
  uid,
  admin: true,
  role: 'admin',
  platformAdminDirectoryChecked: true,
  aal: 'aal2',
  auth_time: Math.floor(Date.now() / 1000),
});

function grantDirectory(db: MemoryDb, admin: boolean): void {
  db.seed(`admins/${uid}`, { uid, isAdmin: admin });
  db.seed(`users/${uid}`, { uid, role: admin ? 'admin' : 'client' });
}

test('only a verified directory grant is an effective admin override', async () => {
  const db = new MemoryDb();
  grantDirectory(db, true);
  const user = verifiedAdmin();
  assert.equal(hasPlatformAdminOverride(user), true);
  assert.equal((await withoutRevokedDirectoryAdmin(db as unknown as Firestore, user)).admin, true);

  grantDirectory(db, false);
  const revoked = await withoutRevokedDirectoryAdmin(db as unknown as Firestore, user);
  assert.equal(revoked.admin, undefined);
  assert.equal(revoked.role, undefined);
  assert.equal(hasPlatformAdminOverride(revoked), false);

  const roleOnly = { uid, role: 'admin', platformAdminDirectoryChecked: true } as RequestUser;
  assert.equal(hasPlatformAdminOverride(roleOnly), false, 'a verified role-only claim is not authority');
  assert.equal((await withoutRevokedDirectoryAdmin(db as unknown as Firestore, roleOnly)).role, undefined);

  // The same decoded identity also picks up a newly recorded grant; it does not need a new JWT.
  grantDirectory(db, true);
  const promoted = await withoutRevokedDirectoryAdmin(db as unknown as Firestore, { ...roleOnly, admin: undefined });
  assert.equal(promoted.admin, true);
  assert.equal(promoted.role, 'admin');
  grantDirectory(db, false);

  const failedLookup = { ...verifiedAdmin(), platformAdminDirectoryChecked: false } as RequestUser;
  assert.equal(hasPlatformAdminOverride(failedLookup), false, 'a failed directory check is not a synthetic fallback');
  assert.equal((await withoutRevokedDirectoryAdmin(db as unknown as Firestore, failedLookup)).admin, undefined);

  grantDirectory(db, true);
  const recovered = await withoutRevokedDirectoryAdmin(db as unknown as Firestore, failedLookup);
  assert.equal(recovered.admin, true, 'a later successful lookup can establish a fresh grant');
  assert.equal(recovered.platformAdminDirectoryChecked, true);
  assert.equal(hasPlatformAdminOverride(recovered), true);
  grantDirectory(db, false);

  const unavailableDb = { collection: () => { throw new Error('directory unavailable'); } } as unknown as Firestore;
  const unavailable = await withoutRevokedDirectoryAdmin(unavailableDb, verifiedAdmin());
  assert.equal(unavailable.admin, undefined);
  assert.equal(unavailable.platformAdminDirectoryChecked, false);
  assert.equal(hasPlatformAdminOverride(unavailable), false, 'an unavailable later lookup never preserves an override');

  // Internal synthetic contexts predate the marker and retain their established test contract.
  const synthetic = { uid, role: 'admin' } as RequestUser;
  assert.equal(hasPlatformAdminOverride(synthetic), true);
  assert.equal(await withoutRevokedDirectoryAdmin(db as unknown as Firestore, synthetic), synthetic);
});

const inputSchema = z.object({ value: z.string() });
type PersonResult = { saved: true; value: string };
function adminOnlyPersonCommand(counters: TestCounters): CommandDefinition<typeof inputSchema, PersonResult> {
  return {
    name: 'demo.record',
    input: inputSchema,
    roles: COMMAND_ROLES,
    scope: 'person',
    apiKeyScope: 'write:workspaces',
    async authorizeInput(ctx) {
      if (ctx.user.admin !== true) throw new CommandRefusal('Platform admin required', 403, 'ADMIN_REQUIRED');
    },
    async handler(ctx, tx, input) {
      counters.runs++;
      tx.set(ctx.db.collection('commandRecords').doc('last'), { workspaceId: ctx.workspaceId, value: input.value });
      return { saved: true as const, value: input.value };
    },
    async preview() { counters.previews++; return { title: 'Record', lines: ['Record'] }; },
    audit(_input, result) {
      return { action: 'COMMAND_TEST', entityType: 'commandRecord', entityId: 'last', description: result.value };
    },
    risk: 'normal',
    describe: {
      sentence: 'Record a test value as a directory administrator.',
      example: { value: 'example' },
      refusals: [{ code: 'ADMIN_REQUIRED', when: 'The directory grant is absent.', next: 'Ask an administrator.' }],
    },
  };
}

test('non-person credentials cannot become admins when a caller drops the directory marker', async () => {
  const db = new MemoryDb();
  const actors = [
    { uid, usedApiKeyId: 'key-only' },
    { uid, developerWorkspaceId: 'workspace-only' },
    { uid, assistantSandboxId: 'sandbox-only' },
    { uid, agentGrantId: 'grant-only' },
  ];
  for (const actor of actors) {
    await assert.rejects(
      () => assertPlatformAdminAuthority(db as unknown as Firestore, actor),
      (error: unknown) => (error as { status?: number }).status === 403,
    );
  }
  const sandboxActor = { uid, admin: true, assistantSandboxId: 'sandbox' };
  assert.equal(hasPlatformAdminOverride(sandboxActor), false);
  const emptyKeyActor = { uid, admin: true, usedApiKeyId: '' };
  const emptySandboxActor = { uid, admin: true, assistantSandboxId: '' };
  assert.equal(hasPlatformAdminOverride(emptyKeyActor), false);
  assert.equal(hasPlatformAdminOverride(emptySandboxActor), false);
});

test('the admin assertion boundary verifies a marker-less caller instead of trusting its claim', async () => {
  const db = new MemoryDb();
  const actor: RequestUser = { uid, email: 'admin@example.test', admin: true, role: 'admin' };
  await assert.rejects(
    () => assertPlatformAdminAuthority(db as unknown as Firestore, actor),
    (error: unknown) => (error as { status?: number }).status === 403,
  );

  grantDirectory(db, true);
  const verified = await assertPlatformAdminAuthority(db as unknown as Firestore, actor);
  assert.equal(verified.admin, true);
  assert.equal(verified.platformAdminDirectoryChecked, true);
});

test('a verified admin is reauthorized before a person-scoped commit', async () => {
  const db = new MemoryDb();
  grantDirectory(db, true);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const definition = adminOnlyPersonCommand(counters);
  const input = { value: 'must not commit' };
  db.beforeTransaction = () => grantDirectory(db, false);
  const result = await runRegisteredCommand(
    fakeRequest(verifiedAdmin(), input, 'revoked-person-commit'),
    { definition, workspaceId: '', input },
    runnerDependencies(db),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 403);
  assert.equal(counters.runs, 0);
  assert.equal(db.read('commandRecords/last'), undefined);
});

test('every command rechecks target authorization at commit, not only admin commands', async () => {
  const db = new MemoryDb();
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  db.seed(`commandTargets/${targetId}`, { uid });
  db.beforeTransaction = () => db.seed(`commandTargets/${targetId}`, { uid: 'another-person' });
  const definition = {
    ...adminOnlyPersonCommand(counters),
    async authorizeInput(ctx: { db: Firestore; actor: string }, input: { value: string }) {
      const target = await ctx.db.collection('commandTargets').doc(input.value).get();
      if (target.data()?.uid !== ctx.actor) throw new CommandRefusal('Target ownership changed', 403, 'TARGET_CHANGED');
    },
  };
  const input = { value: targetId };
  const user = { uid, role: 'client', platformAdminDirectoryChecked: true, aal: 'aal2' } as RequestUser;
  const result = await runRegisteredCommand(
    fakeRequest(user, input, 'target-changed-before-commit'),
    { definition, workspaceId: '', input },
    runnerDependencies(db),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 403);
  assert.equal(counters.runs, 0, 'the handler never ran after the target changed');
  assert.equal(db.read('commandRecords/last'), undefined);
});

test('a support admin cannot keep authoring after the directory grant is revoked at commit', async () => {
  const db = new MemoryDb();
  const ticketId = 'support_commit_recheck';
  const workspaceId = 'ws_support_commit';
  grantDirectory(db, true);
  db.seed(`workspaces/${workspaceId}`, { uid: 'owner-1', members: ['owner-1'], roles: { 'owner-1': 'owner' } });
  db.seed(`supportTickets/${ticketId}`, {
    id: ticketId, workspaceId, uid: 'opener-1', subject: 'Support commit check', status: 'open',
  });
  const firstInput = { ticketId, status: 'pending_user' as const };
  const first = await runRegisteredCommand(
    fakeRequest(verifiedAdmin(), firstInput, 'support-admin-first'),
    { definition: supportPlatformStatusCommand, workspaceId: '', input: firstInput },
    runnerDependencies(db),
  );
  assert.equal(first.ok, true, JSON.stringify(first));

  db.beforeTransaction = () => grantDirectory(db, false);
  const secondInput = { ticketId, status: 'closed' as const };
  const second = await runRegisteredCommand(
    fakeRequest(verifiedAdmin(), secondInput, 'support-admin-revoked'),
    { definition: supportPlatformStatusCommand, workspaceId: '', input: secondInput },
    runnerDependencies(db),
  );
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.status, 403);
  assert.equal(db.read(`supportTickets/${ticketId}`)?.status, 'pending_user', 'the revoked admin did not change the ticket');
});

test('a stored result cannot replay after the target owner changes', async () => {
  const db = new MemoryDb();
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  db.seed(`commandTargets/${targetIdForReplay}`, { uid });
  const definition = {
    ...adminOnlyPersonCommand(counters),
    async authorizeInput(ctx: { db: Firestore; actor: string }, input: { value: string }) {
      const target = await ctx.db.collection('commandTargets').doc(input.value).get();
      if (target.data()?.uid !== ctx.actor) throw new CommandRefusal('Target is no longer owned by this actor', 403, 'TARGET_CHANGED');
    },
  };
  const input = { value: targetIdForReplay };
  const args = [
    fakeRequest(verifiedAdmin(), input, 'target-replay'),
    { definition, workspaceId: '', input },
    runnerDependencies(db),
  ] as const;
  const first = await runRegisteredCommand(...args);
  assert.equal(first.ok, true, JSON.stringify(first));
  db.seed(`commandTargets/${targetIdForReplay}`, { uid: 'another-person' });
  const replay = await runRegisteredCommand(...args);
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.status, 403);
  assert.equal(counters.runs, 1, 'the replay did not execute the handler again');
});

test('a target changed while the replay record is read cannot return the stored result', async () => {
  class ReplayTargetDb extends MemoryDb {
    armed = false;
    override read(path: string): Record<string, unknown> | undefined {
      if (this.armed && path.startsWith('idempotencyKeys/')) {
        this.armed = false;
        this.seed(`commandTargets/${targetIdForReplay}`, { uid: 'another-person' });
      }
      return super.read(path);
    }
  }
  const db = new ReplayTargetDb();
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  db.seed(`commandTargets/${targetIdForReplay}`, { uid });
  const definition = {
    ...adminOnlyPersonCommand(counters),
    async authorizeInput(ctx: { db: Firestore; actor: string }, input: { value: string }) {
      const target = await ctx.db.collection('commandTargets').doc(input.value).get();
      if (target.data()?.uid !== ctx.actor) throw new CommandRefusal('Target is no longer owned by this actor', 403, 'TARGET_CHANGED');
    },
  };
  const input = { value: targetIdForReplay };
  const operationId = 'target-replay-mid-read';
  const args = [
    fakeRequest(verifiedAdmin(), input, operationId),
    { definition, workspaceId: '', input },
    runnerDependencies(db),
  ] as const;
  const first = await runRegisteredCommand(...args);
  assert.equal(first.ok, true, JSON.stringify(first));
  db.armed = true;
  const replay = await runRegisteredCommand(...args);
  assert.equal(replay.ok, false, JSON.stringify(replay));
  if (!replay.ok) {
    assert.equal(replay.status, 403);
    assert.equal(replay.code, 'TARGET_CHANGED');
    assert.equal('data' in replay, false, 'the stored result was not returned');
  }
  assert.equal(counters.runs, 1, 'the replay did not execute the handler again');
});

test('a stored result cannot replay after the workspace role is downgraded', async () => {
  const ws = 'ws_role_replay';
  const workspaceOwner = 'owner-1';
  class ReplayRoleDb extends MemoryDb {
    armed = false;
    replayReads = 0;
    override read(path: string): Record<string, unknown> | undefined {
      if (this.armed && path === `workspaces/${ws}`) {
        this.replayReads++;
        if (this.replayReads === 2) {
          this.armed = false;
          seedWorkspace(this, ws, { members: [workspaceOwner, uid], roles: { [uid]: 'viewer' } });
        }
      }
      return super.read(path);
    }
  }
  const db = new ReplayRoleDb();
  seedWorkspace(db, ws, { members: [workspaceOwner, uid], roles: { [uid]: 'owner' } });
  grantDirectory(db, false);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const definition = recordingCommand(counters);
  const input = { workspaceId: ws, value: 'once', date: '2026-12-01' };
  const user = { uid, role: 'client', platformAdminDirectoryChecked: true, aal: 'aal2' } as RequestUser;
  const invoke = () => ({ definition, workspaceId: ws, input });
  const first = await runRegisteredCommand(fakeRequest(user, input, 'role-replay'), invoke(), runnerDependencies(db));
  assert.equal(first.ok, true, JSON.stringify(first));
  db.armed = true;
  const replay = await runRegisteredCommand(fakeRequest(user, input, 'role-replay'), invoke(), runnerDependencies(db));
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.equal(replay.status, 403);
  assert.equal(counters.runs, 1);
});

test('a legacy stored result cannot replay after directory revocation', async () => {
  const db = new MemoryDb();
  const workspaceId = 'ws_legacy_revoked';
  const operationId = 'legacy-revoked';
  grantDirectory(db, false);
  db.seed(`workspaces/${workspaceId}`, { uid: 'owner-1', members: ['owner-1'], roles: { 'owner-1': 'owner' } });
  const body = { workspaceId, transaction: { id: 'must-not-replay' } };
  const req = fakeRequest(verifiedAdmin(), body, operationId);
  const key = deriveScopedOperationKey(workspaceId, 'TRANSACTION_CREATE', operationId);
  db.seed(`idempotencyKeys/${key}`, {
    id: key, workspaceId, operationType: 'TRANSACTION_CREATE', actor: uid,
    payloadHash: requestPayloadHash(body), status: 'success', result: { id: 'must-not-replay' },
  });
  let status = 200;
  let answer: unknown;
  const res = {
    status(code: number) { status = code; return this; },
    json(payload: unknown) { answer = payload; return this; },
  };
  let handlerRuns = 0;
  await executeLegacyCommand(req, res as never, workspaceId, 'TRANSACTION_CREATE', async () => {
    handlerRuns++;
    return { id: 'must-not-replay' };
  }, undefined, { getDb: () => db as unknown as Firestore });
  assert.equal(status, 403, JSON.stringify(answer));
  assert.equal(handlerRuns, 0);
  assert.equal(db.read('commandRecords/legacy'), undefined);
});

test('a revoked admin cannot replay or preview with the old override', async () => {
  const db = new MemoryDb();
  const ws = 'ws_revoked_admin';
  seedWorkspace(db, ws, { uid: 'owner-1', members: [uid, 'owner-1'], roles: { [uid]: 'viewer', 'owner-1': 'owner' } });
  grantDirectory(db, true);
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const definition = { ...recordingCommand(counters), allowPlatformAdmin: true };
  const input = { workspaceId: ws, value: 'once' };
  const invoke = () => ({
    definition,
    workspaceId: ws,
    input,
  });
  const first = await runRegisteredCommand(
    fakeRequest(verifiedAdmin(), input, 'revoked-admin-replay'),
    invoke(),
    runnerDependencies(db),
  );
  assert.equal(first.ok, true);
  assert.equal(counters.runs, 1);

  grantDirectory(db, false);
  const replay = await runRegisteredCommand(
    fakeRequest(verifiedAdmin(), input, 'revoked-admin-replay'),
    invoke(),
    runnerDependencies(db),
  );
  assert.equal(replay.ok, false);
  assert.equal(counters.runs, 1, 'the revoked grant did not replay the write');

  const { previewCommand } = await import('../server/utils/commandExecutor');
  const preview = await previewCommand(
    fakeRequest(verifiedAdmin(), input),
    invoke(),
    runnerDependencies(db),
  );
  assert.equal(preview.ok, false);
  assert.equal(counters.previews, 0);
});

test('a grant service cannot replay a role change after the actor is revoked', async () => {
  const { setPlatformAdminRole } = await import('../server/services/adminIdentityService');
  const db = new MemoryDb();
  grantDirectory(db, true);
  const actor = { ...verifiedAdmin(), email: 'admin@example.test' };
  const target = { uid: 'target-directory-user', email: 'target@example.test' };
  const opts = { makeAdmin: true, operationId: 'directory-replay-revocation' };
  const first = await setPlatformAdminRole(db as unknown as Firestore, actor, target, opts);
  assert.equal(first.madeAdmin, true);
  assert.equal(db.read(`users/${target.uid}`)?.role, 'admin');

  grantDirectory(db, false);
  await assert.rejects(
    () => setPlatformAdminRole(db as unknown as Firestore, actor, target, opts),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
  assert.equal(db.read(`users/${target.uid}`)?.role, 'admin', 'the refused replay did not apply a new role outcome');
});

test('a replay fallback reuses one authority snapshot for its new write in the same transaction', async () => {
  const db = new MemoryDb();
  const ws = 'ws_replay_then_write';
  seedWorkspace(db, ws, {
    uid: 'workspace-owner', members: ['workspace-owner', uid], roles: { [uid]: 'viewer' },
  });
  grantDirectory(db, true);
  let allowReplay = true;
  const counters: TestCounters = { runs: 0, previews: 0, afterCommit: 0, audits: 0 };
  const definition = {
    ...recordingCommand(counters),
    allowPlatformAdmin: true,
    async idempotencyReplay() { return allowReplay; },
    idempotencyReplacementKey(scopedKey: string) { return scopedKey; },
  };
  const input = { workspaceId: ws, value: 'once', date: '2026-12-01' };
  const user = verifiedAdmin();
  const invoke = () => ({ definition, workspaceId: ws, input });
  const operationId = 'replay-then-write';
  const first = await runRegisteredCommand(
    fakeRequest(user, input, operationId), invoke(), runnerDependencies(db),
  );
  assert.equal(first.ok, true, JSON.stringify(first));

  // The old invoice/effect is no longer replayable. executeIdempotent must nevertheless run the
  // new write in this transaction, without refreshing the same directory rows a second time.
  allowReplay = false;
  let inTransaction = false;
  let currentTransactionDirectoryReads = 0;
  const readsByTransaction: number[] = [];
  const originalRead = db.read.bind(db);
  db.read = (path: string) => {
    if (inTransaction && (path === `admins/${uid}` || path === `users/${uid}`)) currentTransactionDirectoryReads++;
    return originalRead(path);
  };
  const originalRunTransaction = db.runTransaction.bind(db);
  db.runTransaction = (async (fn: Parameters<typeof originalRunTransaction>[0]) => {
    inTransaction = true;
    currentTransactionDirectoryReads = 0;
    try {
      const result = await originalRunTransaction(fn);
      readsByTransaction.push(currentTransactionDirectoryReads);
      return result;
    } finally { inTransaction = false; }
  }) as typeof db.runTransaction;
  try {
    const second = await runRegisteredCommand(
      fakeRequest(user, input, operationId), invoke(), runnerDependencies(db),
    );
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(counters.runs, 2, 'the declined replay executed one new write');
    assert.deepEqual(readsByTransaction, [2, 2], 'each transaction reads admins and users once; the write does not repeat the replay read');
  } finally {
    db.read = originalRead;
    db.runTransaction = originalRunTransaction;
  }
});
