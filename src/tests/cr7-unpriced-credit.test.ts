import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Firestore } from '../server/db/firestore';
import { assistantUsage, reserveAssistantModelTurn } from '../server/middleware/planCapacity';
import { recordAssistantTurn, runAssistantTurn, turnMetric, type ModelClient } from '../server/services/assistantTurn';

const url = process.env.LF_TEST_DATABASE_URL;
test('unpriced successful turns preserve the known credit subtotal and the existing temporary hold', { skip: !url && 'LF_TEST_DATABASE_URL required' }, async t => {
  if (!['localhost', '127.0.0.1', '::1'].includes(new URL(url!).hostname)) throw new Error('Requires disposable loopback PostgreSQL');
  const db = new Firestore({ connectionString: url, max: 3 });
  const wsId = `cr7-partial-${randomUUID()}`, other = `cr7-other-${randomUUID()}`;
  const ws = { id: wsId, currency: 'USD', plan: 'free' };
  t.after(async () => {
    await db.pool.query('delete from public."billingLedgerTraces" where workspace_id = any($1)', [[wsId, other]]);
    await db.pool.query('delete from public.workspaces where id = any($1)', [[wsId, other]]);
    await db.terminate();
  });
  await db.collection('workspaces').doc(wsId).set(ws);
  await db.collection('workspaces').doc(other).set({ id: other, plan: 'free' });
  const held = await reserveAssistantModelTurn(db, wsId, 'owner', ws);
  assert.ok('id' in held);
  // The old P1 reproduction: a real gateway trace prices the first call at 5.5 cents, then
  // the answering call omits its output count. The successful turn must retain that known subtotal.
  let call = 0;
  const client: ModelClient = { models: { generateContent: async () => ++call === 1
    ? { functionCalls: [{ name: 'ask_books', args: {} }], usageMetadata: { promptTokenCount: 100_000, candidatesTokenCount: 10_000 } }
    : { text: 'done', usageMetadata: { promptTokenCount: 10 } } } };
  const { metric, traces } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q',
    tools: [{ name: 'ask_books' }], callTool: async () => ({}) });
  assert.equal(metric.ok, true);
  assert.equal(metric.modelCalls, 2);
  assert.equal(metric.costCents, null);
  assert.equal(metric.knownCostCents, 5.5, '100k input + 10k output = 5.5 cents; a later missing count cannot erase it');
  assert.equal(traces[1].tokenUsageIncomplete, true);
  await recordAssistantTurn(db, wsId, 'owner', metric, held.id, 0.2, 'sandbox', traces);
  const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
  assert.equal(row.settlementState, 'partial');
  assert.equal(row.assistantTurn.costCents, null);
  assert.equal(row.aiCredits, 66, '5.5 cents at 20% markup is 66 credits');
  assert.equal(row.creditHold, 0, 'known credits already exceed the initial 15-credit hold');
  assert.equal((await assistantUsage(db, wsId))!.credits!.used, 66);
  assert.equal((await assistantUsage(db, other))!.credits!.used, 0);
  await recordAssistantTurn(db, wsId, 'owner', metric, held.id, 0.2, 'sandbox');
  assert.equal((await assistantUsage(db, wsId))!.credits!.used, 66, 'replay cannot add or replace a partial settlement');
  const second = await reserveAssistantModelTurn(db, wsId, 'owner', ws);
  assert.ok('id' in second);
  const unknown = turnMetric({ path: 'model', traces: [{ model: 'missing', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, tokenUsageIncomplete: true }],
    toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: true });
  await recordAssistantTurn(db, other, 'owner', unknown, second.id, 0.2);
  assert.equal((await db.collection('billingLedgerTraces').doc(second.id).get()).data()!.assistantTurn.reserved, true, 'other workspace cannot settle the hold');
  await recordAssistantTurn(db, wsId, 'intruder', unknown, second.id, 0.2);
  assert.equal((await db.collection('billingLedgerTraces').doc(second.id).get()).data()!.assistantTurn.reserved, true, 'other user cannot settle the hold');
  await recordAssistantTurn(db, wsId, 'owner', unknown, second.id, 0.2);
  const secondRow = (await db.collection('billingLedgerTraces').doc(second.id).get()).data()!;
  assert.equal(secondRow.aiCredits, 0);
  assert.equal(secondRow.creditHold, 15, 'unknown cost retains the original temporary reservation');
  assert.equal((await assistantUsage(db, wsId))!.credits!.used, 81);
  await db.pool.query(`update public."billingLedgerTraces" set data = jsonb_set(data, '{timestamp}', to_jsonb($2::text)) where id = $1`,
    [second.id, new Date(Date.now() - 11 * 60_000).toISOString()]);
  const expired = await assistantUsage(db, wsId);
  assert.equal(expired!.credits!.used, 66, 'the pre-existing ten-minute hold expires, not the known charge');
  assert.equal(expired!.unpricedTurns, 2, 'partial settlement remains visible after the temporary hold lapses');

  const withoutMarkup = await reserveAssistantModelTurn(db, wsId, 'owner', ws);
  assert.ok('id' in withoutMarkup);
  const unmarkedTrace = { model: 'missing', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, tokenUsageIncomplete: true as const };
  await recordAssistantTurn(db, wsId, 'owner', unknown, withoutMarkup.id, undefined, 'sandbox', [unmarkedTrace]);
  const unmarkedRow = (await db.collection('billingLedgerTraces').doc(withoutMarkup.id).get()).data()!;
  assert.equal(unmarkedRow.assistantTurn.reserved, undefined, 'the completed turn replaces its reservation');
  assert.equal(unmarkedRow.settlementState, 'partial');
  assert.equal(unmarkedRow.aiCredits, undefined, 'no markup means no invented charge');
  assert.equal(unmarkedRow.creditHold, undefined, 'the ordinary reservation is released');
  assert.equal(unmarkedRow.calls.length, 1, 'the call trace is retained');
  assert.equal((await assistantUsage(db, wsId))!.credits!.used, 66, 'an unmarked partial turn adds no credits');
});
