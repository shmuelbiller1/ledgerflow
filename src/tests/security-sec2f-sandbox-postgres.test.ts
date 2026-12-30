/** SEC-2f: persisted HTTP acceptance authority, reviewed revisions and browser SQL boundary.
 * Uses real ES256 sign-in, the production routers and an independent PostgreSQL reader.
 * This is an additional matrix slice, not certification of SEC-1/SEC-2 as a whole.
 */
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import pg from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { formatMoney } from '../lib/moneyFormat';
import { describePostgresEs256, type Es256Actor } from './helpers/es256LiveHarness';
import type { SandboxReview } from '../server/commands/sandboxReview';
import { flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';
import { issueAssistantToken } from '../server/auth/assistantToken';
import { makeApiKey } from './helpers/secHarness';
import { API_KEY_SCOPE_IDS } from '../lib/apiScopes';
import { queuedSandboxCalls } from './helpers/sandboxLockBarrier';
import { TEST_CURRENCY } from './helpers/testCurrency';

const tables = ['customers', 'invoices', 'payments', 'transactions', 'documents', 'paymentAllocations', 'allocationOperations', 'bankLines', 'stockMoves', 'inventory', 'periodBalances', 'repostQueue'];

describePostgresEs256('SEC-2f: sandbox accept authority and replay (HTTP/PostgreSQL)', 'sec2fpg', [
  ['cash', '1000', 'Cash', 'Asset', 'Cash'],
  ['ar', '1100', 'Accounts Receivable', 'Asset', 'Receivables'],
  ['sales', '4000', 'Sales', 'Revenue', 'Revenue'],
], [...tables, 'apiKeys'], getCtx => {
  afterEach(flushScheduledOutboxDrains);
  const id = (key: string) => `${getCtx().wsA}_${key}`;

  async function setup(t: TestContext, actor: Es256Actor = 'ownerA') {
    const ctx = getCtx();
    const workspace = ctx.db.doc(`workspaces/${ctx.wsA}`);
    await workspace.update({ defaultAccountMappings: { ar: id('ar'), cash: id('cash'), revenue: id('sales') } });
    const original = (await workspace.get()).data()!;
    const reader = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await reader.connect();
    t.after(async () => { await reader.end(); });
    t.after(async () => { await workspace.set(original); });
    t.after(async () => { await ctx.db.pool.query('DELETE FROM assistant."rememberedDecisions" WHERE workspace_id = $1', [ctx.wsA]); });
    const root = `/api/v1/workspaces/${ctx.wsA}/sandboxes`;
    const opened = await ctx.call('POST', root, ctx.tokens[actor], {});
    assert.equal(opened.status, 201, opened.text);
    const { sandbox, assistant } = opened.json as { sandbox: SandboxReview; assistant: { token: string } };
    t.after(async () => { await ctx.db.pool.query('DELETE FROM sandbox.sandboxes WHERE id = $1', [sandbox.id]); });
    const path = `${root}/${sandbox.id}`;
    const call = (method: string, suffix: string, body?: unknown, token = ctx.tokens[actor]) => ctx.call(method, `${path}${suffix}`, token, body);
    const add = async (command: string, input: unknown) => {
      const result = await call('POST', '/steps', { command, input });
      assert.equal(result.status, 201, result.text);
      const review = result.json as SandboxReview;
      const observed = new Set([...tables, 'chartAccounts', 'numberingSeries', 'auditLogs', 'outboxEvents', 'notifications', 'idempotencyKeys']);
      for (const step of review.steps) for (const dep of step.dependencies.filter(dep => dep.written)) {
        assert.ok(observed.has(dep.collectionId), `Snapshot must include the drafted write to ${dep.collectionId}`);
      }
      return review;
    };
    // No HTTP/cache reads: compare raw persisted rows in BOTH books, including the
    // draft binding/steps and every overlay table touched by these commands.
    const snapshot = async (includeDraft = true) => {
      const state: Record<string, unknown> = {
        'public.workspaces': (await reader.query('SELECT * FROM public.workspaces WHERE id = ANY($1::text[]) ORDER BY id', [[ctx.wsA, ctx.wsB]])).rows,
        'assistant.rememberedDecisions': (await reader.query('SELECT * FROM assistant."rememberedDecisions" WHERE workspace_id = ANY($1::text[]) ORDER BY workspace_id, command_name, subject, field', [[ctx.wsA, ctx.wsB]])).rows,
      };
      for (const table of [...tables, 'chartAccounts', 'numberingSeries', 'auditLogs', 'outboxEvents', 'notifications', 'idempotencyKeys']) {
        state[`public.${table}`] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[ctx.wsA, ctx.wsB]])).rows;
      }
      if (includeDraft) {
        state.binding = (await reader.query('SELECT * FROM sandbox.sandboxes WHERE id = $1', [sandbox.id])).rows;
        for (const table of [...tables, 'chartAccounts', 'numberingSeries', 'auditLogs', 'outboxEvents', 'notifications', 'idempotencyKeys', 'sandboxSteps']) {
          state[`sandbox.${table}`] = (await reader.query(`SELECT * FROM sandbox."${table}" WHERE sandbox_id = $1 ORDER BY id`, [sandbox.id])).rows;
        }
      }
      return state;
    };
    return { ...ctx, callAbsolute: ctx.call, workspace, original, sandbox, assistant, root, path, call, add, snapshot, reader };
  }

  it('rechecks the live role at acceptance despite an unchanged signed-in JWT; restored bookkeeper can accept', async t => {
    const f = await setup(t, 'bookkeeperA');
    const pending = await f.add('customer.create', { customer: { name: 'Role rechecked' } });
    await f.workspace.update({ roles: { ...(f.original.roles as Record<string, string>), [f.uids.bookkeeperA]: 'viewer' } });
    const baseline = await f.snapshot();
    const denied = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(denied.status, 403, denied.text);
    assert.equal((denied.json as { code: string }).code, 'ROLE_REQUIRED');
    assert.deepEqual(await f.snapshot(), baseline);
    await f.workspace.set(f.original);
    const accepted = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [pending.steps[0].id]);
    assert.equal((await f.reader.query('SELECT data->>\'name\' AS name FROM public.customers WHERE id = $1', [pending.steps[0].preview.entityId])).rows[0].name, 'Role rechecked');
  });

  it('revoked membership blocks accept and an already-issued assistant credential without mutating either book or draft', async t => {
    const f = await setup(t, 'bookkeeperA');
    const pending = await f.add('customer.create', { customer: { name: 'Membership revoked' } });
    const roles = { ...(f.original.roles as Record<string, string>) };
    delete roles[f.uids.bookkeeperA];
    await f.workspace.update({ members: (f.original.members as string[]).filter(uid => uid !== f.uids.bookkeeperA), roles });
    const baseline = await f.snapshot();
    for (const [method, path, token, body] of [
      ['POST', `${f.path}/accept`, f.tokens.bookkeeperA, { revision: pending.revision }],
      ['GET', `/api/v1/sandboxes/${f.sandbox.id}`, f.assistant.token, undefined],
      ['POST', `/api/v1/sandboxes/${f.sandbox.id}/steps`, f.assistant.token, { command: 'customer.create', input: { customer: { name: 'Stale credential' } } }],
    ] as const) {
      const result = await f.callAbsolute(method, path, token, body);
      assert.equal(result.status, 403, result.text);
      assert.equal((result.json as { code: string }).code, 'ROLE_REQUIRED');
      assert.deepEqual(await f.snapshot(), baseline);
    }
  });

  it('refuses frozen, pending-deletion, expired and closed drafts after a valid review', async t => {
    const f = await setup(t);
    const pending = await f.add('customer.create', { customer: { name: 'Must stay draft' } });
    for (const [patch, status, code] of [
      [{ concurrentUserLimit: 0 }, 403, 'WORKSPACE_FROZEN'],
      [{ status: 'pending_deletion' }, 409, 'WORKSPACE_PENDING_DELETION'],
    ] as const) {
      await f.workspace.update(patch);
      const baseline = await f.snapshot();
      const result = await f.call('POST', '/accept', { revision: pending.revision });
      assert.equal(result.status, status, result.text);
      assert.equal((result.json as { code: string }).code, code);
      assert.deepEqual(await f.snapshot(), baseline);
      await f.workspace.set(f.original);
    }
    for (const sql of [
      "UPDATE sandbox.sandboxes SET expires_at = statement_timestamp() WHERE id = $1",
      "UPDATE sandbox.sandboxes SET expires_at = statement_timestamp() + interval '1 hour', status = 'closed' WHERE id = $1",
    ]) {
      await f.db.pool.query(sql, [f.sandbox.id]);
      const baseline = await f.snapshot();
      const result = await f.call('POST', '/accept', { revision: pending.revision });
      assert.equal(result.status, 404, result.text);
      assert.equal((result.json as { code: string }).code, 'SANDBOX_NOT_FOUND');
      assert.deepEqual(await f.snapshot(), baseline);
    }
  });

  it('binds person acceptance to its owner and workspace and rejects anonymous and assistant callers', async t => {
    const f = await setup(t);
    const pending = await f.add('customer.create', { customer: { name: 'Bound to owner' } });
    const baseline = await f.snapshot();
    for (const [path, token, status, code] of [
      [`${f.path}/accept`, undefined, 401, undefined],
      [`${f.path}/accept`, f.tokens.accountantA, 404, 'SANDBOX_NOT_FOUND'],
      [`${f.path}/accept`, f.tokens.ownerB, 403, 'ROLE_REQUIRED'],
      [`/api/v1/workspaces/${f.wsB}/sandboxes/${f.sandbox.id}/accept`, f.tokens.ownerB, 404, 'SANDBOX_NOT_FOUND'],
      [`${f.path}/accept`, f.assistant.token, 401, undefined],
      [`/api/v1/sandboxes/${f.sandbox.id}/accept`, f.assistant.token, 404, undefined],
    ] as const) {
      const result = await f.callAbsolute('POST', path, token, { revision: pending.revision });
      assert.equal(result.status, status, result.text);
      if (code) assert.equal((result.json as { code: string }).code, code);
      assert.deepEqual(await f.snapshot(), baseline);
    }
    // A valid assistant can still draft, but its credential is not a person sign-in.
    const draft = await f.callAbsolute('POST', `/api/v1/sandboxes/${f.sandbox.id}/steps`, f.assistant.token,
      { command: 'customer.create', input: { customer: { name: 'Assistant draft only' } } });
    assert.equal(draft.status, 201, draft.text);
    assert.deepEqual(await f.snapshot(false), livePart(baseline));
  });

  it('requires the edited revision, then applies once even when the accepted request is replayed', async t => {
    const f = await setup(t);
    const pending = await f.add('customer.create', { customer: { name: 'Before edit' } });
    const edited = await f.call('PUT', `/steps/${pending.steps[0].id}`, { revision: pending.revision, input: { customer: { name: 'Person approved edit' } } });
    assert.equal(edited.status, 200, edited.text);
    const changed = edited.json as SandboxReview;
    assert.notEqual(changed.revision, pending.revision);
    const baseline = await f.snapshot(false);
    const stale = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(stale.status, 200, stale.text);
    assert.equal((stale.json as SandboxReview).outcome, 'review-changed');
    assert.deepEqual(await f.snapshot(false), baseline);
    const unconfirmed = await f.call('POST', '/accept', { revision: changed.revision });
    assert.equal(unconfirmed.status, 200, unconfirmed.text);
    assert.deepEqual((unconfirmed.json as SandboxReview).accepted, []);
    assert.deepEqual(await f.snapshot(false), baseline);
    const accepted = await f.call('POST', '/accept', { revision: changed.revision, stepIds: [pending.steps[0].id], confirmRechecked: [pending.steps[0].id] });
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [pending.steps[0].id]);
    await flushScheduledOutboxDrains();
    const once = await f.snapshot(false);
    const replayed = await f.call('POST', '/accept', { revision: changed.revision });
    assert.equal(replayed.status, 200, replayed.text);
    assert.equal((replayed.json as SandboxReview).outcome, 'review-changed');
    assert.deepEqual((replayed.json as SandboxReview).accepted, []);
    assert.deepEqual(await f.snapshot(false), once);
    assert.equal((await f.reader.query('SELECT data->>\'name\' AS name FROM public.customers WHERE id = $1', [pending.steps[0].preview.entityId])).rows[0].name, 'Person approved edit');
  });

  it('explains a draft price difference and refuses a total inconsistent with its lines', async t => {
    const f = await setup(t);
    const customer = id('price-customer'), lamp = id('price-lamp');
    await f.db.doc(`customers/${customer}`).create({ workspaceId: f.wsA, name: 'Price customer' });
    await f.db.doc(`inventory/${lamp}`).create({ workspaceId: f.wsA, name: 'Desk lamp', type: 'service', unitPriceCents: 9000 });
    const invoice = (rateCents: number, amountCents: number) => ({ invoice: { customerId: customer, date: '2026-10-01', status: 'sent', currency: TEST_CURRENCY, amountCents,
      items: [{ itemId: lamp, description: 'Desk lamp', quantity: 1, rateCents, amountCents: rateCents }] } });
    const pending = await f.add('invoice.create', invoice(8000, 8000));
    const lines = pending.steps[0].preview.lines.join('\n');
    assert.ok(lines.includes(`Desk lamp is ${formatMoney(8000, TEST_CURRENCY)} here; its own price is ${formatMoney(9000, TEST_CURRENCY)}.`), lines);
    const invalid = await f.call('POST', '/steps', { command: 'invoice.create', input: invoice(8000, 12500) });
    assert.equal(invalid.status, 400, invalid.text);
    assert.ok(invalid.text.includes(formatMoney(4500, TEST_CURRENCY)), invalid.text);
    assert.ok(invalid.text.includes('does not equal its lines plus tax'), invalid.text);
    assert.deepEqual((await f.add('invoice.create', invoice(9000, 9000))).steps[1].preview.lines, []);
  });

  it('rejects a foreign customer substituted into a reviewed invoice and preserves the local draft', async t => {
    const f = await setup(t);
    const own = id('edit-own-customer');
    const foreign = id('edit-foreign-customer');
    await f.db.doc(`customers/${own}`).create({ workspaceId: f.wsA, name: 'Local customer' });
    await f.db.doc(`customers/${foreign}`).create({ workspaceId: f.wsB, name: 'Foreign secret customer' });
    const invoice = { customerId: own, date: '2026-10-01', status: 'sent', currency: TEST_CURRENCY, amountCents: 12500 };
    const pending = await f.add('invoice.create', { invoice });
    const baseline = await f.snapshot();
    const result = await f.call('PUT', `/steps/${pending.steps[0].id}`, {
      revision: pending.revision, input: { invoice: { ...invoice, customerId: foreign } },
    });
    assert.equal(result.status, 409, result.text);
    assert.equal((result.json as { code: string }).code, 'SANDBOX_LINK_NOT_FOUND');
    assert.doesNotMatch(result.text, /Foreign secret customer/);
    assert.deepEqual(await f.snapshot(), baseline);
    const accepted = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [pending.steps[0].id]);
    const saved = await f.reader.query('SELECT data->>\'customerId\' AS customer FROM public.invoices WHERE id = $1', [pending.steps[0].preview.entityId]);
    assert.equal(saved.rows[0].customer, own);
  });

  it('serializes simultaneous acceptance of one receipt: one payment and one balanced journal', async t => {
    const f = await setup(t);
    const customer = await f.add('customer.create', { customer: { name: 'Concurrent receipt' } });
    const invoice = await f.add('invoice.create', { invoice: {
      customerId: customer.steps[0].preview.entityId, date: '2026-10-01', status: 'sent', currency: TEST_CURRENCY, amountCents: 12500,
    } });
    const invoiceId = invoice.steps[1].preview.entityId!;
    const pending = await f.add('payment.receive', {
      customerId: customer.steps[0].preview.entityId, amountCents: 3000, paymentDate: '2026-10-01', cashAccountId: id('cash'),
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 3000 }],
    });
    const receipt = pending.steps[2];
    const results = await Promise.all([1, 2].map(() => f.call('POST', '/accept', { revision: pending.revision, stepIds: [receipt.id] })));
    for (const result of results) assert.equal(result.status, 200, result.text);
    assert.deepEqual(results.map(r => (r.json as SandboxReview).outcome).sort(), ['accepted', 'review-changed']);
    const paymentId = receipt.preview.allocatedIds['payments:0'];
    assert.ok(paymentId);
    const payments = await f.reader.query('SELECT data FROM public.payments WHERE id = $1', [paymentId]);
    assert.equal(payments.rows.length, 1);
    assert.equal(payments.rows[0].data.amountCents, 3000);
    const savedInvoice = (await f.reader.query('SELECT data FROM public.invoices WHERE id = $1', [invoiceId])).rows[0].data;
    assert.equal(savedInvoice.amountPaidCents, 3000);
    assert.equal(savedInvoice.amountCents - savedInvoice.amountPaidCents, 9500);
    const remembered = await f.reader.query('SELECT cases, choices FROM assistant."rememberedDecisions" WHERE workspace_id = $1 AND command_name = $2 AND field = $3', [f.wsA, 'payment.receive', 'cashAccountId']);
    assert.deepEqual(remembered.rows, [{ cases: 1, choices: { [id('cash')]: 1 } }]);
    const journal = await f.reader.query('SELECT data FROM public.transactions WHERE workspace_id = $1 AND data->\'metadata\'->>\'paymentId\' = $2', [f.wsA, paymentId]);
    assert.equal(journal.rows.length, 1);
    assert.equal(journal.rows[0].data.currency, TEST_CURRENCY);
    // the entry says it came from an accepted draft, and which one (src/lib/entryOrigin.ts)
    assert.equal(journal.rows[0].data.entryOrigin?.via, 'flo_draft');
    assert.equal(journal.rows[0].data.entryOrigin?.from?.kind, 'draft');
    const lines = journal.rows[0].data.lines as Array<{ accountId: string; amountCents: number }>;
    // 3000 minor received: Dr Cash 3000 / Cr AR 3000; no duplicate posting.
    assert.deepEqual(lines.map(line => [line.accountId, line.amountCents]).sort(), [[id('ar'), -3000], [id('cash'), 3000]].sort());
    assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
    await flushScheduledOutboxDrains();
    const once = await f.snapshot(false);
    const retry = await f.call('POST', '/accept', { revision: pending.revision, stepIds: [receipt.id] });
    assert.equal((retry.json as SandboxReview).outcome, 'review-changed');
    assert.deepEqual(await f.snapshot(false), once);
  });

  it('rechecks a live parent moved to another workspace after review; does not post the stale invoice', async t => {
    const f = await setup(t);
    const customerId = id('moved-customer');
    const customerRef = f.db.doc(`customers/${customerId}`);
    const customer = { workspaceId: f.wsA, name: 'Parent at review' };
    await customerRef.create(customer);
    const pending = await f.add('invoice.create', { invoice: {
      customerId, date: '2026-10-01', status: 'sent', currency: TEST_CURRENCY, amountCents: 12500,
    } });
    await customerRef.update({ workspaceId: f.wsB, name: 'Now foreign secret' });
    const baseline = await f.snapshot(false);
    const stale = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(stale.status, 200, stale.text);
    assert.equal((stale.json as SandboxReview).outcome, 'review-changed');
    assert.equal((stale.json as SandboxReview).steps[0].state, 'failed');
    assert.deepEqual((stale.json as SandboxReview).accepted, []);
    assert.doesNotMatch(stale.text, /Now foreign secret/);
    assert.deepEqual(await f.snapshot(false), baseline);
    await customerRef.set(customer);
    const refreshed = await f.call('GET', '');
    assert.equal(refreshed.status, 200, refreshed.text);
    const review = refreshed.json as SandboxReview;
    assert.equal(review.steps[0].state, 'needs-recheck');
    const accepted = await f.call('POST', '/accept', {
      revision: review.revision, stepIds: [pending.steps[0].id], confirmRechecked: [pending.steps[0].id],
    });
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [pending.steps[0].id]);
  });

  it('API keys hit the workspace scope gate on acceptance/token minting and the person-only gate on read', async t => {
    const f = await setup(t);
    const pending = await f.add('customer.create', { customer: { name: 'Person only approval' } });
    const key = await makeApiKey(f.db, `lf_id_${f.wsA}_sandbox`, f.wsA, f.uids.ownerA, [...API_KEY_SCOPE_IDS]);
    const baseline = await f.snapshot();
    for (const [method, suffix, body] of [
      ['POST', '/accept', { revision: pending.revision }],
      ['GET', '', undefined],
      ['POST', '/token', {}],
    ] as const) {
      const result = await f.callAbsolute(method, `${f.path}${suffix}`, key, body);
      assert.equal(result.status, 403, result.text);
      if (method === 'GET') {
        assert.equal((result.json as { code: string }).code, 'PERSON_ONLY', result.text);
      } else {
        // No issued API key carries write:workspaces: these are SCOPE-only
        // refusals, not proof that the accept/token handler checked identity.
        assert.match((result.json as { message: string }).message, /requires 'write:workspaces' scope/);
      }
      assert.deepEqual(await f.snapshot(), baseline);
    }
  });

  it('assistant binding cannot be swapped by path or input and the original credential still drafts only its own sandbox', async t => {
    const f = await setup(t);
    const other = await f.callAbsolute('POST', f.root, f.tokens.ownerA, {});
    assert.equal(other.status, 201, other.text);
    const otherId = (other.json as { sandbox: SandboxReview }).sandbox.id;
    t.after(async () => { await f.db.pool.query('DELETE FROM sandbox.sandboxes WHERE id = $1', [otherId]); });
    const otherBaseline = (await f.reader.query('SELECT * FROM sandbox.sandboxes WHERE id = $1', [otherId])).rows;
    const baseline = await f.snapshot();
    const input = { command: 'customer.create', input: { customer: { name: 'Cross sandbox' } } };
    const wrongPath = await f.callAbsolute('POST', `/api/v1/sandboxes/${otherId}/steps`, f.assistant.token, input);
    assert.equal(wrongPath.status, 403, wrongPath.text);
    assert.equal((wrongPath.json as { code: string }).code, 'ASSISTANT_SANDBOX_MISMATCH');
    const wrongWorkspace = await f.callAbsolute('POST', `/api/v1/sandboxes/${f.sandbox.id}/steps`, f.assistant.token,
      { command: 'customer.create', input: { customer: { name: 'Cross workspace', workspaceId: f.wsB } } });
    assert.equal(wrongWorkspace.status, 400, wrongWorkspace.text);
    assert.equal((wrongWorkspace.json as { code: string }).code, 'WORKSPACE_MISMATCH');
    assert.deepEqual(await f.snapshot(), baseline);
    assert.deepEqual((await f.reader.query('SELECT * FROM sandbox.sandboxes WHERE id = $1', [otherId])).rows, otherBaseline);
    assert.equal((await f.reader.query('SELECT count(*)::int AS n FROM sandbox."sandboxSteps" WHERE sandbox_id = $1', [otherId])).rows[0].n, 0);
    const allowed = await f.callAbsolute('POST', `/api/v1/sandboxes/${f.sandbox.id}/steps`, f.assistant.token, input);
    assert.equal(allowed.status, 201, allowed.text);
    assert.deepEqual(await f.snapshot(false), livePart(baseline));
  });

  it('newly required two-step authentication invalidates a lower-assurance assistant but not an aal2 person', async t => {
    const f = await setup(t);
    // Real signed assistant credential, deliberately issued at the lower sign-in assurance.
    const { token } = issueAssistantToken({ sandboxId: f.sandbox.id, workspaceId: f.wsA, personId: f.uids.ownerA, role: 'owner', aal: 'aal1' });
    const path = `/api/v1/sandboxes/${f.sandbox.id}`;
    const input = { command: 'customer.create', input: { customer: { name: 'Assurance boundary' } } };
    const pending = await f.callAbsolute('POST', `${path}/steps`, token, input);
    assert.equal(pending.status, 201, pending.text);
    await f.workspace.update({ requireTwoStep: true });
    const baseline = await f.snapshot();
    for (const [method, suffix, body] of [
      ['POST', '/steps', input], ['GET', '/records/customers', undefined],
    ] as const) {
      const denied = await f.callAbsolute(method, `${path}${suffix}`, token, body);
      assert.equal(denied.status, 403, denied.text);
      assert.equal((denied.json as { code: string }).code, 'TWO_STEP_REQUIRED');
      assert.deepEqual(await f.snapshot(), baseline);
    }
    // The rule changed who may accept, not what is accepted: the person who signed in with two steps is not asked to look
    // again (docs/PLAN.md §22). The lower-assurance assistant above is refused either way.
    const accepted = await f.call('POST', '/accept', { revision: (pending.json as SandboxReview).revision });
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal((accepted.json as SandboxReview).outcome, 'accepted');
    assert.equal((accepted.json as SandboxReview).accepted.length, 1);
  });

  it('a revoked sign-in session cannot accept its reviewed draft; a different live session of the person can', async t => {
    const f = await setup(t);
    const sessionIds = [randomUUID(), randomUUID()];
    t.after(async () => { await f.db.pool.query('DELETE FROM auth.sessions WHERE id = ANY($1::uuid[])', [sessionIds]); });
    for (const sessionId of sessionIds) await f.db.pool.query('INSERT INTO auth.sessions (id, user_id) VALUES ($1::uuid, $2::uuid)', [sessionId, f.uids.ownerA]);
    const [device, otherDevice] = await Promise.all(sessionIds.map(sessionId => f.mintSessionToken('ownerA', sessionId)));
    const pending = await f.call('POST', '/steps', { command: 'customer.create', input: { customer: { name: 'Session bound approval' } } }, device);
    assert.equal(pending.status, 201, pending.text);
    // This is the real sign-out endpoint: it deletes auth.sessions and expires the
    // local live-session cache. It is not a direct call to the cache helper.
    // Bind a real isolated loopback source address: auth limits persist per IP
    // across suites/processes. Do not reset another test's bucket or bypass the limiter.
    const revoked = await revokeFromIsolatedDevice(f.base, otherDevice, sessionIds[0]);
    assert.equal(revoked.status, 200, revoked.text);
    assert.equal((await f.reader.query('SELECT count(*)::int AS n FROM auth.sessions WHERE id = $1', [sessionIds[0]])).rows[0].n, 0);
    assert.equal((await f.reader.query('SELECT count(*)::int AS n FROM auth.sessions WHERE id = $1', [sessionIds[1]])).rows[0].n, 1);
    const baseline = await f.snapshot();
    const revision = (pending.json as SandboxReview).revision;
    const denied = await f.call('POST', '/accept', { revision }, device);
    assert.equal(denied.status, 401, denied.text);
    assert.deepEqual(await f.snapshot(), baseline);
    const accepted = await f.call('POST', '/accept', { revision }, otherDevice);
    assert.equal(accepted.status, 200, accepted.text);
    assert.deepEqual((accepted.json as SandboxReview).accepted, [(pending.json as SandboxReview).steps[0].id]);
  });

  for (const first of ['accept', 'edit'] as const) {
    it(`forced overlap, ${first} launched first: a stale acceptance/edit never approves unreviewed input`, { timeout: 25_000 }, async t => {
      const f = await setup(t);
      const pending = await f.add('customer.create', { customer: { name: `Reviewed original ${first}` } });
      const step = pending.steps[0];
      const accept = () => f.call('POST', '/accept', { revision: pending.revision });
      const edit = () => f.call('PUT', `/steps/${step.id}`, { revision: pending.revision, input: { customer: { name: `Concurrent edit ${first}` } } });
      const baseline = await f.snapshot(false);
      const results = await queuedSandboxCalls(f.db.pool, f.sandbox.id, first === 'accept' ? [accept, edit] : [edit, accept]);
      for (const result of results) assert.equal(result.status, 200, result.text);
      const acceptance = results[first === 'accept' ? 0 : 1].json as SandboxReview;
      const editing = results[first === 'edit' ? 0 : 1].json as SandboxReview;
      // The barrier proves overlap, not commit order. A SERIALIZABLE attempt can
      // retry behind its peer even when it reached the binding lock first.
      // Assert the complete safe state of either serialization, never launch order.
      const acceptedOriginal = acceptance.outcome === 'accepted';
      if (acceptedOriginal) {
        assert.deepEqual(acceptance.accepted, [step.id]);
        assert.equal(editing.outcome, 'review-changed');
        assert.deepEqual(editing.accepted, []);
      } else {
        assert.equal(acceptance.outcome, 'review-changed');
        assert.deepEqual(acceptance.accepted, []);
        assert.equal(editing.outcome, 'review');
        assert.deepEqual(editing.accepted, []);
        assert.deepEqual(await f.snapshot(false), baseline, 'editing cannot commit a customer or its audit');
        const fresh = await f.call('POST', '/accept', { revision: editing.revision, stepIds: [step.id], confirmRechecked: [step.id] });
        assert.equal(fresh.status, 200, fresh.text);
        assert.equal((fresh.json as SandboxReview).outcome, 'accepted');
        assert.deepEqual((fresh.json as SandboxReview).accepted, [step.id]);
      }
      const saved = await f.reader.query('SELECT data FROM public.customers WHERE id = $1', [step.preview.entityId]);
      assert.equal(saved.rows.length, 1);
      assert.equal(saved.rows[0].data.name, acceptedOriginal ? `Reviewed original ${first}` : `Concurrent edit ${first}`);
      await flushScheduledOutboxDrains();
      const once = await f.snapshot(false);
      const replayed = await accept();
      assert.equal((replayed.json as SandboxReview).outcome, 'review-changed');
      assert.deepEqual(await f.snapshot(false), once);
    });
  }

  it('browser SQL cannot read, rewrite or call sandbox internals even with a known id and forged sandbox setting', async t => {
    const f = await setup(t);
    const pending = await f.add('customer.create', { customer: { name: 'Private draft' } });
    const baseline = await f.snapshot();
    // Effective grants are checked as well as runtime refusals: schema ACLs
    // must not accidentally hide a newly browser-executable internal function.
    const exposed = await f.reader.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'sandbox' AND has_function_privilege('authenticated', p.oid, 'EXECUTE')`);
    assert.deepEqual(exposed.rows, []);
    await f.reader.query('BEGIN');
    try {
      await f.reader.query('SET LOCAL ROLE authenticated');
      await f.reader.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
        [f.uids.ownerA, JSON.stringify({ sub: f.uids.ownerA, role: 'authenticated' })]);
      await f.reader.query("SELECT set_config('lf.sandbox_id', $1, true)", [f.sandbox.id]);
      assert.equal((await f.reader.query('SELECT current_user AS role')).rows[0].role, 'authenticated');
      const own = await f.reader.query('SELECT id FROM public."chartAccounts" WHERE id = $1', [id('cash')]);
      assert.deepEqual(own.rows, [{ id: id('cash') }], 'the same browser claims can read their own permitted account');
      for (const [sql, params] of [
        ['SELECT * FROM sandbox.sandboxes WHERE id = $1', [f.sandbox.id]],
        ['SELECT * FROM sandbox."sandboxSteps" WHERE sandbox_id = $1', [f.sandbox.id]],
        ["UPDATE sandbox.\"sandboxSteps\" SET state = 'accepted' WHERE sandbox_id = $1", [f.sandbox.id]],
        ["UPDATE sandbox.sandboxes SET person_id = $1 WHERE id = $2", [f.uids.ownerB, f.sandbox.id]],
        ['SELECT sandbox.active_id()', []],
        ['SELECT sandbox.active_workspace()', []],
        ["SELECT sandbox.content_version('{}'::jsonb)", []],
      ] as const) {
        await f.reader.query('SAVEPOINT sandbox_probe');
        await assert.rejects(f.reader.query(sql, [...params]), (err: { code?: string }) => err.code === '42501', sql);
        await f.reader.query('ROLLBACK TO SAVEPOINT sandbox_probe');
      }
    } finally { await f.reader.query('ROLLBACK'); }
    assert.deepEqual(await f.snapshot(), baseline);
    const allowed = await f.call('POST', '/accept', { revision: pending.revision });
    assert.equal(allowed.status, 200, allowed.text);
    assert.deepEqual((allowed.json as SandboxReview).accepted, [pending.steps[0].id]);
  });
});

function livePart(snapshot: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(snapshot).filter(([key]) => !key.startsWith('sandbox.') && key !== 'binding'));
}

/** Keep the production IP limiter enabled, with a distinct real socket per fixture. */
function revokeFromIsolatedDevice(base: string, token: string, sessionId: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}/api/v1/auth/revoke-sessions`, {
      method: 'POST', localAddress: `127.${[...randomBytes(3)].join('.')}`,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Session revoke fixture request timed out')));
    req.end(JSON.stringify({ sessionId }));
  });
}
