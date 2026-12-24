/**
 * #1470 E18 (docs/PLAN.md §21): Flo records inside the same shared limits as an outside app, on real PostgreSQL.
 * The Flo path records through `reviewSandbox` accept (the person's yes door), records allowed work once, keeps the
 * same revision behaviour as the app path, applies the optional day total, and leaves outside work pending.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { createSandboxPersonRouter } from '../server/routes/sandboxRoutes';
import { recordFloPreparedSteps } from '../server/services/floRecording';
import type { RequestUser, UserRequest } from '../server/auth/requestUser';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { sandboxFixture, type SandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
let db: Firestore;
before(() => { if (url) db = new Firestore({ connectionString: url, max: 8 }); });
after(async () => { if (db) await db.terminate(); });

const asPerson = (user: RequestUser) => ({ user, headers: {} } as unknown as UserRequest);

const journalInput = (f: SandboxFixture, cents: number, description: string) => ({
  transaction: {
    workspaceId: f.workspaceId, date: '2026-10-20', description,
    lines: [{ accountId: f.id('rent'), amountCents: cents }, { accountId: f.id('bank'), amountCents: -cents }],
  },
});

const enableFlo = async (f: SandboxFixture, recordAlone: Record<string, unknown> = {}, groups?: string[]) => {
  const now = Date.parse('2026-03-20T12:00:00.000Z');
  await db.doc(`workspaces/${f.workspaceId}`).update({
    floRecording: {
      recordAlone: {
        enabled: true, byUid: f.owner.uid, at: '2026-03-01T00:00:00.000Z', askAboveCents: 5000, currency: 'USD', ...recordAlone,
      },
      ...(groups !== undefined ? { groups } : {}),
    },
  });
  return now;
};

const transactionsNamed = async (workspaceId: string, description: string) => {
  const snap = await db.collection('transactions').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(doc => doc.data()).filter(row => row.description === description);
};

const refusal = async (work: () => Promise<unknown>) => {
  try {
    await work();
    assert.fail('expected a refusal');
  } catch (error) {
    assert.ok(error instanceof CommandRefusal, String(error));
    return error;
  }
};

describe('#1470 E18 Flo recording limits (PostgreSQL)', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  test('an allowed Flo command records once with the app path’s revision behaviour, and the day total applies', async t => {
    const f = await sandboxFixture(db, t, { prefix: 'flo18rev', workspace: { bypassBilling: true } });
    const now = await enableFlo(f, { askAbovePerDayCents: 2500 });
    const reason = await refusal(() => recordFloPreparedSteps(db, asPerson(f.owner),
      { workspaceId: f.workspaceId, sandboxId: f.sandboxId }, {}, { now }));
    assert.equal(reason.code, 'INVALID_INPUT');

    const first = await f.add('journal.create', journalInput(f, 2500, 'Flo alone once'));
    const firstStep = first.steps.at(-1)!;
    const scope = { workspaceId: f.workspaceId, sandboxId: f.sandboxId };
    const done = await recordFloPreparedSteps(db, asPerson(f.owner), scope,
      { revision: first.revision }, { stepIds: [firstStep.id], now });
    assert.equal(done.recorded, true);
    assert.deepEqual(done.accepted, [firstStep.id]);

    const saved = await transactionsNamed(f.workspaceId, 'Flo alone once');
    assert.equal(saved.length, 1);
    const origin = saved[0].entryOrigin as Record<string, unknown>;
    assert.deepEqual([origin.via, origin.through, origin.switchedOnBy], ['flo_draft', 'Flo', f.owner.uid]);
    assert.equal(JSON.stringify(origin).toLowerCase().includes('approved'), false, 'never marked as a person’s approval');
    const workspace = await f.data(`workspaces/${f.workspaceId}`);
    assert.deepEqual((workspace?.floRecording as { daily?: unknown }).daily, { day: '2026-03-20', acceptedCents: 2500 });

    // The same revision call again changes nothing: the command is recorded once, as the app path's replay.
    const replay = await recordFloPreparedSteps(db, asPerson(f.owner), scope,
      { revision: first.revision }, { stepIds: [firstStep.id], now });
    assert.equal(replay.recorded, false);
    assert.equal(replay.reason, 'already recorded');
    assert.equal((await transactionsNamed(f.workspaceId, 'Flo alone once')).length, 1);

    // A second allowed step is above the remaining day total, so it waits as a pending draft.
    const second = await f.add('journal.create', journalInput(f, 100, 'Flo day total waits'));
    const secondStep = second.steps.at(-1)!;
    const stale = await refusal(() => recordFloPreparedSteps(db, asPerson(f.owner), scope,
      { revision: first.revision }, { stepIds: [secondStep.id], now }));
    assert.equal(stale.code, 'DRAFT_CHANGED');
    assert.equal((stale.details as { revision?: string })?.revision, second.revision);
    assert.equal((await transactionsNamed(f.workspaceId, 'Flo day total waits')).length, 0);
    const capped = await recordFloPreparedSteps(db, asPerson(f.owner), scope,
      { revision: second.revision }, { stepIds: [secondStep.id], now });
    assert.equal(capped.recorded, false);
    assert.match(capped.reason ?? '', /outside the owner/);
    assert.equal((await transactionsNamed(f.workspaceId, 'Flo day total waits')).length, 0);
    const steps = await db.pool.query<{ state: string }>('select state from sandbox."sandboxSteps" where sandbox_id = $1 order by position', [f.sandboxId]);
    assert.deepEqual(steps.rows.map(row => row.state), ['accepted', 'pending']);
  });

  test('Flo’s own assistant turn records allowed prepared work through the shared switch', async t => {
    const f = await sandboxFixture(db, t, { prefix: 'flo18turn', workspace: { bypassBilling: true }, tables: ['billingLedgerTraces'] });
    await enableFlo(f);
    let calls = 0;
    const app = express();
    app.use(express.json());
    app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
      Object.assign(req, { user: { ...f.owner, aal: 'aal2' } });
      next();
    }, createSandboxPersonRouter(db, {
      turnRateLimit: (_req, _res, next) => next(),
      modelClient: () => ({ models: { generateContent: async () => {
        calls += 1;
        if (calls === 1) return { functionCalls: [{ name: 'propose_journal_create', args: journalInput(f, 2500, 'Flo turn alone') }] };
        return { text: 'The entry was recorded.' };
      } } }),
    }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${f.workspaceId}/sandboxes`;
    const turnId = randomUUID();
    const turn = () => fetch(`${base}/${f.sandboxId}/assistant/turn`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Please draft a journal entry for 25 dollars from bank to rent.', turnId }),
    }).then(async res => ({ status: res.status, text: await res.text() }));

    const first = await turn();
    assert.equal(first.status, 200, first.text);
    const saved = await transactionsNamed(f.workspaceId, 'Flo turn alone');
    assert.equal(saved.length, 1);
    const origin = saved[0].entryOrigin as Record<string, unknown>;
    assert.deepEqual([origin.via, origin.through, origin.switchedOnBy], ['flo_draft', 'Flo', f.owner.uid]);
    const steps = await db.pool.query<{ state: string }>('select state from sandbox."sandboxSteps" where sandbox_id = $1', [f.sandboxId]);
    assert.deepEqual(steps.rows.map(row => row.state), ['accepted']);

    // Replaying the same turn does not run Flo again or record a second entry.
    const replay = await turn();
    assert.equal(replay.status, 200, replay.text);
    assert.deepEqual(JSON.parse(replay.text), JSON.parse(first.text));
    assert.equal(calls, 2);
    assert.equal((await transactionsNamed(f.workspaceId, 'Flo turn alone')).length, 1);
  });
});
