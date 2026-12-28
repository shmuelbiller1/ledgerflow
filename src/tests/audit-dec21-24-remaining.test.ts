/**
 * Verified regression suite for the remaining, uncontested period-lock guard and
 * sandbox add-batch position bugs from Issue #1671 (reconciled against AI #1's
 * review comments and origin/main ba4c8e6, with zero overlap with merged PRs
 * #1677/#1679/#1687/#1695 or open PRs #1704/#1703/#1691).
 *
 * Only the two groups AI #1 asked to keep are covered here:
 *  - BUG-14: requireOpenPeriod early guard (dual existing/proposed period lock,
 *    issueDate, vendorCredit container, nested non-string dates)
 *  - BUG-32(d): add-batch contiguous monotonic positions
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SYSTEM_SALT ||= 'test-ledgerflow-salt-32b-deterministic';
import type { Firestore } from '../server/db/firestore';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { reviewSandbox } from '../server/commands/sandboxReview';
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

describe('BUG-32(d): sandbox add-batch assigns contiguous monotonic positions', () => {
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

  test('add-batch assigns contiguous monotonic positions even when an entry is skipped as duplicate', async () => {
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
