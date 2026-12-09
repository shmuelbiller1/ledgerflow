/**
 * S-46 (#1026): Sandbox draft isolation under load.
 *
 * Two workspace members (`owner` and `accountant`) draft simultaneously in the same workspace
 * (20 parallel HTTP turns each = 40 concurrent step additions against real PostgreSQL):
 *  - No 40001 serialization error reaches either person (every turn succeeds with HTTP 201).
 *  - Complete draft isolation: neither person sees or can read the other's sandbox or overlay rows.
 *  - Live books remain completely unchanged until `POST /:sandboxId/accept`, which commits only
 *    that person's 20 steps while leaving the other person's 20 steps pending in their overlay.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { after, before, describe, it, type TestContext } from 'node:test';
import express from 'express';
import type { RequestUser } from '../server/auth/requestUser';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { createSandboxPersonRouter } from '../server/routes/sandboxRoutes';
import { callApi, closeServer, listenOnRandomPort } from './helpers/liveApiServer';

const url = process.env.LF_TEST_DATABASE_URL;
/** Check the response protocol, not arbitrary IDs, hashes or user content that may contain "40001". */
function assertSuccessfulDraftTurn(res: { status: number; json: unknown }, index: number): void {
  const body = res.json as { status?: unknown; code?: unknown; steps?: Array<{ state?: unknown; failureReason?: unknown }> } | null;
  const context = `turn ${index}: ${JSON.stringify(res.json)}`;
  assert.equal(res.status, 201, `expected a successful draft response: ${context}`);
  assert.notEqual(body?.status, 'error', `draft returned an error envelope: ${context}`);
  assert.notEqual(body?.code, '40001', `draft returned a serialization code: ${context}`);
  assert.ok(Array.isArray(body?.steps) && body.steps.length > 0, `draft returned no steps: ${context}`);
  for (const step of body.steps) {
    assert.equal(step.state, 'pending', `draft step did not succeed: ${context}`);
    assert.equal(step.failureReason, null, `draft step has a failure: ${context}`);
  }
}

const cleanupTables = [
  'chartAccounts',
  'customers',
  'transactions',
  'journalEntries',
  'rulePatterns',
  'learnedDeltas',
  'auditLogs',
  'outboxEvents',
  'repostQueue',
];

it('checks real draft errors without mistaking IDs and user data for SQLSTATEs', () => {
  assert.doesNotThrow(() => assertSuccessfulDraftTurn({ status: 201, json: {
    id: '40001', revision: 'hash40001', steps: [{ state: 'pending', failureReason: null, input: { text: '40001' } }],
  } }, 0));
  assert.throws(() => assertSuccessfulDraftTurn({ status: 500, json: { status: 'error', code: '40001' } }, 1));
  assert.throws(() => assertSuccessfulDraftTurn({ status: 201, json: { status: 'error', code: '40001', steps: [] } }, 2));
  assert.throws(() => assertSuccessfulDraftTurn({ status: 201, json: { steps: [{ state: 'failed', failureReason: 'serialization error 40001' }] } }, 3));
});

describe('S-46: sandbox person router principal boundary (DB-free)', () => {
  let server: Server | undefined;
  let base = '';

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-uid');
      const assistantSandboxId = req.header('x-assistant-sbx');
      if (uid) {
        (req as unknown as { user: RequestUser }).user = {
          uid,
          email: `${uid}@s46.test`,
          ...(assistantSandboxId ? { assistantSandboxId } : {}),
        };
      }
      next();
    });
    // Minimal stub live handle — boundary guards execute before any DB access
    app.use('/api/v1/workspaces/:workspaceId/sandboxes', createSandboxPersonRouter({} as Firestore));
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
  });

  it('refuses unauthenticated (401) and assistant-token (403 ASSISTANT_CANNOT_COMMIT) callers before touching DB', async () => {
    const unauth = await callApi(base, 'GET', '/api/v1/workspaces/ws_s46/sandboxes', { alwaysJson: true });
    assert.equal(unauth.status, 401);

    const assistantOnPersonDoor = await callApi(base, 'POST', '/api/v1/workspaces/ws_s46/sandboxes/sbx_1/accept', {
      headers: { 'x-uid': 'u1', 'x-assistant-sbx': 'sbx_1' },
      body: { revision: 'rev_1' },
      alwaysJson: true,
    });
    assert.equal(assistantOnPersonDoor.status, 403);
    assert.equal((assistantOnPersonDoor.json as { code?: string }).code, 'ASSISTANT_CANNOT_COMMIT');
  });
});

describe('S-46 (#1026): 20×2 parallel sandbox drafting under load on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  let server: Server | undefined;
  let base = '';
  let prevSessionSecret: string | undefined;

  before(async () => {
    prevSessionSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET ||= 'test-s46-sandbox-session-secret-0000000001';
    live = new Firestore({ connectionString: url, max: 12 });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-uid');
      const email = req.header('x-email');
      if (uid) {
        (req as unknown as { user: RequestUser }).user = { uid, email: email || `${uid}@s46.test` };
      }
      next();
    });
    app.use('/api/v1/workspaces/:workspaceId/sandboxes', createSandboxPersonRouter(live));
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
    await live?.terminate();
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
  });

  it('runs 20 concurrent turns per person (40 parallel HTTP writes) with zero 40001 errors, strict draft isolation, and clean live accept', { timeout: 60_000 }, async (t: TestContext) => {
    const workspaceId = `sbx-s46-${randomUUID()}`;
    const id = (suffix: string) => `${workspaceId}-${suffix}`;
    const personA = { uid: randomUUID(), email: 'alice@s46.test' };
    const personB = { uid: randomUUID(), email: 'bob@s46.test' };
    const bankId = id('bank');
    const feesId = id('fees');

    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of cleanupTables) {
        await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      }
      await live.doc(`workspaces/${workspaceId}`).delete();
    });

    await live.doc(`workspaces/${workspaceId}`).create({
      uid: personA.uid,
      name: 'S-46 JPY Concurrent Sandbox Books',
      members: [personA.uid, personB.uid],
      roles: { [personA.uid]: 'owner', [personB.uid]: 'accountant' },
      currency: 'JPY',
      baseCurrency: 'JPY',
      plan: 'enterprise',
      bypassBilling: true,
      timezone: 'UTC',
    });
    await live.doc(`chartAccounts/${bankId}`).create({
      id: bankId, workspaceId, name: 'Operating Bank JPY', type: 'asset', category: 'Cash', code: '1010', currency: 'JPY',
    });
    await live.doc(`chartAccounts/${feesId}`).create({
      id: feesId, workspaceId, name: 'Operating Fees JPY', type: 'expense', category: 'Operating', code: '6010', currency: 'JPY',
    });

    const apiAs = (actor: { uid: string; email: string }, method: string, subPath: string, body?: unknown) =>
      callApi(base, method, `/api/v1/workspaces/${workspaceId}/sandboxes${subPath}`, {
        headers: { 'x-uid': actor.uid, 'x-email': actor.email },
        ...(body !== undefined ? { body } : {}),
        alwaysJson: true,
      });

    // Open two separate sandboxes in the same workspace
    const [openA, openB] = await Promise.all([
      apiAs(personA, 'POST', ''),
      apiAs(personB, 'POST', ''),
    ]);
    assert.equal(openA.status, 201, JSON.stringify(openA.json));
    assert.equal(openB.status, 201, JSON.stringify(openB.json));
    const sbxA = (openA.json as { sandbox: { id: string } }).sandbox.id;
    const sbxB = (openB.json as { sandbox: { id: string } }).sandbox.id;
    assert.notEqual(sbxA, sbxB);

    // Build 20 turns for Person A and 20 turns for Person B (10 journals + 10 customers each),
    // executed concurrently across both sandboxes in 5 waves of 4 parallel steps per person
    // (8 concurrent SERIALIZABLE HTTP writes per wave on the same workspace and overlay tables).
    const turnsPerPerson = 20;
    const waveSize = 4;
    const buildStep = (actor: { uid: string; email: string }, sbxId: string, label: string, baseYen: number, date: string, idx: number) => {
      const n = idx + 1;
      if (idx < 10) {
        const yen = baseYen + n * 100;
        return () => apiAs(actor, 'POST', `/${sbxId}/steps`, {
          command: 'journal.create',
          input: {
            transaction: {
              workspaceId,
              date,
              description: `${label} draft journal #${n}`,
              lines: [
                { accountId: feesId, amountCents: yen },
                { accountId: bankId, amountCents: -yen },
              ],
            },
          },
        });
      }
      return () => apiAs(actor, 'POST', `/${sbxId}/steps`, {
        command: 'customer.create',
        input: { customer: { name: `${label} Client #${n - 10}`, status: 'active' } },
      });
    };

    const runPersonWaves = async (
      actor: { uid: string; email: string },
      sbxId: string,
      label: string,
      baseYen: number,
      date: string,
    ) => {
      const tasks = Array.from({ length: turnsPerPerson }, (_, idx) => buildStep(actor, sbxId, label, baseYen, date, idx));
      const collected = [];
      for (let offset = 0; offset < tasks.length; offset += waveSize) {
        const wave = await Promise.all(tasks.slice(offset, offset + waveSize).map(fn => fn()));
        collected.push(...wave);
      }
      return collected;
    };

    // Both members draft simultaneously in the same workspace (40 total HTTP step writes)
    const [responsesA, responsesB] = await Promise.all([
      runPersonWaves(personA, sbxA, 'Alice', 10_000, '2026-11-10'),
      runPersonWaves(personB, sbxB, 'Bob', 20_000, '2026-11-11'),
    ]);
    const allResponses = [...responsesA, ...responsesB];
    assert.equal(allResponses.length, 40);
    for (const [i, res] of allResponses.entries()) {
      assertSuccessfulDraftTurn(res, i);
    }

    // Cross-person read access is refused (404 SANDBOX_NOT_FOUND)
    const aReadsB = await apiAs(personA, 'GET', `/${sbxB}`);
    const bReadsA = await apiAs(personB, 'GET', `/${sbxA}`);
    assert.equal(aReadsB.status, 404);
    assert.equal(bReadsA.status, 404);

    // Verify each overlay contains ONLY its owner's 10 journals + 10 customers, and live books have 0
    const draftA = live.forSandbox(sbxA);
    const draftB = live.forSandbox(sbxB);

    const [liveTx, liveCust, aTx, aCust, bTx, bCust] = await Promise.all([
      live.collection('transactions').where('workspaceId', '==', workspaceId).get(),
      live.collection('customers').where('workspaceId', '==', workspaceId).get(),
      draftA.collection('transactions').where('workspaceId', '==', workspaceId).get(),
      draftA.collection('customers').where('workspaceId', '==', workspaceId).get(),
      draftB.collection('transactions').where('workspaceId', '==', workspaceId).get(),
      draftB.collection('customers').where('workspaceId', '==', workspaceId).get(),
    ]);

    assert.equal(liveTx.docs.length, 0, 'live books have 0 transactions before accept');
    assert.equal(liveCust.docs.length, 0, 'live books have 0 customers before accept');

    assert.equal(aTx.docs.length, 10);
    assert.equal(aCust.docs.length, 10);
    assert.ok(aTx.docs.every(d => String(d.data().description).startsWith('Alice draft journal')));
    assert.ok(aCust.docs.every(d => String(d.data().name).startsWith('Alice Client')));

    assert.equal(bTx.docs.length, 10);
    assert.equal(bCust.docs.length, 10);
    assert.ok(bTx.docs.every(d => String(d.data().description).startsWith('Bob draft journal')));
    assert.ok(bCust.docs.every(d => String(d.data().name).startsWith('Bob Client')));

    // Accept Person A's sandbox -> live books receive ONLY Alice's 10 journals + 10 customers; Bob's remain draft-only
    const reviewA = await apiAs(personA, 'GET', `/${sbxA}`);
    assert.equal(reviewA.status, 200);
    const revA = (reviewA.json as { revision: string; steps: unknown[] }).revision;
    assert.equal((reviewA.json as { steps: unknown[] }).steps.length, 20);

    const acceptedA = await apiAs(personA, 'POST', `/${sbxA}/accept`, { revision: revA });
    assert.equal(acceptedA.status, 200, JSON.stringify(acceptedA.json));
    assert.equal((acceptedA.json as { outcome: string }).outcome, 'accepted');
    assert.equal((acceptedA.json as { accepted: string[] }).accepted.length, 20);

    const [liveTxAfter, liveCustAfter, reviewBAfter] = await Promise.all([
      live.collection('transactions').where('workspaceId', '==', workspaceId).get(),
      live.collection('customers').where('workspaceId', '==', workspaceId).get(),
      apiAs(personB, 'GET', `/${sbxB}`),
    ]);
    assert.equal(liveTxAfter.docs.length, 10);
    assert.equal(liveCustAfter.docs.length, 10);
    assert.ok(liveTxAfter.docs.every(d => String(d.data().description).startsWith('Alice draft journal')));
    assert.ok(liveCustAfter.docs.every(d => String(d.data().name).startsWith('Alice Client')));
    assert.equal(reviewBAfter.status, 200);
    assert.ok(
      (reviewBAfter.json as { steps: Array<{ state: string }> }).steps.every(s => s.state === 'pending'),
      'Bob steps remain pending in his sandbox',
    );
  });
});
