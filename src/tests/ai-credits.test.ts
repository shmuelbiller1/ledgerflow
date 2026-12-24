import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiCreditBalance, creditsForCostCents, markupFor, settleCredits, DEFAULT_AI_MARKUP, PLAN_AI_CREDITS, RESERVED_TURN_CREDITS, AI_CREDIT_PACKS, allocatePurchasedAiCredits, matchingPaidAiPack } from '../lib/aiCredits';
import { assistantLimitRefusal, type AssistantUsage } from '../server/middleware/planCapacity';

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
  test('provider-reported cost survives reservation settlement and a failed call is charged for its real cost', async () => {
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
      assert.ok(Math.abs(stored.aiCredits - 1.08) < 1e-9, `reported 0.09¢ API cost + 20% markup is 1.08 credits, got ${stored.aiCredits}`);
      assert.equal(stored.assistantTurn.reserved, undefined);
      const { assistantUsage } = await import('../server/middleware/planCapacity');
      const usage = await assistantUsage(db, workspaceId);
      assert.equal(usage?.unpricedTurns, 1, 'the failed/retried row feeds the incomplete-cost warning');
      assert.ok(Math.abs((usage?.credits?.used ?? 0) - 1.08) < 1e-9, 'the provider-reported real API cost is charged; an unreported call is not guessed');
    } finally {
      await db.pool.query(`delete from public."billingLedgerTraces" where workspace_id = $1`, [workspaceId]);
      await db.collection('workspaces').doc(workspaceId).delete();
      await db.pool.end();
    }
  });

  test('paid failed calls are charged, zero-cost failures are free, and a markup change never reprices settled turns', async () => {
    const { Firestore } = await import('../server/db/firestore');
    const { assistantUsage, reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const { recordAssistantTurn, turnMetric } = await import('../server/services/assistantTurn');
    const db = new Firestore({ connectionString: dbUrl, max: 2 });
    const workspaceId = `ws-credits-${Date.now()}`;
    try {
      await db.collection('workspaces').doc(workspaceId).set({ currency: 'USD', id: workspaceId, plan: 'free' });
      const metric = (ok: boolean, costCents: number) => ({ path: 'model', modelCalls: 1, inputTokens: 10, outputTokens: 10, costCents, ok, answerMs: 1, totalMs: 1 });
      await recordAssistantTurn(db, workspaceId, 'u1', metric(true, 5) as never, undefined, 0.2); // 60 credits
      await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 3) as never, undefined, 0.2); // paid failed call: 36 credits
      await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 0) as never, undefined, 0.2); // free failure
      // older rows without aiCredits are priced at today's markup; a priced failed row counts too
      await db.collection('billingLedgerTraces').doc(`legacy-${workspaceId}`).set({ id: `legacy-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date().toISOString(), assistantTurn: metric(true, 5) }); // 60
      await db.collection('billingLedgerTraces').doc(`legacy-fail-${workspaceId}`).set({ id: `legacy-fail-${workspaceId}`, workspaceId, algorithmName: 'ASSISTANT_TURN',
        timestamp: new Date().toISOString(), assistantTurn: metric(false, 2) }); // 24
      const w = (await db.collection('workspaces').doc(workspaceId).get()).data()!;
      const first = await assistantUsage(db, workspaceId, w);
      assert.ok(Math.abs(first!.credits!.used - 180) < 1e-6, `used ${first!.credits!.used}`);
      // one priced call plus one unpriced failure: only the known real cost is charged, never guessed
      const partial = turnMetric({ path: 'model', traces: [
        { model: 'm', inputTokens: 1, outputTokens: 1, ms: 1, ok: true, costCents: 0.04 },
        { model: 'm', inputTokens: 1, outputTokens: 0, ms: 1, ok: false },
      ], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: false });
      await recordAssistantTurn(db, workspaceId, 'u1', partial, undefined, 0.2);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId, w))!.credits!.used - 180.48) < 1e-6);
      const held = await reserveAssistantModelTurn(db, workspaceId, 'u1', w);
      assert.ok('id' in held);
      assert.ok(Math.abs((await assistantUsage(db, workspaceId, w))!.credits!.used - (180.48 + RESERVED_TURN_CREDITS)) < 1e-6);
      await recordAssistantTurn(db, workspaceId, 'u1', metric(false, 2) as never, (held as { id: string }).id, 0.2); // 24
      assert.ok(Math.abs((await assistantUsage(db, workspaceId, w))!.credits!.used - 204.48) < 1e-6);
      const stale = await reserveAssistantModelTurn(db, workspaceId, 'u1', w);
      assert.ok('id' in stale);
      await db.collection('billingLedgerTraces').doc((stale as { id: string }).id).update({ timestamp: new Date(Date.now() - 11 * 60 * 1000).toISOString() });
      assert.ok(Math.abs((await assistantUsage(db, workspaceId, w))!.credits!.used - 204.48) < 1e-6, 'a stale hold lapses');
      await db.collection('workspaces').doc(workspaceId).update({ aiCreditMarkup: 1 });
      const after = await assistantUsage(db, workspaceId);
      assert.ok(Math.abs(after!.credits!.used - 260.48) < 1e-6, `settled rows keep their price; legacy rows use the new markup: ${after!.credits!.used}`);
    } finally {
      await db.pool.query(`delete from ${db.tableSource('billingLedgerTraces')} where workspace_id = $1`, [workspaceId]).catch(() => undefined);
      await db.collection('workspaces').doc(workspaceId).delete().catch(() => undefined);
      await db.pool.end();
    }
  });

  test('failed and retried unknown-usage turns stay incomplete and free', async () => {
    const { randomUUID } = await import('node:crypto');
    const { Firestore } = await import('../server/db/firestore');
    const { assistantUsage, reserveAssistantModelTurn } = await import('../server/middleware/planCapacity');
    const { recordAssistantTurn, turnMetric } = await import('../server/services/assistantTurn');
    const db = new Firestore({ connectionString: dbUrl, max: 2 });
    const workspaceId = `ws-failed-unknown-${randomUUID()}`;
    try {
      const ws = { id: workspaceId, currency: 'USD', plan: 'free' };
      await db.collection('workspaces').doc(workspaceId).set(ws);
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
      await db.pool.query(`delete from public."billingLedgerTraces" where workspace_id = $1`, [workspaceId]);
      await db.collection('workspaces').doc(workspaceId).delete();
      await db.pool.end();
    }
  });
});
