import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiCreditBalance, creditsForCostCents, markupFor, settleCredits, DEFAULT_AI_MARKUP, PLAN_AI_CREDITS, RESERVED_TURN_CREDITS, AI_CREDIT_PACKS, allocatePurchasedAiCredits, matchingPaidAiPack } from '../lib/aiCredits';
import { assistantLimitRefusal, type AssistantUsage } from '../server/middleware/planCapacity';
import type { ModelClient } from '../server/services/assistantTurn';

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
    const base: AssistantUsage = { month: '2026-11', turns: 0, modelTurns: 0, inputTokens: 0, outputTokens: 0, costCents: 0, unpricedTurns: 0,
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
  test('admin AI overrides cannot come back in a workspace backup', async () => {
    const { PROTECTED_WORKSPACE_FIELDS } = await import('../server/services/workspaceRestoreService');
    for (const f of ['aiUnlimited', 'aiCreditsGranted', 'aiCreditsGrantedMonth', 'aiCreditsPlanOverride', 'aiCreditMarkup', 'maxAssistantCents', 'maxAssistantModelTurns', 'planBeforeGrant', 'bypassBillingGrantId', 'bypassBillingUntil', 'legacyBypassBilling', 'subscriptionPlan', 'subscriptionStatus', 'planEndsAt'])
      assert.ok(PROTECTED_WORKSPACE_FIELDS.has(f), f);
  });
});

const dbUrl = process.env.LF_TEST_DATABASE_URL;
describe('AI credits against the database', { skip: !dbUrl && 'LF_TEST_DATABASE_URL not set' }, () => {
  const setupWorkspace = async (prefix: string) => {
    const { randomUUID } = await import('node:crypto');
    const { Firestore } = await import('../server/db/firestore');
    const { assistantUsage, reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const { recordAssistantTurn, turnMetric } = await import('../server/services/assistantTurn');
    const db = new Firestore({ connectionString: dbUrl, max: 2 });
    const workspaceId = `${prefix}-${randomUUID()}`;
    const ws = { id: workspaceId, currency: 'USD', plan: 'free' };
    await db.collection('workspaces').doc(workspaceId).set(ws);
    const cleanup = async () => {
      await db.pool.query(`delete from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1`, [workspaceId]).catch(() => undefined);
      await db.collection('workspaces').doc(workspaceId).delete().catch(() => undefined);
      await db.pool.end();
    };
    return { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, turnMetric, cleanup };
  };

  test('provider-reported cost survives reservation settlement; only the successful call is charged, not the failed retry', async () => {
    const { randomUUID } = await import('node:crypto');
    const { Firestore } = await import('../server/db/firestore');
    const { reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const { recordAssistantTurn, turnMetric } = await import('../server/services/assistantTurn');
    const db = new Firestore({ connectionString: dbUrl, max: 2 });
    const workspaceId = `ws-provider-cost-${randomUUID()}`;
    try {
      const ws = { id: workspaceId, currency: 'USD', plan: 'free' };
      await db.collection('workspaces').doc(workspaceId).set(ws);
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
      assert.ok(Math.abs(stored.aiCredits - 0.84) < 1e-9, `the successful call costs 0.07¢ + 20% markup = 0.84 credits; the failed retry is free, got ${stored.aiCredits}`);
      assert.equal(stored.assistantTurn.reserved, undefined);
      const { assistantUsage } = await import('../server/middleware/planCapacity');
      const usage = await assistantUsage(db, workspaceId);
      assert.equal(usage?.unpricedTurns, 1, 'the failed/retried row feeds the incomplete-cost warning');
      assert.ok(Math.abs((usage?.credits?.used ?? 0) - 0.84) < 1e-9, 'only the successful call is charged; the failed retry keeps its provider cost in the trace');
    } finally {
      await db.pool.query(`delete from public."billingLedgerTraces" where workspace_id = $1`, [workspaceId]);
      await db.collection('workspaces').doc(workspaceId).delete();
      await db.pool.end();
    }
  });

  test('failed turns are free, and a markup change never reprices settled turns', async () => {
    const { Firestore } = await import('../server/db/firestore');
    const { assistantUsage, reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const { recordAssistantTurn } = await import('../server/services/assistantTurn');
    const db = new Firestore({ connectionString: dbUrl, max: 2 });
    const workspaceId = `ws-credits-${Date.now()}`;
    try {
      await db.collection('workspaces').doc(workspaceId).set({ currency: 'USD', id: workspaceId, plan: 'free' });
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
      await db.pool.query(`delete from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1`, [workspaceId]).catch(() => undefined);
      await db.collection('workspaces').doc(workspaceId).delete().catch(() => undefined);
      await db.pool.end();
    }
  });

  test('per-call cost: a successful call and a failed provider-priced call charge only the successful call', async () => {
    const { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, turnMetric, cleanup } = await setupWorkspace('ws-per-call');
    try {
      const first = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in first);
      // Success priced at 5c by the table, then a failed call reported at 4c: the failed call costs 0,
      // so 5c at 20% markup is 60 credits; our 4c provider cost stays in the trace.
      const mix = turnMetric({ path: 'model', traces: [
        { model: 'success', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 5 },
        { model: 'failure', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, providerCostCents: 4 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: false });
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
    } finally {
      await cleanup();
    }
  });

  test('an unpriced failed replay cannot erase a partial settlement', async () => {
    const { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, turnMetric, cleanup } = await setupWorkspace('ws-partial-replay');
    try {
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      const partial = turnMetric({ path: 'model', traces: [
        { model: 'priced', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 3 },
        { model: 'unpriced', inputTokens: 10, outputTokens: 0, ms: 1, ok: true, tokenUsageIncomplete: true },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: true });
      assert.equal(partial.costCents, null);
      await recordAssistantTurn(db, workspaceId, 'u1', partial, held.id, 0.2, 'sandbox');
      let row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(row.settlementState, 'partial');
      assert.ok(Math.abs(row.aiCredits - 36) < 1e-9, '3c successful call at 20% markup is 36 credits');
      // An unpriced failed replay must not replace the partial row with a settled zero-credit row.
      const failedUnpriced = turnMetric({ path: 'model', traces: [
        { model: 'failed', inputTokens: 0, outputTokens: 0, ms: 1, ok: false, tokenUsageIncomplete: true },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
      assert.equal(failedUnpriced.costCents, null);
      await recordAssistantTurn(db, workspaceId, 'u1', failedUnpriced, held.id, 0.2, 'sandbox');
      row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(row.settlementState, 'partial', 'the partial row is kept');
      assert.ok(Math.abs(row.aiCredits - 36) < 1e-9, 'the known spend is preserved');
      assert.equal(row.assistantTurn.reserved, undefined);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 36) < 1e-6);
    } finally {
      await cleanup();
    }
  });

  test('failed and retried unknown-usage turns stay incomplete and free', async () => {
    const { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, turnMetric, cleanup } = await setupWorkspace('ws-failed-unknown');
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

  test('a strong-model retry charges both successful calls when one is table-priced and one is provider-only', async () => {
    const { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, cleanup } = await setupWorkspace('ws-fallback-both');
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
    const { db, workspaceId, ws, assistantUsage, reserveAssistantModelTurn, recordAssistantTurn, turnMetric, cleanup } = await setupWorkspace('ws-partial-zero-replay');
    try {
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      const partial = turnMetric({ path: 'model', traces: [
        { model: 'priced', inputTokens: 10, outputTokens: 10, ms: 1, ok: true, costCents: 3 },
        { model: 'unpriced', inputTokens: 10, outputTokens: 0, ms: 1, ok: true, tokenUsageIncomplete: true },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: true });
      await recordAssistantTurn(db, workspaceId, 'u1', partial, held.id, 0.2, 'sandbox');
      let row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(row.settlementState, 'partial');
      assert.ok(Math.abs(row.aiCredits - 36) < 1e-9, '3c successful call at 20% markup is 36 credits');
      const failedZero = turnMetric({ path: 'model', traces: [
        { model: 'failed', inputTokens: 10, outputTokens: 0, ms: 1, ok: false, costCents: 0 },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
      assert.equal(failedZero.costCents, 0);
      assert.equal(failedZero.billableCostCents, 0);
      await recordAssistantTurn(db, workspaceId, 'u1', failedZero, held.id, 0.2, 'sandbox');
      row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.equal(row.settlementState, 'partial', 'the partial row is kept');
      assert.ok(Math.abs(row.aiCredits - 36) < 1e-9, 'the known spend is preserved');
      assert.equal(row.assistantTurn.reserved, undefined);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId))!.credits!.used - 36) < 1e-6);
    } finally {
      await cleanup();
    }
  });

  test('a manual successful metric without traces charges only its successful-call cost, not provider cost that may include failed calls', async () => {
    const { db, workspaceId, ws, reserveAssistantModelTurn, recordAssistantTurn, cleanup } = await setupWorkspace('ws-success-only-cost');
    try {
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', ws);
      assert.ok('id' in held);
      await recordAssistantTurn(db, workspaceId, 'u1', {
        path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 0, cachedInputTokens: 0,
        toolsOffered: 0, toolsCalled: [], toolCacheHits: 0, answerMs: 1, totalMs: 1,
        costCents: 5, providerCostCents: 9, ok: true,
      }, held.id, 0.2, 'sandbox');
      const row = (await db.collection('billingLedgerTraces').doc(held.id).get()).data()!;
      assert.ok(Math.abs(row.aiCredits - 60) < 1e-9, `5c at 20% markup is 60 credits, got ${row.aiCredits}`);
    } finally {
      await cleanup();
    }
  });
});
