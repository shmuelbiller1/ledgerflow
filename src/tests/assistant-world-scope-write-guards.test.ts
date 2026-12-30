import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import type { AgentGrantContext, AgentGrantRecord } from '../server/auth/agentGrant';
import {
  allowedDraftOperation,
  discoverAgentOperations,
  draftableCommands,
} from '../server/services/agentOperations';
import {
  draftStatus,
  partnerFindAction,
  partnerPrepareDrafts,
  partnerRecordDraft,
} from '../server/services/agentPrepare';
import { proposePartnerBill, runPartnerOperation } from '../server/services/agentPartner';
import { partnerRecordingLimit } from '../server/services/partnerRecording';
import { recordFloSteps } from '../server/services/floRecordingService';
import { recordInsideLimits, stepsInsideLimits, type RecordingHolder } from '../server/services/recordingAlone';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { sandboxBatch } from '../server/db/pg/sandboxBatch';
import { MemoryDb, owner, seedWorkspace } from './helpers/commandTestUtils';

function grantContext(workspace: Record<string, unknown>, overrides: Partial<AgentGrantRecord> = {}): AgentGrantContext {
  const grant: AgentGrantRecord = {
    id: 'grant_world_1',
    workspaceId: 'ws_world',
    personId: owner.uid,
    clientId: 'client_1',
    clientName: 'Partner App',
    purpose: 'Bookkeeping',
    operations: ['books.read', 'reports.read', 'drafts.prepare', 'drafts.record', 'bills.propose', 'status.read', 'capabilities.read'],
    fields: [],
    sources: [],
    budget: { requestsPerDay: 1000, evidencePerDay: 100, proposalsPerDay: 100 },
    status: 'active',
    policyVersion: '2026-01',
    oauthFlow: 'authorization_code_pkce',
    tokenVersion: 1,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2027-12-01T00:00:00Z',
    revokedAt: null,
    codeHash: null,
    codeChallenge: null,
    codeChallengeMethod: null,
    codeExpiresAt: null,
    codeUsedAt: null,
    refreshHash: null,
    refreshExpiresAt: null,
    usage: { day: '2026-12-01', requests: 0, evidence: 0, proposals: 0 },
    lastAccessAt: null,
    schedules: [],
    recordAlone: { enabled: true, askAboveCents: 50_000, currency: 'USD', byUid: owner.uid, at: '2026-12-01T00:00:00Z' },
    throughApp: { enabled: true, askAboveCents: 50_000, currency: 'USD', byUid: owner.uid, at: '2026-12-01T00:00:00Z' },
    ...overrides,
  };
  return {
    grant,
    client: {
      id: grant.clientId,
      workspaceId: grant.workspaceId,
      clientId: grant.clientId,
      name: grant.clientName,
      status: 'active',
      createdBy: owner.uid,
      createdAt: grant.createdAt,
      updatedAt: grant.updatedAt,
    },
    workspaceId: 'ws_world',
    workspace,
    personId: owner.uid,
    role: 'owner',
    plan: 'enterprise',
    operations: grant.operations,
    grantOperations: grant.operations,
    tokenScope: grant.operations,
    fields: grant.fields,
    sources: grant.sources,
    purpose: grant.purpose,
    budget: grant.budget,
    claims: {
      jti: 'jti_world_1',
      grantId: grant.id,
      clientId: grant.clientId,
      workspaceId: grant.workspaceId,
      personId: owner.uid,
      scope: grant.operations,
      tokenVersion: grant.tokenVersion,
      aud: 'ledgerflow-agent',
      iss: 'ledgerflow',
      iat: 1_764_547_200,
      exp: 1_796_083_200,
    } as AgentGrantContext['claims'],
  };
}

test('assistantWorldScope blocks draft discovery and admission in agentOperations', () => {
  const scoped = { uid: owner.uid, members: [owner.uid], currency: 'USD', assistantWorldScope: 'world-north' };
  const unscoped = { uid: owner.uid, members: [owner.uid], currency: 'USD', assistantWorldScope: null };

  assert.ok(draftableCommands(unscoped, owner).length > 0, 'unscoped workspace allows draftable commands');
  assert.equal(draftableCommands(scoped, owner).length, 0, 'world-scoped workspace offers no draftable commands');
  assert.equal(
    discoverAgentOperations({ user: owner, workspaceId: 'ws_world', workspace: scoped, policy: 'sandbox' }).commands.length,
    0,
    'discoverAgentOperations exposes no draft commands under world scope',
  );
  assert.throws(
    () => allowedDraftOperation({ user: owner, workspaceId: 'ws_world', workspace: scoped, policy: 'sandbox' }, 'bill.create'),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );
});

test('assistantWorldScope refuses partner drafts, draft previews (tryOut & draftStatus), bill proposals, and partner recording', async () => {
  const db = new MemoryDb();
  const ws = 'ws_world';
  seedWorkspace(db, ws, { currency: 'USD', assistantWorldScope: 'world-north' });
  const workspace = db.read(`workspaces/${ws}`)!;
  const ctx = grantContext(workspace);
  db.seed(`agentGrants/${ctx.grant.id}`, ctx.grant as unknown as Record<string, unknown>);

  // Partner action discovery
  assert.throws(
    () => partnerFindAction(ctx, { words: 'create bill' }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Partner draft prepare
  await assert.rejects(
    partnerPrepareDrafts(db as unknown as Firestore, ctx, { steps: [{ action: 'bill.create', input: {} }] }, 'idem-world-draft-1'),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Partner draft preview (tryOut: true)
  await assert.rejects(
    partnerPrepareDrafts(db as unknown as Firestore, ctx, { tryOut: true, steps: [{ action: 'bill.create', input: {} }] }, undefined),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Partner stored draft preview (draftStatus)
  await assert.rejects(
    draftStatus(db as unknown as Firestore, ctx, { id: 'dr_1', sandboxId: '00000000-0000-4000-8000-000000000001', requestHash: 'h', createdAt: '2026-12-01T00:00:00Z' }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Partner bill proposal from evidence
  await assert.rejects(
    proposePartnerBill(db as unknown as Firestore, ctx, { evidenceId: 'ev_1', accountId: 'acc_1' }, 'idem-world-prop-1'),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Partner recording without a person (throughApp)
  await assert.rejects(
    partnerRecordDraft(db as unknown as Firestore, ctx, 'dr_1', { revision: 'rev_1' }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // runPartnerOperation boundary refuses drafts.prepare, drafts.record, and bills.propose
  for (const op of ['drafts.prepare', 'drafts.record', 'bills.propose'] as const) {
    await assert.rejects(
      runPartnerOperation(db as unknown as Firestore, ctx, op, async () => 'should-not-run'),
      (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
      `runPartnerOperation must refuse ${op}`,
    );
  }
});

test('assistantWorldScope disables recording without a person for partner apps and Flo', async () => {
  const db = new MemoryDb();
  const ws = 'ws_world';
  const floSwitch = {
    enabled: true,
    askAboveCents: 50_000,
    currency: 'USD',
    byUid: owner.uid,
    at: '2026-12-01T00:00:00Z',
  };
  seedWorkspace(db, ws, {
    currency: 'USD',
    assistantWorldScope: 'world-north',
    scheduledWorkflows: { floRecording: floSwitch },
  });
  const scopedWs = db.read(`workspaces/${ws}`)!;
  const unscopedWs = { ...scopedWs, assistantWorldScope: null };
  const ctx = grantContext(scopedWs);

  assert.ok(partnerRecordingLimit(ctx.grant, 'record_alone', unscopedWs), 'unscoped allows record_alone');
  assert.ok(partnerRecordingLimit(ctx.grant, 'through_app', unscopedWs), 'unscoped allows through_app');
  assert.equal(partnerRecordingLimit(ctx.grant, 'record_alone', scopedWs), null, 'scoped disables record_alone');
  assert.equal(partnerRecordingLimit(ctx.grant, 'through_app', scopedWs), null, 'scoped disables through_app');

  // recordFloSteps returns null without touching reviewSandbox when workspace has assistantWorldScope
  const fakeReq = { user: owner, headers: {} } as never;
  const floResult = await recordFloSteps(
    db as unknown as Firestore,
    fakeReq,
    { workspaceId: ws, sandboxId: '00000000-0000-4000-8000-000000000001' },
    ['step_1'],
  );
  assert.equal(floResult, null, 'recordFloSteps must not record under assistantWorldScope');

  // Shared recordingAlone layer refuses stepsInsideLimits and recordInsideLimits under assistantWorldScope
  const step = {
    id: 'step_1',
    position: 1,
    command: 'bill.create',
    input: { bill: { vendorId: 'v1', amountCents: 1000, currency: 'USD', date: '2026-12-10' } },
    preview: { title: 'Create bill', lines: [], effects: [], allocatedIds: {}, effectiveDate: '2026-12-10' },
    dependencies: [],
    recordIds: [],
    state: 'pending' as const,
    inverse: null,
    failureReason: null,
  };
  const holder: RecordingHolder = {
    limit: floSwitch,
    groups: ['bills'],
    spentToday: 0,
    workspaceId: ws,
    sandboxId: '00000000-0000-4000-8000-000000000001',
    home: 'USD',
    workspace: scopedWs,
    request: fakeReq,
    marks: { via: 'flo_record', switchedOnBy: owner.uid, recordedAlone: true },
    readAgain: async () => null,
    addToDay: async () => {},
  };
  const fakeReview = {
    id: holder.sandboxId,
    revision: 'rev1',
    steps: [step],
    outcome: 'review' as const,
    accepted: [],
    skipped: [],
    plan: { readyStepIds: ['step_1'] },
    context: { workspaceName: 'W', currency: 'USD', submittedBy: owner.uid, source: 'assistant' as const, freshAt: '2026-12-10T00:00:00Z' },
  };
  const inside = await stepsInsideLimits(db as unknown as Firestore, holder, fakeReview as never, [step], { now: Date.parse('2026-12-10T00:00:00Z') });
  assert.deepEqual(inside.ids, [], 'stepsInsideLimits selects zero steps under assistantWorldScope');
  assert.equal(inside.waiting.length, 1);

  await assert.rejects(
    recordInsideLimits(db as unknown as Firestore, holder, fakeReview as never, { ids: ['step_1'], converted: new Map([['step_1', 1000]]) }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );
});

test('reviewSandbox refuses assistant drafts, draft previews, tryOut, Flo turn drafts, and recording under assistantWorldScope', async () => {
  const ws = 'ws_world_sbx';
  const sandboxId = '00000000-0000-4000-8000-000000000009';
  const workspace = { uid: owner.uid, members: [owner.uid], currency: 'USD', assistantWorldScope: 'world-north' };
  const fakeDb = new MemoryDb();
  fakeDb.seed(`workspaces/${ws}`, workspace);
  // Minimal sandboxBatch stub that supplies a runner returning the live scoped workspace row.
  const runner = {
    query: async (sql: string) => {
      if (sql.includes('workspaces')) return { rows: [{ data: workspace }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  (fakeDb as unknown as Record<PropertyKey, unknown>)[sandboxBatch] = async (fn: (b: unknown) => Promise<unknown>) =>
    fn({ runner, draft: async () => undefined, live: async () => undefined });
  (fakeDb as unknown as Record<string, unknown>).tableSource = (name: string) => `public."${name}"`;

  const scope = { workspaceId: ws, sandboxId };
  const assistantReq = { user: { ...owner, assistantSandboxId: sandboxId }, headers: {} } as never;
  const personReq = { user: owner, headers: {} } as never;

  // Assistant token draft preview (review) & draft (add)
  await assert.rejects(
    reviewSandbox(assistantReq, scope, { kind: 'review' }, fakeDb as unknown as Firestore),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );
  await assert.rejects(
    reviewSandbox(assistantReq, scope, { kind: 'add', command: 'bill.create', input: {} }, fakeDb as unknown as Firestore),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Flo turn drafting (signed-in person request with TurnExecution)
  const execution = { workspaceId: ws, userId: owner.uid, sandboxId, scope: 'sandbox' as const, turnId: 't1', attemptId: 'a1' };
  await assert.rejects(
    reviewSandbox(personReq, scope, { kind: 'add', command: 'bill.create', input: {} }, fakeDb as unknown as Firestore, execution as never),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // tryOut draft preview
  await assert.rejects(
    reviewSandbox(personReq, scope, { kind: 'add-batch', steps: [{ command: 'bill.create', input: {} }] }, fakeDb as unknown as Firestore, undefined, { tryOut: true }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Recording without a person
  await assert.rejects(
    reviewSandbox(personReq, scope, { kind: 'accept', revision: 'r1' }, fakeDb as unknown as Firestore, undefined, {
      recording: { via: 'flo_record', switchedOnBy: owner.uid, recordedAlone: true },
    }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'ASSISTANT_WORLD_SCOPE',
  );

  // Signed-in human person reviewing their sandbox is NOT blocked by ASSISTANT_WORLD_SCOPE (reaches SANDBOX_NOT_FOUND on empty runner)
  await assert.rejects(
    reviewSandbox(personReq, scope, { kind: 'review' }, fakeDb as unknown as Firestore),
    (err: { status?: number; code?: string }) => err.status === 404 && err.code === 'SANDBOX_NOT_FOUND',
  );
});

