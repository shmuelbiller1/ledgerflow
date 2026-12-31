import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiCreditBalance, creditsForCostCents, markupFor, settleCredits, DEFAULT_AI_MARKUP, PLAN_AI_CREDITS, RESERVED_TURN_CREDITS, AI_CREDIT_PACKS, allocatePurchasedAiCredits, matchingPaidAiPack } from '../lib/aiCredits';
import { assistantLimitRefusal, assistantUsage, recentAssistantTurns, reserveAssistantModelTurn, type AssistantUsage } from '../server/middleware/planCapacity';
import { recordAssistantTurn, turnMetric, type ModelClient } from '../server/services/assistantTurn';
import { setupAiCreditWorkspace } from './helpers/aiCreditsDb';

describe('AI credits', () => {
  test('price is cost plus 20% markup, 1 credit = $0.001, exact for tiny calls, nothing for free answers', () => {
    assert.equal(DEFAULT_AI_MARKUP, 0.2);
    assert.equal(creditsForCostCents(1), 12);
    assert.ok(Math.abs(creditsForCostCents(0.06) - 0.72) < 1e-9);
    assert.equal(creditsForCostCents(0), 0);
    assert.equal(creditsForCostCents(Number.NaN), 0);
    assert.equal(creditsForCostCents(1, 0), 10);
  });
  test('approved pack catalog uses exact USD cents and thousandths of credits', () => {
    assert.deepEqual(AI_CREDIT_PACKS.map(p => [p.priceUsdCents, p.creditMilliunits]), [
      [1000, 10_000_000], [2500, 25_000_000], [5000, 50_000_000], [10000, 100_000_000],
    ]);
    assert.ok(AI_CREDIT_PACKS.every(p => Number.isSafeInteger(p.priceUsdCents) && Number.isSafeInteger(p.creditMilliunits)));
    assert.ok(AI_CREDIT_PACKS.every(p => p.creditMilliunits === p.priceUsdCents * 10_000), '1 credit per $0.001; no volume discount');
    assert.ok(Object.isFrozen(AI_CREDIT_PACKS) && AI_CREDIT_PACKS.every(Object.isFrozen));
  });
  test('pack checkout precondition matches only server-owned exact catalog orders and paid USD sessions', () => {
    for (const pack of AI_CREDIT_PACKS) {
      const order = { checkoutSessionId: 'cs_order', priceUsdCents: pack.priceUsdCents, creditMilliunits: pack.creditMilliunits };
      const session = { id: 'cs_order', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: pack.priceUsdCents };
      assert.deepEqual(matchingPaidAiPack(order, session), { creditMilliunits: pack.creditMilliunits });
      for (const bad of [
        { id: 'cs_other' }, { mode: 'subscription' }, { payment_status: 'unpaid' },
        { payment_status: 'no_payment_required' }, { currency: 'jpy' }, { currency: null },
        { amount_total: pack.priceUsdCents - 1 }, { amount_total: String(pack.priceUsdCents) },
      ]) assert.equal(matchingPaidAiPack(order, { ...session, ...bad }), null);
      assert.equal(matchingPaidAiPack({ ...order, creditMilliunits: pack.creditMilliunits + 1 }, session), null);
      assert.equal(matchingPaidAiPack({ ...order, checkoutSessionId: '' }, session), null);
    }
    assert.equal(matchingPaidAiPack({ checkoutSessionId: 'cs_removed', priceUsdCents: 500, creditMilliunits: 5_000_000 },
      { id: 'cs_removed', mode: 'payment', payment_status: 'paid', currency: 'usd', amount_total: 500 }), null, 'removed $5 pack is not approved');
  });
  test('pack allocation spends included first, then oldest unexpired paid pack, in exact thousandths', () => {
    const packs = [
      { id: 'new', purchasedAt: '2026-02-01T00:00:00.000Z', expiresAt: '2027-02-01T00:00:00.000Z', remainingMilliunits: 3000 },
      { id: 'old', purchasedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z', remainingMilliunits: 2500 },
      { id: 'expired', purchasedAt: '2025-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:00:00.000Z', remainingMilliunits: 9000 },
    ];
    const original = structuredClone(packs);
    assert.deepEqual(allocatePurchasedAiCredits(4200, 1000, packs, new Date('2026-06-01T00:00:00.000Z')), {
      includedMilliunits: 1000, packDebits: [{ id: 'old', milliunits: 2500 }, { id: 'new', milliunits: 700 }],
    });
    assert.deepEqual(packs, original, 'allocation does not mutate durable state');
    assert.deepEqual(allocatePurchasedAiCredits(500, 1000, packs, new Date('2026-06-01T00:00:00.000Z')), { includedMilliunits: 500, packDebits: [] });
    assert.equal(allocatePurchasedAiCredits(7000, 1000, packs, new Date('2026-06-01T00:00:00.000Z')), null, 'insufficient credit has no partial allocation');
    assert.equal(allocatePurchasedAiCredits(1, 0, [packs[2]], new Date('2026-01-01T00:00:00.000Z')), null, 'expiry is exclusive');
    assert.throws(() => allocatePurchasedAiCredits(0.1, 1000, packs, new Date()));
    assert.throws(() => allocatePurchasedAiCredits(1, 1000, [packs[0], packs[0]], new Date()));
    assert.throws(() => allocatePurchasedAiCredits(1, 0, [{ ...packs[0], remainingMilliunits: -1 }], new Date()));
    assert.throws(() => allocatePurchasedAiCredits(Number.MAX_SAFE_INTEGER + 1, 0, packs, new Date()));
    const sameTime = [{ ...packs[1], id: 'b', remainingMilliunits: 1 }, { ...packs[1], id: 'a', remainingMilliunits: 1 }];
    assert.deepEqual(allocatePurchasedAiCredits(1, 0, sameTime, new Date('2026-12-31T23:59:59.999Z')), {
      includedMilliunits: 0, packDebits: [{ id: 'a', milliunits: 1 }],
    }, 'one thousandth of a credit; deterministic tie ordering');
    assert.equal(allocatePurchasedAiCredits(1, 0, sameTime, new Date('2027-01-01T00:00:00.000Z')), null);
    assert.equal(allocatePurchasedAiCredits(1, 0, [packs[0]], new Date('2026-01-31T23:59:59.999Z')), null, 'future purchases are unavailable');
    assert.throws(() => allocatePurchasedAiCredits(1, 0, [{ ...packs[0], expiresAt: '2027-02-01' }], new Date()));
  });
  test('pack allocation conserves integer milli-credits under varied ordering, expiry and partial balances', () => {
    let seed = 1423;
    const next = () => { seed = (seed * 48271) % 2147483647; return seed; };
    const now = new Date('2026-06-01T00:00:00.000Z');
    for (let iteration = 0; iteration < 500; iteration++) {
      const included = next() % 1000, request = next() % 7000;
      const packs = Array.from({ length: 8 }, (_, i) => {
        const month = 1 + next() % 8;
        return { id: `pack-${i}`, purchasedAt: `2026-${String(month).padStart(2, '0')}-01T00:00:00.000Z`,
          expiresAt: `2027-${String(month).padStart(2, '0')}-01T00:00:00.000Z`, remainingMilliunits: next() % 1000 };
      }).reverse();
      const eligible = packs.filter(p => p.purchasedAt <= now.toISOString()).sort((a, b) => a.purchasedAt.localeCompare(b.purchasedAt) || a.id.localeCompare(b.id));
      const available = included + eligible.reduce((sum, pack) => sum + pack.remainingMilliunits, 0);
      const result = allocatePurchasedAiCredits(request, included, packs, now);
      if (request > available) { assert.equal(result, null); continue; }
      assert.ok(result);
      assert.equal(result.includedMilliunits, Math.min(included, request));
      assert.equal(result.includedMilliunits + result.packDebits.reduce((sum, item) => sum + item.milliunits, 0), request);
      let remaining = request - result.includedMilliunits;
      const expected = [];
      for (const pack of eligible) {
        const amount = Math.min(remaining, pack.remainingMilliunits);
        if (amount) expected.push({ id: pack.id, milliunits: amount });
        remaining -= amount;
      }
      assert.deepEqual(result.packDebits, expected);
    }
  });
  test('admin markup override is used only when sensible', () => {
    assert.equal(markupFor({ aiCreditMarkup: 0 }), 0);
    assert.equal(markupFor({ aiCreditMarkup: 0.5 }), 0.5);
    assert.equal(markupFor({ aiCreditMarkup: -1 }), DEFAULT_AI_MARKUP);
    assert.equal(markupFor({ aiCreditMarkup: 'x' }), DEFAULT_AI_MARKUP);
    assert.equal(markupFor({}), DEFAULT_AI_MARKUP);
  });
  test('balance: plan credits, "treat as plan" override, grants, reset date, unlimited', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    const free = aiCreditBalance({ plan: 'free' }, 10, now);
    assert.deepEqual({ included: free.included, used: free.used, left: free.left, resetsOn: free.resetsOn }, { included: 250, used: 120, left: 130, resetsOn: '2026-12-01' });
    assert.equal(aiCreditBalance({ plan: 'free', aiCreditsPlanOverride: 'pro' }, 0, now).included, PLAN_AI_CREDITS.pro);
    assert.equal(aiCreditBalance({ plan: 'growth', aiCreditsGranted: 1000, aiCreditsGrantedMonth: '2026-11' }, 0, now).left, 6000);
    assert.equal(aiCreditBalance({ plan: 'growth', aiCreditsGranted: 1000, aiCreditsGrantedMonth: '2026-10' }, 0, now).left, 5000, 'a grant is not spent again next month');
    assert.equal(aiCreditBalance({ plan: 'growth', aiCreditsGranted: 1000 }, 0, now).granted, 0, 'a grant without its month never counts');
    assert.equal(aiCreditBalance({ plan: 'free' }, 1e6, now).left, 0, 'never negative');
    assert.equal(aiCreditBalance({ plan: 'unknown' }, 0, now).included, 250);
    assert.equal(aiCreditBalance({ aiUnlimited: true }, 0, now).unlimited, true);
    assert.equal(aiCreditBalance({ plan: 'free' }, 0, new Date('2026-12-31T23:00:00Z')).resetsOn, '2027-01-01');
  });
  test('the assistant is refused when credits run out, not when unlimited', () => {
    const base: AssistantUsage = { month: '2026-11', turns: 0, modelTurns: 0, inputTokens: 0, outputTokens: 0, costCents: 0, providerCostCents: 0, unpricedTurns: 0,
      limits: { modelTurns: 1000, costCents: 100000 } };
    const now = new Date('2026-11-26T12:00:00Z');
    assert.equal(assistantLimitRefusal({ ...base, credits: aiCreditBalance({ plan: 'free' }, 10, now) }), null);
    const out = assistantLimitRefusal({ ...base, credits: aiCreditBalance({ plan: 'free' }, 21, now) });
    assert.equal(out?.code, 'ASSISTANT_LIMIT_REACHED');
    assert.match(out!.message, /AI credits/);
    assert.equal(assistantLimitRefusal({ ...base, credits: aiCreditBalance({ plan: 'free', aiUnlimited: true }, 21, now) }), null);
    const pastCostCap = { ...base, modelTurns: 10, costCents: 2000, limits: { modelTurns: 50, costCents: 25 } };
    assert.equal(assistantLimitRefusal({ ...pastCostCap, credits: aiCreditBalance({ plan: 'free', aiCreditsPlanOverride: 'pro' }, 2000, now) }), null,
      'credits, not the old cost cap, decide: "treat as Pro" really permits more');
  });
  test('the balance after a turn includes what it just used', () => {
    const before = aiCreditBalance({ plan: 'free' }, 0, new Date('2026-11-26T12:00:00Z'));
    const after = settleCredits(before, 12);
    assert.deepEqual({ used: after.used, left: after.left }, { used: 12, left: 238 });
    assert.equal(settleCredits(before, 0).left, 250, 'a failed turn is free');
  });
  test('turn metrics: a failed turn costs nothing, and a failed call inside an answering turn is free', () => {
    const answering = turnMetric({ path: 'model', traces: [
      { model: 'good', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, costCents: Number.NaN, providerCostCents: 4 },
      { model: 'zero', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, costCents: -1, providerCostCents: 0 },
      { model: 'failed', inputTokens: 0, outputTokens: 0, ms: 1, ok: false, costCents: 9, providerCostCents: 9 },
    ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: true });
    assert.equal(answering.billableCostCents, 4, 'successful calls are charged; the failed call is free');
    // what the provider says it billed us is the real cost, also when our price table says more; without it the table counts
    const cost = (call: object) => turnMetric({ path: 'model', traces: [{ model: 'm', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, ...call }], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: true }).billableCostCents;
    assert.deepEqual([cost({ costCents: 5, providerCostCents: 3 }), cost({ costCents: 5, providerCostCents: 9 }), cost({ costCents: 5 })], [3, 9, 5]);
    const failed = turnMetric({ path: 'model', traces: [
      { model: 'good', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, costCents: 5 },
    ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
    assert.equal(failed.billableCostCents, 0, 'a failed turn costs nothing even when a call succeeded');
  });
  test('admin AI overrides cannot come back in a workspace backup', async () => {
    const { PROTECTED_WORKSPACE_FIELDS } = await import('../server/services/workspaceRestoreService');
    for (const f of ['aiUnlimited', 'aiCreditsGranted', 'aiCreditsGrantedMonth', 'aiCreditsPlanOverride', 'aiCreditMarkup', 'maxAssistantCents', 'maxAssistantModelTurns', 'planBeforeGrant', 'bypassBillingGrantId', 'bypassBillingUntil', 'legacyBypassBilling', 'subscriptionPlan', 'subscriptionStatus', 'planEndsAt'])
      assert.ok(PROTECTED_WORKSPACE_FIELDS.has(f), f);
  });
});

const dbUrl = process.env.LF_TEST_DATABASE_URL;
describe('AI credits against the database', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const openPartial = async (prefix: string) => {
    const setup = await setupAiCreditWorkspace(prefix);
    const held = await reserveAssistantModelTurn(setup.db, setup.workspaceId, 'u1', setup.ws);
    assert.ok('id' in held);
    const partial = turnMetric({ path: 'model', traces: [
      { model: 'priced', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 3 },
      { model: 'unpriced', inputTokens: 10, outputTokens: 0, ms: 1, ok: true, tokenUsageIncomplete: true },
    ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: true });
    assert.equal(partial.costCents, null);
    await recordAssistantTurn(setup.db, setup.workspaceId, 'u1', partial, held.id, 0.2, 'sandbox');
    const row = (await setup.db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
    assert.equal(row.settlementState, 'partial');
    assert.ok(Math.abs(row.aiCredits - 36) < 1e-9, '3c successful call at 20% markup is 36 credits');
    return { ...setup, held };
  };
  const assertPartialKept = async (db: Awaited<ReturnType<typeof setupAiCreditWorkspace>>['db'], workspaceId: string, row: Record<string, unknown>) => {
    assert.equal(row.settlementState, 'partial', 'the partial row is kept');
    assert.ok(Math.abs(Number(row.aiCredits) - 36) < 1e-9, 'the known spend is preserved');
    assert.equal((row.assistantTurn as Record<string, unknown>).reserved, undefined);
    assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 36) < 1e-6);
  };

  test('provider-reported cost survives a failed-turn settlement; the failed turn costs 0 credits', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-provider-cost');
    try {
      const reservation = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in reservation);
      const metric = turnMetric({ path: 'model', traces: [
        { model: 'first', inputTokens: 100, outputTokens: 10, ms: 1, ok: true, costCents: 0.04, providerCostCents: 0.07 },
        { model: 'retry', inputTokens: 80, outputTokens: 0, ms: 1, ok: false, providerCostCents: 0.02 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: false });
      await recordAssistantTurn(db, workspaceId, 'u1', metric, reservation.id, 0.2, 'sandbox');
      const rows = await db.pool.query(`select data from public."billingLedgerTraces" where workspace_id = $1`, [workspaceId]);
      assert.equal(rows.rowCount, 1, 'settlement replaces the hold');
      const stored = rows.rows[0].data;
      assert.ok(Math.abs(stored.assistantTurn.providerCostCents - 0.09) < 1e-12);
      assert.equal(stored.assistantTurn.providerCostCalls, 2);
      assert.equal(stored.assistantTurn.costRoute, 'sandbox');
      assert.equal(stored.assistantTurn.modelCalls, 2);
      assert.deepEqual(stored.assistantTurn.providerCostByModel, [
        { model: 'first', calls: 1, reportedCalls: 1, reportedCostCents: 0.07 },
        { model: 'retry', calls: 1, reportedCalls: 1, reportedCostCents: 0.02 },
      ]);
      assert.equal(stored.assistantTurn.costCents, null, 'the failed retry with incomplete usage keeps the full estimate unknown');
      assert.equal(stored.assistantTurn.knownCostCents, 0.04, 'the known price-table subtotal remains separate');
      assert.equal(stored.aiCredits, 0, 'the turn failed as a whole, so it costs 0 credits');
      assert.equal(stored.assistantTurn.reserved, undefined);
      const usage = await assistantUsage(db, workspaceId);
      assert.equal(usage?.unpricedTurns, 1, 'the failed/retried row feeds the incomplete-cost warning');
      assert.equal(usage?.credits?.used, 0, 'a failed turn costs nothing; provider cost stays in the trace');
    } finally {
      await cleanup();
    }
  });

  test('failed turns are free, and a markup change never reprices settled turns', async () => {
    const { db, workspaceId, cleanup } = await setupAiCreditWorkspace('ws-credits');
    try {
      const metric = (ok: boolean, costCents: number) => ({ path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 10, costCents, ok, answerMs: 1, totalMs: 1 });
      await recordAssistantTurn(db, workspaceId, 'u1', metric(true, 10) as never, undefined, 0.2); // 120 credits
      await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 50) as never, undefined, 0.2); // failed: free
      // older rows without aiCredits: priced at today's markup; a failed legacy row stays free
      await db.collection('billingLedgerTraces').doc(`legacy-${workspaceId}`).set({ id: `legacy-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date().toISOString(), assistantTurn: metric(true, 5) }); // 60
      await db.collection('billingLedgerTraces').doc(`legacy-fail-${workspaceId}`).set({ id: `legacy-fail-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date().toISOString(), assistantTurn: metric(false, 99) });
      // a reservation holds credits until it is settled, so a turn asked at the same moment sees them as spent
      const ws = (await db.collection('workspaces').doc(workspaceId).get()).data()!;
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      const during = await assistantUsage(db, workspaceId);
      assert.ok(Math.abs(during!.credits!.used - (120 + 60 + RESERVED_TURN_CREDITS)) < 1e-6, `held ${during!.credits!.used}`);
      await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 7) as never, (held as { id: string }).id, 0.2);
      // 20 credits left: two turns asked together hold 15 then 5, never more than the balance; a third is refused
      const near = await assistantUsage(db, workspaceId);
      const leftNow = near!.credits!.included - near!.credits!.used;
      // a settled turn that uses all but 20 credits
      await db.collection('billingLedgerTraces').doc(`spend-${workspaceId}`).set({ id: `spend-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date().toISOString(), assistantTurn: metric(true, 0), aiCredits: leftNow - 20 });
      const wsNear = (await db.collection('workspaces').doc(workspaceId).get()).data()!;
      const [a, b] = await Promise.all([reserveAssistantModelTurn(db, workspaceId, 'u1', wsNear), reserveAssistantModelTurn(db, workspaceId, 'u1', wsNear)]);
      assert.ok('id' in a && 'id' in b);
      const holds = await db.pool.query(`select (data->>'aiCredits')::numeric as hold from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1 and data->'assistantTurn'->>'reserved' = 'true'`, [workspaceId]);
      assert.deepEqual(holds.rows.map(r => Number(r.hold)).toSorted((x, y) => x - y), [5, 15], 'the two turns asked together hold 15 then 5 credits');
      const both = await assistantUsage(db, workspaceId);
      assert.ok(both!.credits!.included + both!.credits!.granted - both!.credits!.used > -1e-6, 'holds never exceed the balance');
      const third = await reserveAssistantModelTurn(db, workspaceId, 'u1', wsNear);
      assert.ok('refusal' in third, 'nothing left to hold: refused');
      for (const r of [a, b]) await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 0) as never, (r as { id: string }).id, 0.2);
      await db.collection('billingLedgerTraces').doc(`spend-${workspaceId}`).delete();
      // a hold whose turn never settled lapses after 10 minutes
      await db.collection('billingLedgerTraces').doc(`stale-${workspaceId}`).set({ id: `stale-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date(Date.now() - 11 * 60 * 1000).toISOString(), aiCredits: RESERVED_TURN_CREDITS,
        assistantTurn: { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false } });
      const before = await assistantUsage(db, workspaceId);
      assert.ok(Math.abs(before!.credits!.used - (120 + 60)) < 1e-6, `used ${before!.credits!.used}`);
      await db.collection('workspaces').doc(workspaceId).update({ aiCreditMarkup: 1 });
      const after = await assistantUsage(db, workspaceId);
      assert.ok(Math.abs(after!.credits!.used - (120 + 100)) < 1e-6, 'the settled turn keeps its 120 credits; only the older row follows the new markup');
    } finally {
      await cleanup();
    }
  });

  test('per-call cost: a turn that answers charges its successful calls; a failed turn and failed calls cost nothing', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-per-call');
    try {
      const first = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in first);
      // Success priced at 5c by the table, then a failed call reported at 4c in a turn that answers:
      // the failed call costs 0, so 5c at 20% markup is 60 credits; our 4c provider cost stays in the trace.
      const mix = turnMetric({ path: 'model', traces: [
        { model: 'success', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 5 },
        { model: 'failure', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, providerCostCents: 4 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: true });
      assert.equal(mix.billableCostCents, 5, 'only the successful call is billable');
      await recordAssistantTurn(db, workspaceId, 'u1', mix, first.id, 0.2, 'sandbox');
      const firstRow = (await db.collection('billingLedgerTraces').doc(first.id).get()).data()!;
      assert.ok(Math.abs(firstRow.aiCredits - 60) < 1e-9, `5c successful call at 20% markup is 60 credits, got ${firstRow.aiCredits}`);
      assert.equal(firstRow.assistantTurn.providerCostCents, 4, 'the failed call keeps our provider cost in the trace');
      assert.deepEqual(firstRow.assistantTurn.providerCostByModel, [
        { model: 'success', calls: 1, reportedCalls: 0 },
        { model: 'failure', calls: 1, reportedCalls: 1, reportedCostCents: 4 },
      ]);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 60) < 1e-6);
      // Two successful calls, one priced by the table and one only by the provider: resolve each call
      // separately (higher of table/provider) and add them: 5c + 4c = 9c at 20% markup = 108 credits.
      const second = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in second);
      const twoSuccess = turnMetric({ path: 'model', traces: [
        { model: 'table', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 5 },
        { model: 'provider', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, providerCostCents: 4 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: true });
      assert.equal(twoSuccess.costCents, null);
      assert.equal(twoSuccess.billableCostCents, 9, 'per-call costs are summed, not totals compared');
      await recordAssistantTurn(db, workspaceId, 'u1', twoSuccess, second.id, 0.2, 'sandbox');
      const secondRow = (await db.collection('billingLedgerTraces').doc(second.id).get()).data()!;
      assert.ok(Math.abs(secondRow.aiCredits - 108) < 1e-9, `5c + 4c at 20% markup is 108 credits, got ${secondRow.aiCredits}`);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 168) < 1e-6);
      // The same two calls in a turn that fails as a whole cost the customer nothing.
      const third = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in third);
      const failedTurn = turnMetric({ path: 'model', traces: [
        { model: 'success', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 5 },
        { model: 'failure', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, providerCostCents: 4 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: false });
      assert.equal(failedTurn.billableCostCents, 0, 'a failed turn costs 0 even when a call succeeded');
      await recordAssistantTurn(db, workspaceId, 'u1', failedTurn, third.id, 0.2, 'sandbox');
      const thirdRow = (await db.collection('billingLedgerTraces').doc(third.id).get()).data()!;
      assert.equal(thirdRow.aiCredits, 0, 'a failed turn charges 0 credits');
      assert.equal(thirdRow.assistantTurn.providerCostCents, 4, 'our provider cost stays in the trace');
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 168) < 1e-6);
    } finally {
      await cleanup();
    }
  });

  test('what the provider names is the charge: also zero, and also when tokens were not counted', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-provider-names');
    try {
      const call = { model: 'm', inputTokens: 10, outputTokens: 10, ms: 1 };
      const cases: Array<[Parameters<typeof turnMetric>[0]['traces'], number, string]> = [
        [[{ ...call, ok: true, costCents: 5, providerCostCents: 0 }], 0, 'billed nothing'],
        [[{ ...call, ok: true, costCents: 5, providerCostCents: Number.NaN }], 60, 'an invalid report leaves the table'],
        [[{ ...call, ok: true, tokenUsageIncomplete: true, providerCostCents: 0.5 }], 6, 'the price is known without counts'],
        [[{ ...call, ok: false, tokenUsageIncomplete: true }, { ...call, ok: true, costCents: 0.5 }], 6, 'a failed call without counts holds nothing'],
      ];
      let used = 0;
      for (const [traces, credits, why] of cases) {
        const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
        assert.ok('id' in held);
        await recordAssistantTurn(db, workspaceId, 'u1', turnMetric({ path: 'model', traces, toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: true }), held.id, 0.2, 'sandbox', traces);
        const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
        assert.ok(Math.abs(row.aiCredits - credits) < 1e-9, `${why}: ${row.aiCredits}`);
        assert.deepEqual([row.creditHold, row.settlementState], [undefined, undefined], why);
        used += credits;
      }
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - used) < 1e-6);
    } finally {
      await cleanup();
    }
  });

  test('a first answer of unknown cost keeps its hold when the strong model\'s answer names its cost', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-fallback-unknown');
    const { answerTurn } = await import('../server/services/assistantRouter');
    try {
      const client: ModelClient = { models: { generateContent: async req => req.model === 'simple' ? { text: 'The total is $999.' } : { text: 'No amount is available.', providerCostCents: 0.5 } } };
      const turn = await answerTurn({ client, model: 'simple', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
        modelRule: { choose: () => ({ tier: 'simple', model: 'simple', reason: 'simple' }), strong: 'strong' } });
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      await recordAssistantTurn(db, workspaceId, 'u1', turn.metric, held.id, 0.2, 'sandbox', turn.traces);
      const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(turn.metric.modelCalls, 2);
      assert.deepEqual([row.settlementState, Math.round(row.aiCredits), Math.round(row.creditHold)], ['partial', 6, 9]);
    } finally {
      await cleanup();
    }
  });

  test('a Free business rests after 50 failed uses in a day; a paid one does not, and tomorrow it goes on', async () => {
    for (const [plan, code] of [['free', 'ASSISTANT_FAILED_TODAY'], ['pro', undefined]] as const) {
      const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace(`ws-failed-day-${plan}`, { plan });
      try {
        const now = new Date('2026-12-24T12:00:00.000Z');
        const failed = (n: number, at: string, more: Record<string, unknown> = {}) => db.pool.query(
          `insert into public."billingLedgerTraces" (id, data) select $1 || i, $2::jsonb || jsonb_build_object('id', $1 || i) from generate_series(1, $3::int) i`,
          [`trace-${crypto.randomUUID()}-`, JSON.stringify({ workspaceId, uid: 'u1', algorithmName: 'ASSISTANT_TURN', timestamp: at, aiCredits: 0,
            assistantTurn: { path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: null, ok: false, ...more } }), n]);
        await failed(60, '2026-12-23T23:59:59.000Z');
        await failed(49, '2026-12-24T00:00:00.000Z');
        await failed(5, '2026-12-24T01:00:00.000Z', { ok: true, costCents: 0 });
        await failed(5, '2026-12-24T01:00:00.000Z', { modelCalls: 0, path: 'code', costCents: 0 });
        const refusedAt = async (at: Date) => { const answer = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws, at); return 'refusal' in answer ? answer.refusal.code : undefined; };
        assert.equal(await refusedAt(now), undefined, `${plan}: 49 failed, and the one it lets through is not failed yet`);
        await failed(1, '2026-12-24T11:59:00.000Z');
        assert.equal(await refusedAt(now), code, plan);
        assert.equal(await refusedAt(new Date('2026-12-25T00:00:00.000Z')), undefined, `${plan}: the next day`);
      } finally {
        await cleanup();
      }
    }
  });

  test('an unpriced failed replay cannot erase a partial settlement', async () => {
    const { db, workspaceId, held, cleanup } = await openPartial('ws-partial-replay');
    try {
      // An unpriced failed replay must not replace the partial row with a settled zero-credit row.
      const failedUnpriced = turnMetric({ path: 'model', traces: [
        { model: 'failed', inputTokens: 0, outputTokens: 0, ms: 1, ok: false, tokenUsageIncomplete: true },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
      assert.equal(failedUnpriced.costCents, null);
      await recordAssistantTurn(db, workspaceId, 'u1', failedUnpriced, held.id, 0.2, 'sandbox');
      await assertPartialKept(db, workspaceId, (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!);
    } finally {
      await cleanup();
    }
  });

  test('failed and retried unknown-usage turns stay incomplete and free', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-failed-unknown');
    try {
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      const traces = [
        { model: 'first', inputTokens: 0, outputTokens: 0, ms: 1, ok: false as const, tokenUsageIncomplete: true as const },
        { model: 'retry', inputTokens: 0, outputTokens: 0, ms: 1, ok: false as const, tokenUsageIncomplete: true as const },
      ];
      const metric = turnMetric({ path: 'model', traces, toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: false });
      assert.equal(metric.costCents, null);
      await recordAssistantTurn(db, workspaceId, 'u1', metric, held.id, 0.2, 'sandbox', traces);
      const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(row.assistantTurn.costCents, null);
      assert.equal(row.assistantTurn.unreportedTokenCalls, 2);
      assert.equal(row.aiCredits, 0);
      assert.equal(row.assistantTurn.reserved, undefined);
      const usage = await assistantUsage(db, workspaceId);
      assert.equal(usage?.unpricedTurns, 1);
      assert.equal(usage?.credits?.used, 0);
    } finally {
      await cleanup();
    }
  });

  test('one turn with a failed paid call and a successful call charges only the successful call once; the internal allowance keeps both figures and the recent list shows credits only', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-mixed-call-turn');
    const { answerTurn } = await import('../server/services/assistantRouter');
    try {
      let call = 0;
      const client: ModelClient = { models: { generateContent: async () => {
        call++;
        if (call === 1) throw Object.assign(new Error('provider rejected the request'), { status: 400, providerCostCents: 4 });
        return { text: 'No amount is available.', providerCostCents: 5 };
      } } };
      const turn = await answerTurn({ client, model: 'simple', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
        modelRule: { choose: () => ({ tier: 'simple', model: 'simple', reason: 'simple' }), strong: 'strong' } });
      assert.equal(turn.metric.modelCalls, 2);
      assert.equal(turn.metric.modelReason, 'simple-model-failed');
      assert.equal(turn.metric.billableCostCents, 5, 'the failed 4c call adds nothing; the successful 5c call is charged once');
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      await recordAssistantTurn(db, workspaceId, 'u1', turn.metric, held.id, 0.2, 'sandbox', turn.traces);
      const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(call, 2);
      assert.ok(Math.abs(row.aiCredits - 60) < 1e-9, '5c + 20% markup is 60 credits, not 9c');
      assert.equal(row.assistantTurn.providerCostCents, 9, 'provider cost 4c failed + 5c succeeded is kept separately');
      const usage = await assistantUsage(db, workspaceId);
      assert.equal(usage?.credits?.used, 60);
      assert.equal(usage?.providerCostCents, 9);
      assert.equal(usage?.credits?.markup, 0.2);
      const recent = await recentAssistantTurns(db, workspaceId);
      assert.equal(recent.length, 1);
      assert.deepEqual({ chargedCredits: recent[0].chargedCredits, ok: recent[0].ok }, { chargedCredits: 60, ok: true });
      assert.deepEqual(Object.keys(recent[0]).toSorted(), ['at', 'chargedCredits', 'model', 'ok', 'path', 'steps'], 'customers never see provider cost');
    } finally {
      await cleanup();
    }
  });

  test('a strong-model retry charges both successful calls when one is table-priced and one is provider-only', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-fallback-both');
    const { answerTurn } = await import('../server/services/assistantRouter');
    try {
      // The simple answer states an amount no tool result explains, so the strong model retries.
      // The first call is priced by the table at 5c; the retry succeeds with provider cost 4c only.
      const client: ModelClient = { models: { generateContent: async req => req.model === 'gemini-2.5-flash'
        ? { text: 'The total is $999.', usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 20_000 } }
        : { text: 'No amount is available.', providerCostCents: 4 } } };
      const turn = await answerTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Explain my totals',
        currency: 'USD', tools: [], callTool: async () => ({}),
        modelRule: { choose: () => ({ tier: 'simple', model: 'gemini-2.5-flash', reason: 'simple' }), strong: 'provider-only' } });
      assert.equal(turn.metric.modelCalls, 2);
      assert.equal(turn.metric.modelReason, 'figure-check-failed');
      assert.equal(turn.metric.billableCostCents, 9, '5c table-priced first call + 4c provider-only successful retry');
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      await recordAssistantTurn(db, workspaceId, 'u1', turn.metric, held.id, 0.2, 'sandbox', turn.traces);
      const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.ok(Math.abs(row.aiCredits - 108) < 1e-9, `9c at 20% markup is 108 credits, got ${row.aiCredits}`);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 108) < 1e-6);
    } finally {
      await cleanup();
    }
  });

  test('a failed zero-price replay cannot erase a partial settlement', async () => {
    const { db, workspaceId, held, cleanup } = await openPartial('ws-partial-zero-replay');
    try {
      const failedZero = turnMetric({ path: 'model', traces: [
        { model: 'failed', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, costCents: 0 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
      assert.equal(failedZero.costCents, 0);
      assert.equal(failedZero.billableCostCents, 0);
      await recordAssistantTurn(db, workspaceId, 'u1', failedZero, held.id, 0.2, 'sandbox');
      await assertPartialKept(db, workspaceId, (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!);
    } finally {
      await cleanup();
    }
  });

  test('a manual metric without traces charges only its successful-call cost, never provider cost or an invalid billable total', async () => {
    const { db, workspaceId, ws, cleanup } = await setupAiCreditWorkspace('ws-success-only-cost');
    try {
      const base = {
        path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, cachedInputTokens: 0,
        toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 1, totalMs: 1,
      };
      const cases: Array<[Record<string, unknown>, number, string | undefined]> = [
        [{ costCents: 5, providerCostCents: 9, ok: true }, 60, undefined],
        [{ billableCostCents: Number.NaN, costCents: 5, ok: true }, 60, undefined],
        [{ billableCostCents: -1, costCents: 5, ok: true }, 60, undefined],
        [{ costCents: null, knownCostCents: 5, ok: true }, 60, 'partial'],
        [{ costCents: 0, ok: true }, 0, undefined],
        [{ billableCostCents: 99, costCents: 5, ok: false }, 0, undefined],
      ];
      for (const [fields, credits, settlement] of cases) {
        const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
        assert.ok('id' in held);
        await recordAssistantTurn(db, workspaceId, 'u1', { ...base, ...fields } as never, held.id, 0.2, 'sandbox');
        const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
        assert.equal(row.aiCredits, credits, `credits for ${JSON.stringify(fields)}`);
        if (settlement) assert.equal(row.settlementState, settlement);
      }
    } finally {
      await cleanup();
    }
  });
});
