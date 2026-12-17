import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileProviderInvoice, summarizeProviderCosts } from './cr7-provider-cost-report.mjs';

const row = (turn, extra = {}) => ({ algorithmName: 'ASSISTANT_TURN', assistantTurn: turn, workspaceId: 'PRIVATE WORKSPACE', ...extra });

test('model and route aggregation preserves unknown, partial, zero, fallback and reservation coverage', () => {
  const report = summarizeProviderCosts([
    row({ modelCalls: 3, costRoute: 'sandbox', ok: true, providerCostByModel: [
      { model: 'luna', calls: 2, reportedCalls: 1, reportedCostCents: 0.25 },
      { model: 'strong', calls: 1, reportedCalls: 1, reportedCostCents: 0 },
    ] }),
    row({ modelCalls: 1, costRoute: 'sandbox', ok: false, providerCostByModel: [{ model: 'luna', calls: 1, reportedCalls: 1, reportedCostCents: 0.1 }] }),
    row({ modelCalls: 1, costRoute: 'live-read', providerCostByModel: [{ model: 'luna', calls: 1, reportedCalls: 0 }] }),
    row({ modelCalls: 2 }), row({ modelCalls: 0, reserved: true }),
    row({ modelCalls: 1, providerCostByModel: [{ model: 'bad', calls: 2, reportedCalls: 1, reportedCostCents: 5 }] }),
  ]);
  assert.equal(report.settledTurns, 5);
  assert.equal(report.unsettledReservations, 1);
  assert.equal(report.legacyUnattributedCalls, 2);
  assert.equal(report.malformedTurns, 1);
  assert.deepEqual(report.groups, [
    { route: 'live-read', model: 'luna', calls: 1, reportedCalls: 0, reportedCostCents: null, unreportedCalls: 1, complete: false },
    { route: 'sandbox', model: 'luna', calls: 3, reportedCalls: 2, reportedCostCents: 0.35, unreportedCalls: 1, complete: false },
    { route: 'sandbox', model: 'strong', calls: 1, reportedCalls: 1, reportedCostCents: 0, unreportedCalls: 0, complete: true },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test('rejects malformed reports, invalid costs and unsafe model names without guessing', () => {
  assert.throws(() => summarizeProviderCosts({}));
  for (const entry of [
    { model: 'x', calls: 1, reportedCalls: 1, reportedCostCents: -1 },
    { model: 'x', calls: 1, reportedCalls: 0, reportedCostCents: 0 },
    { model: 'private customer name', calls: 1, reportedCalls: 1, reportedCostCents: 1 },
  ]) {
    const report = summarizeProviderCosts([row({ modelCalls: 1, providerCostByModel: [entry] })]);
    assert.equal(report.malformedTurns, 1);
    assert.deepEqual(report.groups, []);
  }
});

test('PostgreSQL stored metrics can be summarized for one selected workspace without including another', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, async t => {
  const dbUrl = new URL(process.env.LF_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(dbUrl.hostname)) throw new Error('This test requires a disposable local database');
  const { randomUUID } = await import('node:crypto');
  const { Firestore } = await import('../src/server/db/firestore.ts');
  const { recordAssistantTurn } = await import('../src/server/services/assistantTurn.ts');
  const db = new Firestore({ connectionString: dbUrl.toString(), max: 2 });
  const workspace = `cr7-report-${randomUUID()}`;
  const other = `cr7-other-${randomUUID()}`;
  t.after(async () => {
    await db.pool.query('delete from public."billingLedgerTraces" where workspace_id = any($1)', [[workspace, other]]);
    await db.terminate();
  });
  const metric = { path: 'model', modelCalls: 2, model: 'luna', inputTokens: 0, outputTokens: 0, cachedInputTokens: 0,
    toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 1, totalMs: 1, costCents: 0.5, ok: true,
    providerCostCalls: 1, providerCostCents: 0.3, providerCostByModel: [{ model: 'luna', calls: 2, reportedCalls: 1, reportedCostCents: 0.3 }] };
  await recordAssistantTurn(db, workspace, 'owner', metric, undefined, 0.2, 'live-read');
  await recordAssistantTurn(db, other, 'owner', { ...metric, providerCostByModel: [{ model: 'other', calls: 2, reportedCalls: 2, reportedCostCents: 99 }] }, undefined, 0.2, 'sandbox');
  const result = await db.pool.query('select data from public."billingLedgerTraces" where workspace_id = $1', [workspace]);
  const report = summarizeProviderCosts(result.rows.map(row => row.data));
  assert.equal(report.settledTurns, 1);
  assert.deepEqual(report.groups, [{ route: 'live-read', model: 'luna', calls: 2, reportedCalls: 1, reportedCostCents: 0.3, unreportedCalls: 1, complete: false }]);
  assert.doesNotMatch(JSON.stringify(report), /other|owner|cr7-report/);
});


test('invoice reconciliation refuses false variance on unmatched, partial, unaligned or unsettled data', () => {
  const rowFor = (route, model, calls, reportedCalls, reportedCostCents) => row({ modelCalls: calls, costRoute: route,
    providerCostByModel: [{ model, calls, reportedCalls, ...(reportedCalls ? { reportedCostCents } : {}) }] });
  const report = summarizeProviderCosts([
    rowFor('sandbox', 'luna', 2, 2, 20), rowFor('live-read', 'luna', 1, 1, 5),
    rowFor('sandbox', 'strong', 2, 1, 4), rowFor('sandbox', 'no-invoice', 1, 1, 1),
  ]);
  const invoices = [{ model: 'luna', costCents: 30 }, { model: 'strong', costCents: 10 }, { model: 'invoice-only', costCents: 1 }];
  const result = reconcileProviderInvoice(report, invoices, true);
  assert.deepEqual(result.find(x => x.model === 'luna'), { model: 'luna', calls: 3, reportedCalls: 3, reportedCostCents: 25, invoiceCostCents: 30, comparable: true, varianceCents: -5 });
  for (const name of ['strong', 'no-invoice', 'invoice-only']) assert.equal(result.find(x => x.model === name)?.varianceCents, null);
  assert.ok(reconcileProviderInvoice(report, invoices, false).every(x => x.varianceCents === null));
  for (const field of ['legacyUnattributedCalls', 'malformedTurns', 'unsettledReservations']) {
    assert.ok(reconcileProviderInvoice({ ...report, [field]: 1 }, invoices, true).every(x => x.varianceCents === null));
  }
  assert.throws(() => reconcileProviderInvoice(report, [...invoices, invoices[0]], true));
  assert.throws(() => reconcileProviderInvoice(report, [{ model: 'luna', costCents: -1 }], true));
});


test('CLI requires explicit scope confirmation before comparing supplied invoice totals', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'cr7-invoice-'));
  try {
    const metrics = join(dir, 'metrics.json'), invoice = join(dir, 'invoice.json');
    writeFileSync(metrics, JSON.stringify([row({ modelCalls: 1, costRoute: 'sandbox', providerCostByModel: [{ model: 'luna', calls: 1, reportedCalls: 1, reportedCostCents: 25 }] })]));
    writeFileSync(invoice, JSON.stringify([{ model: 'luna', costCents: 30 }]));
    const run = (...args) => spawnSync(process.execPath, ['scripts/cr7-provider-cost-report.mjs', ...args], { encoding: 'utf8' });
    assert.notEqual(run(metrics, invoice).status, 0);
    const ok = run(metrics, invoice, '--confirm-aligned');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).reconciliation[0].varianceCents, -5);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('malformed assistant rows cannot disappear and make invoice coverage appear complete', () => {
  const good = row({ modelCalls: 1, providerCostByModel: [{ model: 'luna', calls: 1, reportedCalls: 1, reportedCostCents: 1 }] });
  for (const broken of [{ algorithmName: 'ASSISTANT_TURN' }, { algorithmName: 'ASSISTANT_TURN', assistantTurn: null }, { algorithmName: 'ASSISTANT_TURN', assistantTurn: [] }]) {
    const report = summarizeProviderCosts([good, broken]);
    assert.equal(report.malformedTurns, 1);
    assert.equal(reconcileProviderInvoice(report, [{ model: 'luna', costCents: 1 }], true)[0].varianceCents, null);
  }
  assert.throws(() => summarizeProviderCosts([row({ modelCalls: Number.MAX_SAFE_INTEGER }), row({ modelCalls: 1 })]), /overflow/);
});
