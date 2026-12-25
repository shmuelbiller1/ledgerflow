/**
 * Verified regression suite for the remaining, uncontested access, idempotency,
 * sandbox-review, OAuth grant, and early period-lock guard bugs from Issue #1671
 * (reconciled against AI #1's review comments and origin/main 92162c6, with zero
 * overlap with merged PRs #1677/#1679/#1687/#1695 or open PRs #1704/#1703/#1691).
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { CommandRegistry } from '../server/commands/registry';
import { createDefaultCommandRegistry } from '../server/commands/defaultRegistry';
import { executeCommand } from '../server/utils/commandExecutor';
import type { Response as ExpressResponse } from 'express';
import { paymentCreditApplyCommand, paymentDepositCommand } from '../server/commands/payments';
import { reviewSandbox } from '../server/commands/sandboxReview';
import { exchangeAgentGrantCode, issueAgentAccessToken, type AgentGrantRecord } from '../server/auth/agentGrant';
import { assistantAuthenticate, issueAssistantToken } from '../server/auth/assistantToken';
import { requireOpenPeriod } from '../server/middleware/periodLock';
import { sandboxBatch } from '../server/db/pg/sandboxBatch';
import { runCommandStage } from '../server/db/pg/commandStage';

import type { StoredStep } from '../server/db/pg/sandboxReviewStore';
import type { Runner } from '../server/db/pg/sql';
import type { Request, Response } from 'express';

const SBX_ID = '11111111-1111-4111-8111-111111111111';

const prevSecret = process.env.SESSION_SECRET;
before(() => { process.env.SESSION_SECRET = 'test-session-secret-32chars-minimum!!'; });
after(() => {
  if (prevSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = prevSecret;
});

describe('BUG-31: headerless retry of payment.creditapply and payment.deposit replays cleanly', () => {
  test('paymentCreditApplyCommand and paymentDepositCommand opt into implicitIdempotency, while creditsautoapply does not block fresh runs', () => {
    assert.equal(paymentCreditApplyCommand.implicitIdempotency, true, 'payment.creditapply must opt into implicitIdempotency');
    assert.equal(paymentDepositCommand.implicitIdempotency, true, 'payment.deposit must opt into implicitIdempotency');
    const registry = createDefaultCommandRegistry();
    const auto = registry.get('payment.creditsautoapply');
    assert.ok(auto);
    assert.notEqual(auto!.implicitIdempotency, true, 'creditsautoapply must not block new credits for 10 minutes');
  });

  test('executeCommand replays headerless retry of payment.creditapply and payment.deposit once implicitIdempotency is enabled', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD' });
    let calls = 0;
    const reg = new CommandRegistry();
    reg.register({
      name: 'test.creditapply',
      scope: 'workspace',
      input: paymentCreditApplyCommand.input,
      roles: ['owner', 'accountant', 'bookkeeper'],
      risk: 'normal',
      implicitIdempotency: paymentCreditApplyCommand.implicitIdempotency,
      describe: {
        sentence: 'Test credit apply command exercising implicit idempotency on headerless retry.',
        example: { workspaceId, kind: 'customer', creditId: 'cn1', documentId: 'inv1', amountCents: 1000 },
        refusals: [{ code: 'INVALID_INPUT', when: 'Input is invalid.', next: 'Fix input.' }],
      },
      handler: async () => ({ applied: ++calls }),
      preview: async () => ({ title: 'Test', lines: [] }),
      audit: () => null,
      inverse: () => null,
    });
    let depositCalls = 0;
    reg.register({
      name: 'test.deposit',
      scope: 'workspace',
      input: paymentDepositCommand.input,
      roles: ['owner', 'accountant', 'bookkeeper'],
      risk: 'normal',
      implicitIdempotency: paymentDepositCommand.implicitIdempotency,
      describe: {
        sentence: 'Test deposit command exercising implicit idempotency on headerless retry.',
        example: { workspaceId, bankAccountId: 'bank_1', paymentIds: ['p1'] },
        refusals: [{ code: 'INVALID_INPUT', when: 'Input is invalid.', next: 'Fix input.' }],
      },
      handler: async () => ({ deposited: ++depositCalls }),
      preview: async () => ({ title: 'Deposit', lines: [] }),
      audit: () => null,
      inverse: () => null,
    });
    const deps = { getDb: () => db as unknown as Firestore, auditWriter: async () => 'a1', outboxWriter: false as const };
    const def = reg.get('test.creditapply')!;
    const input = { kind: 'customer' as const, creditId: 'cn1', documentId: 'inv1', amountCents: 1000 };
    const req = { body: { workspaceId, input }, user: { uid: owner.uid, email: owner.email }, headers: {}, params: {}, query: {}, method: 'POST', url: '/api/v1/commands/test.creditapply' } as never;
    const res1 = { code: 200, body: undefined as unknown, status(c: number) { this.code = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    const res2 = { code: 200, body: undefined as unknown, status(c: number) { this.code = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    const o1 = await executeCommand(req, res1 as unknown as ExpressResponse, { definition: def, workspaceId, input }, deps);
    const o2 = await executeCommand(req, res2 as unknown as ExpressResponse, { definition: def, workspaceId, input }, deps);
    assert.equal(calls, 1, `headerless retry of payment.creditapply must execute once (executed ${calls} times)`);
    assert.equal(o1.ok, true);
    assert.equal(o2.ok, true);
    assert.deepEqual((o1 as { data?: unknown }).data, { applied: 1 });
    assert.deepEqual((o2 as { data?: unknown }).data, { applied: 1 });

    const depDef = reg.get('test.deposit')!;
    const depInput = { bankAccountId: 'bank_1', paymentIds: ['p1'] };
    const depReq = { body: { workspaceId, input: depInput }, user: { uid: owner.uid, email: owner.email }, headers: {}, params: {}, query: {}, method: 'POST', url: '/api/v1/commands/test.deposit' } as never;
    const d1 = await executeCommand(depReq, res1 as unknown as ExpressResponse, { definition: depDef, workspaceId, input: depInput }, deps);
    const d2 = await executeCommand(depReq, res2 as unknown as ExpressResponse, { definition: depDef, workspaceId, input: depInput }, deps);
    assert.equal(depositCalls, 1, `headerless retry of payment.deposit must execute once (executed ${depositCalls} times)`);
    assert.equal(d1.ok, true);
    assert.equal(d2.ok, true);
    assert.deepEqual((d1 as { data?: unknown }).data, { deposited: 1 });
    assert.deepEqual((d2 as { data?: unknown }).data, { deposited: 1 });
  });
});

describe('BUG-32(b,c,d): sandbox review edit-many role check, single-add draftId dedupe, and add-batch positions', () => {
  async function attachMemorySandboxBatch(db: MemoryDb, sbxId: string, initialSteps: StoredStep[] = []) {
    const state = {
      steps: [...initialSteps] as StoredStep[],
      open: true,
    };
    const runner: Runner = {
      async query(sql: string, params: unknown[] = []) {
        const s = sql.toLowerCase();
        if (s.includes('from public."workspaces"')) {
          const ws = db.read(`workspaces/${String(params[0])}`);
          return { rows: ws ? [{ id: String(params[0]), data: ws }] : [], rowCount: ws ? 1 : 0 } as never;
        }
        if (s.includes('from public."chartaccounts"')) {
          const snaps = await db.collection('chartAccounts').where('workspaceId', '==', String(params[0])).get();
          return { rows: snaps.docs.map(d => ({ id: d.id, data: d.data() })), rowCount: snaps.docs.length } as never;
        }
        if (s.includes('overlay_bytes') && s.startsWith('select')) {
          return { rows: [{ used: '0' }], rowCount: 1 } as never;
        }
        if (s.includes('from sandbox.sandboxes') && s.includes('for update')) {
          return { rows: state.open ? [{ id: sbxId, person: String(params[0] === workspaceId ? (db.read(`sandboxes/${sbxId}`)?.personId || owner.uid) : owner.uid) }] : [], rowCount: state.open ? 1 : 0 } as never;
        }
        if (s.includes('from sandbox."sandboxsteps"') && s.startsWith('select')) {
          const ordered = [...state.steps].sort((a, b) => a.position - b.position);
          return { rows: ordered.map(step => ({
            ...step,
            recordIds: step.recordIds ?? [],
            dependencies: step.dependencies ?? [],
            failureReason: step.failureReason ?? null,
            inverse: step.inverse ?? null,
            attemptId: step.attemptId ?? null,
          })), rowCount: ordered.length } as never;
        }
        if (s.includes('insert into sandbox."sandboxsteps"')) {
          const id = String(params[1]);
          const pos = Number(params[2]);
          const cmd = String(params[3]);
          const input = JSON.parse(String(params[4]));
          const recordIds = JSON.parse(String(params[5]));
          const dependencies = JSON.parse(String(params[6]));
          const preview = JSON.parse(String(params[7]));
          const stepState = String(params[8]) as StoredStep['state'];
          const failureReason = params[9] ? String(params[9]) : null;
          const inverse = params[10] ? JSON.parse(String(params[10])) : null;
          const attemptId = params[11] ? String(params[11]) : null;
          const existingIdx = state.steps.findIndex(st => st.id === id);
          const row: StoredStep = { id, position: pos, command: cmd, input, recordIds, dependencies, preview, state: stepState, failureReason, inverse, attemptId };
          if (existingIdx >= 0) state.steps[existingIdx] = row;
          else state.steps.push(row);
          return { rows: [], rowCount: 1 } as never;
        }
        if (s.includes('delete from sandbox."sandboxsteps"')) {
          const delIds = new Set((params[1] as string[]) || []);
          state.steps = state.steps.filter(st => !delIds.has(st.id));
          return { rows: [], rowCount: 1 } as never;
        }
        if (s.includes('update sandbox.sandboxes')) {
          if (params[5] === true) state.open = false;
          return { rows: [], rowCount: 1 } as never;
        }
        return { rows: [], rowCount: 0 } as never;
      },
    };
    const sandboxDb = Object.assign(Object.create(db), {
      sandboxId: sbxId,
      forSandbox: () => sandboxDb,
      tablesExist: async () => false,
    }) as unknown as Firestore;
    (db as unknown as { forSandbox: (id: string) => unknown }).forSandbox = () => sandboxDb;
    const fakeTx = {
      get: (ref: { get: () => Promise<unknown> }) => ref.get(),
      getAll: (...refs: unknown[]) => db.getAll(...(refs as never[])),
      set: (ref: { set: (d: unknown, o?: unknown) => unknown }, d: unknown, o?: unknown) => ref.set(d, o),
      create: (ref: { create: (d: unknown) => unknown }, d: unknown) => ref.create(d),
      update: (ref: { update: (d: unknown, o?: unknown) => unknown }, d: unknown, o?: unknown) => ref.update(d, o),
      delete: (ref: { delete: () => unknown }) => ref.delete(),
      tablesExist: async () => false,
      flush: () => {},
    };
    // Provide the real stageWrites symbol expected by runCommandStage
    const { stageWrites } = await import('../server/db/pg/commandStage');
    (fakeTx as Record<symbol, unknown>)[stageWrites] = () => [];
    const fakeBatch = {
      runner,
      live: async (_opts: unknown, work: (l: Firestore, t: unknown) => Promise<unknown>) => work(db as unknown as Firestore, fakeTx),
      draft: async (_id: string, work: (phase: { runner: Runner; stage: (opts: never, call: (d: Firestore, t: unknown) => Promise<unknown>) => Promise<unknown> }) => Promise<unknown>) =>
        work({
          runner,
          stage: (opts, call) => runCommandStage(sandboxDb, runner, fakeTx as never, { failure: undefined }, opts, () => call(sandboxDb, fakeTx)),
        }),
    };
    (db as unknown as Record<symbol, unknown>)[sandboxBatch] = async <R,>(work: (b: unknown) => Promise<R>) => work(fakeBatch);
    return state;
  }

  function seedSandbox(sbxId: string) {
    const db = new MemoryDb();
    (db as unknown as { tableSource: (col: string) => string }).tableSource = (col: string) => `public."${col}"`;
    seedWorkspace(db, workspaceId, {
      currency: 'USD',
      roles: { [owner.uid]: 'owner', bk1: 'bookkeeper' },
      defaultAccountMappings: { ap: 'ap_1', cash: 'cash_1' },
      dimensions: [{ id: 'project', name: 'Project' }],
    });
    db.seed('projects/proj_1', { id: 'proj_1', workspaceId, name: 'Alpha' });
    db.seed('chartAccounts/acc_1', { id: 'acc_1', workspaceId, name: 'Supplies', type: 'expense', category: 'Operating' });
    db.seed('chartAccounts/ap_1', { id: 'ap_1', workspaceId, name: 'Accounts Payable', type: 'liability', category: 'Payables' });
    db.seed('chartAccounts/cash_1', { id: 'cash_1', workspaceId, name: 'Bank', type: 'asset', category: 'Cash' });
    db.seed('vendors/v1', { id: 'v1', workspaceId, name: 'Acme' });
    db.seed(`sandboxes/${sbxId}`, { id: sbxId, workspaceId, personId: owner.uid, status: 'open', createdAt: '2026-12-01T00:00:00Z' });
    return db;
  }

  test('BUG-32(b): assistant token with restricted role cannot use edit-many to edit steps of a command outside its role', async () => {
    const db = seedSandbox(SBX_ID);
    const stepId = '22222222-2222-4222-8222-222222222222';
    // 'inventory.stockpolicy' is owner-only (roles: ['owner'], NOT 'bookkeeper')
    const existing: StoredStep = {
      id: stepId, position: 1, command: 'inventory.stockpolicy',
      input: { workspaceId, itemId: 'it1', allowNegative: false },
      recordIds: [], dependencies: [],
      state: 'pending',
      preview: { title: 'Stock policy', lines: [], effects: [], allocatedIds: {} },
      failureReason: null, inverse: null, attemptId: null,
    };
    await attachMemorySandboxBatch(db, SBX_ID, [existing]);
    const tok = issueAssistantToken({ sandboxId: SBX_ID, personId: owner.uid, workspaceId, role: 'bookkeeper' }).token;
    const reqWithHeader = { body: {}, headers: { authorization: `Bearer ${tok}` } } as unknown as Record<string, unknown>;
    let authErr: unknown;
    assistantAuthenticate(reqWithHeader as never, { status: () => ({ json: () => undefined }) } as never, ((err?: unknown) => { authErr = err; }) as never);
    assert.equal(authErr, undefined, 'assistantAuthenticate must accept the valid lfa_ token');
    const cur = await reviewSandbox(reqWithHeader as never, { workspaceId, sandboxId: SBX_ID }, { kind: 'review' }, db as unknown as Firestore);
    await assert.rejects(
      () => reviewSandbox(reqWithHeader as never, { workspaceId, sandboxId: SBX_ID }, {
        kind: 'edit-many', revision: cur.revision, stepIds: [stepId], patch: { accountId: 'acc_1' },
      }, db as unknown as Firestore),
      (err: { code?: string; status?: number; message?: string }) =>
        err.code === 'ROLE_REQUIRED' && err.status === 403 && /outside the role granted/i.test(String(err.message || '')),
      'edit-many on an owner-only step must be refused with 403 ROLE_REQUIRED (outside the role granted) for a bookkeeper assistant token',
    );
  });

  test('BUG-32(c): partner single add with draftId replays idempotently instead of drafting twice', async () => {
    const db = seedSandbox(SBX_ID);
    await attachMemorySandboxBatch(db, SBX_ID, []);
    db.seed('agentGrants/g1', {
      id: 'g1', workspaceId, clientId: 'partner-1', clientName: 'Partner', personId: owner.uid,
      operations: ['drafts.prepare', 'capabilities.read', 'reports.read', 'status.read'],
      fields: ['totals'], sources: ['partner-upload'], purpose: 'AP',
      budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
      status: 'active', policyVersion: 'partner-policy-v1', oauthFlow: 'client_credentials',
      expiresAt: '2099-01-01T00:00:00Z', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      revokedAt: null, tokenVersion: 1, usage: { day: '2026-12-24', requests: 0, evidence: 0, proposals: 0 },
    });
    const { token } = issueAgentAccessToken({
      grantId: 'g1', clientId: 'partner-1', personId: owner.uid, workspaceId, tokenVersion: 1,
      scope: ['drafts.prepare', 'capabilities.read', 'reports.read', 'status.read'],
    });
    const req = {
      body: {},
      user: { uid: owner.uid, email: owner.email, agentGrantId: 'g1', agentGrantVersion: 1 },
      headers: { authorization: `Bearer ${token}` },
    };
    const billIn1 = { bill: { vendorId: 'v1', vendorName: 'Acme', number: 'B-1', date: '2026-12-20', dueDate: '2026-12-30', status: 'pending' as const, amountCents: 1000, accountId: 'acc_1' }, postingDay: '2026-12-20' };
    const first = await reviewSandbox(req as never, { workspaceId, sandboxId: SBX_ID }, {
      kind: 'add', command: 'bill.create',
      input: billIn1,
      draftId: 'draft_single_1',
    } as never, db as unknown as Firestore);
    const second = await reviewSandbox(req as never, { workspaceId, sandboxId: SBX_ID }, {
      kind: 'add', command: 'bill.create',
      input: billIn1,
      draftId: 'draft_single_1',
    } as never, db as unknown as Firestore);
    assert.equal(second.steps.length, 1, `retried single add with same draftId must not create a second step (got ${second.steps.length})`);
    assert.equal(second.steps[0].id, first.steps[0].id);
  });

  test('BUG-32(d): add-batch assigns contiguous monotonic positions even when an entry is skipped as duplicate', async () => {
    const db = seedSandbox(SBX_ID);
    const id1 = '22222222-2222-4222-8222-222222222222';
    const id2 = '33333333-3333-4333-8333-333333333333';
    const billIn1 = { bill: { vendorId: 'v1', vendorName: 'Acme', number: 'B-1', date: '2026-12-20', dueDate: '2026-12-30', status: 'pending' as const, amountCents: 1000, accountId: 'acc_1' }, postingDay: '2026-12-20' };
    const billIn2 = { bill: { vendorId: 'v1', vendorName: 'Acme', number: 'B-2', date: '2026-12-20', dueDate: '2026-12-30', status: 'pending' as const, amountCents: 2000, accountId: 'acc_1' }, postingDay: '2026-12-20' };
    const existing: StoredStep = {
      id: id1, position: 1, command: 'bill.create',
      input: billIn1,
      recordIds: [], dependencies: [],
      state: 'pending',
      preview: { title: 'Bill 1', lines: [], effects: [], allocatedIds: {} },
      failureReason: null, inverse: null, attemptId: null,
    };
    await attachMemorySandboxBatch(db, SBX_ID, [existing]);
    const req = { body: {}, user: { uid: owner.uid, email: owner.email }, headers: {} };
    const res = await reviewSandbox(req as never, { workspaceId, sandboxId: SBX_ID }, {
      kind: 'add-batch',
      steps: [
        { stepId: id1, command: 'bill.create', input: billIn1 },
        { stepId: id2, command: 'bill.create', input: billIn2 },
      ],
    }, db as unknown as Firestore);
    assert.equal(res.steps.length, 2);
    assert.deepEqual(res.steps.map(s => s.position), [1, 2], `expected contiguous positions [1, 2], got ${JSON.stringify(res.steps.map(s => s.position))}`);
  });
});

describe('BUG-36: exchangeAgentGrantCode requires redirectUri whenever grant has a bound redirectUri', () => {
  test('omitting redirectUri when the grant has an approved redirectUri is refused (RFC 6749 §4.1.3)', async () => {
    const now = Date.now();
    const code = 'code_valid_redirect_test_1234567890';
    const { agentGrantKey } = await import('../server/auth/agentGrant');
    const hash = (v: string) => crypto.createHmac('sha256', agentGrantKey('secret')).update(v).digest('hex');
    const grant: AgentGrantRecord = {
      id: 'grant_ruri_1', workspaceId: 'ws_1', clientId: 'partner-1', clientName: 'Partner', personId: 'p1',
      operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
      purpose: 'AP assistant', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
      status: 'active', policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code',
      redirectUri: 'https://partner.example/callback',
      expiresAt: new Date(now + 60_000).toISOString(), createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
      revokedAt: null, tokenVersion: 1, codeHash: hash(code), codeChallenge: null, codeChallengeMethod: null,
      codeExpiresAt: new Date(now + 60_000).toISOString(), codeUsedAt: null, refreshHash: null,
      refreshExpiresAt: null, usage: { day: '2026-12-24', requests: 0, evidence: 0, proposals: 0 },
      lastAccessAt: null, lastError: null, schedules: [],
    };
    let stored = grant;
    const ref = { get: async () => ({ exists: true, data: () => stored }) };
    const db = {
      collection: () => ({ doc: () => ref }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        get: async () => ({ exists: true, data: () => stored }),
        set: (_r: unknown, d: AgentGrantRecord) => { stored = d; },
      }),
    } as unknown as Firestore;

    await assert.rejects(
      () => exchangeAgentGrantCode(db, { grantId: grant.id, clientId: grant.clientId, code }, now),
      (err: { code?: string; status?: number }) => err.code === 'INVALID_GRANT' && err.status === 400,
      'omitted redirectUri must be refused when grant specifies redirectUri',
    );
  });

  test('omitting redirectUri still succeeds when the grant did not bind one (newer OAuth apps unaffected)', async () => {
    const now = Date.now();
    const code = 'code_no_redirect_bound_1234567890';
    const verifier = 'pkce_verifier_no_redirect_bound_1234567890abcdef';
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const { agentGrantKey } = await import('../server/auth/agentGrant');
    const hash = (v: string) => crypto.createHmac('sha256', agentGrantKey('secret')).update(v).digest('hex');
    const grant: AgentGrantRecord = {
      id: 'grant_no_ruri', workspaceId: 'ws_1', clientId: 'partner-2', clientName: 'Native App', personId: 'p1',
      operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
      purpose: 'OAuth native client', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
      status: 'active', policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code_pkce',
      expiresAt: new Date(now + 60_000).toISOString(), createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
      revokedAt: null, tokenVersion: 1, codeHash: hash(code), codeChallenge: challenge, codeChallengeMethod: 'S256',
      codeExpiresAt: new Date(now + 60_000).toISOString(), codeUsedAt: null, refreshHash: null,
      refreshExpiresAt: null, usage: { day: '2026-12-24', requests: 0, evidence: 0, proposals: 0 },
      lastAccessAt: null, lastError: null, schedules: [],
    };
    let stored = grant;
    const ref = { get: async () => ({ exists: true, data: () => stored }) };
    const db = {
      collection: () => ({ doc: () => ref }),
      runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        get: async () => ({ exists: true, data: () => stored }),
        set: (_r: unknown, d: AgentGrantRecord) => { stored = d; },
      }),
    } as unknown as Firestore;

    const tokens = await exchangeAgentGrantCode(db, { grantId: grant.id, clientId: grant.clientId, code, codeVerifier: verifier }, now);
    assert.ok(tokens.access_token.startsWith('lfp_'));
  });
});

describe('BUG-14: requireOpenPeriod early guard catches moving out of closed period, vendorCredit, issueDate, nested non-string dates', () => {
  function makeMockRes() {
    const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
    const res = {
      status(code: number) { state.statusCode = code; return this; },
      json(body: unknown) { state.body = body; return this; },
    } as unknown as Response;
    return { res, state };
  }

  test('blocks PUT moving an existing document inside a closed period to an open date', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', lockDate: '2026-10-31' });
    db.seed('transactions/tx_closed', { id: 'tx_closed', workspaceId, date: '2026-10-15', status: 'completed', amountCents: 1000 });
    const mw = requireOpenPeriod('transactions', db);
    const { res, state } = makeMockRes();
    let nextCalled = false;
    const req = {
      method: 'PUT',
      params: { id: 'tx_closed' },
      body: { workspaceId, date: '2026-11-05' },
      query: {},
      user: { uid: owner.uid },
    } as unknown as Request;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false, 'moving a closed-period document to an open date must be refused early');
    assert.equal(state.statusCode, 400);
    assert.equal((state.body as { code?: string }).code, 'PERIOD_LOCKED');
  });

  test('checks issueDate on bills and rejects non-string nested date on vendorCredit / partialUpdate', async () => {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { currency: 'USD', lockDate: '2026-10-31' });
    const mw = requireOpenPeriod(undefined, db);

    // Bill with only issueDate inside closed period
    const r1 = makeMockRes();
    let next1 = false;
    await mw({ method: 'POST', params: {}, body: { workspaceId, bill: { issueDate: '2026-10-12' } }, query: {}, user: { uid: owner.uid } } as unknown as Request, r1.res, () => { next1 = true; });
    assert.equal(next1, false, 'bill.issueDate in closed period must be refused');
    assert.equal(r1.state.statusCode, 400);

    // Non-string date in vendorCredit / partialUpdate
    const r2 = makeMockRes();
    let next2 = false;
    await mw({ method: 'PATCH', params: {}, body: { workspaceId, vendorCredit: { date: 20261012 } }, query: {}, user: { uid: owner.uid } } as unknown as Request, r2.res, () => { next2 = true; });
    assert.equal(next2, false, 'non-string date in vendorCredit must be rejected with 400');
    assert.equal(r2.state.statusCode, 400);
  });
});
