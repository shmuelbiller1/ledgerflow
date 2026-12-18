import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateScenario, evaluateWorkload, summarizeDirectCosts, evaluatePackEconomics } from './cr11-cost-sensitivity.mjs';

const tiers = ['free', 'growth', 'pro', 'enterprise'].map((plan, i) => ({
  plan, workspaces: [4, 1, 0, 0][i], activeSeatsPerWorkspace: 2, modelTurnsPerWorkspace: 100,
  subscriptionDollars: [0, 29, 99, 299][i], creditsPerWorkspace: [250, 5000, 25000, 125000][i], creditMarkup: 0.2,
}));

test('unknown costs never produce an apparently complete direct margin', () => {
  const result = evaluateScenario({ tiers, aiDollarsPerTurn: 0.002, otherDirectDollars: null, subscriptionFeesDollars: null, paymentExposureDollars: null });
  assert.equal(result.totals.grossSubscriptionDollars, 29);
  assert.equal(result.totals.aiDollars, 1); // five books × 100 turns × $0.002
  assert.equal(result.byPlan[0].aiDollarsPerWorkspace, 0.2);
  assert.equal(result.byPlan[0].aiDollarsPerActiveSeat, 0.1);
  assert.equal(result.totals.ordinaryDirectCostDollars, null);
  assert.equal(result.totals.ordinaryDirectMarginDollars, null);
  assert.equal(result.totals.paymentExposureDollars, null);
  assert.equal(result.byPlan[2].aiDollarsPerActiveSeat, null);
  assert.ok(Math.abs(result.byPlan[1].estimatedFullCreditRedemptionDollars - 5 / 1.2) < 1e-12);
});

test('known inputs compute ordinary margin separately from payment exposure and reject bad values', () => {
  const inputs = { tiers, aiDollarsPerTurn: 0.002, otherDirectDollars: 3, subscriptionFeesDollars: 2, paymentExposureDollars: 7 };
  const { totals } = evaluateScenario(inputs);
  assert.equal(totals.ordinaryDirectCostDollars, 6);
  assert.equal(totals.ordinaryDirectMarginDollars, 23);
  assert.equal(totals.paymentExposureDollars, 7);
  assert.throws(() => evaluateScenario({ ...inputs, otherDirectDollars: undefined }));
  assert.throws(() => evaluateScenario({ ...inputs, aiDollarsPerTurn: -1 }));
});


test('workload cost distinguishes initial, long, retry, fallback and OCR calls from free code/cache answers', () => {
  const workload = { codeAnswers: 25, cachedAnswers: 15, ordinaryInitialCalls: 80, longInitialCalls: 20,
    retryCalls: 10, fallbackCalls: 5, ocrImages: 4,
    rates: { ordinaryInitialCalls: 0.002, longInitialCalls: 0.01, retryCalls: 0.002, fallbackCalls: 0.02, ocrImages: 0.001 } };
  const out = evaluateWorkload(workload);
  assert.equal(out.initialQuestionsWithModel, 100);
  assert.equal(out.modelCalls, 115);
  assert.ok(Math.abs(out.totalDollars - 0.484) < 1e-12, '80×.002 + 20×.01 + 10×.002 + 5×.02 + 4×.001');
  assert.equal(out.codeAnswers + out.cachedAnswers, 40);
  const missing = evaluateWorkload({ ...workload, rates: { ...workload.rates, longInitialCalls: null } });
  assert.equal(missing.totalDollars, null);
  assert.ok(Math.abs(missing.knownSubtotalDollars - 0.284) < 1e-12);
  assert.equal(missing.components.find(c => c.kind === 'longInitialCalls').costDollars, null);
  const noLong = evaluateWorkload({ ...workload, longInitialCalls: 0, rates: { ...workload.rates, longInitialCalls: null } });
  assert.ok(Math.abs(noLong.totalDollars - 0.284) < 1e-12, 'zero calls do not need a rate');
  assert.throws(() => evaluateWorkload({ ...workload, retryCalls: -1 }));
  assert.throws(() => evaluateWorkload({ ...workload, codeAnswers: Number.MAX_SAFE_INTEGER }));
  assert.throws(() => evaluateWorkload({ ...workload, rates: { ...workload.rates, fallbackCalls: Number.MAX_VALUE } }));
  assert.throws(() => evaluateWorkload({ ...workload, rates: { ...workload.rates, fallbackCalls: undefined } }));
});


test('direct cost categories retain unknowns and never combine payment exposure implicitly', () => {
  const categories = { database: 20, compute: 10, storage: 3, realtime: 2, bandwidth: 5, backups: 1, email: 4, banking: 9, support: 8, subscriptionFees: 6 };
  const result = summarizeDirectCosts(categories);
  assert.equal(result.totalDollars, 68);
  assert.equal(result.breakdown.length, 10);
  const combined = evaluateScenario({ tiers, aiDollarsPerTurn: 0.002, otherDirectDollars: result.totalDollars - categories.subscriptionFees, subscriptionFeesDollars: categories.subscriptionFees, paymentExposureDollars: null });
  assert.equal(combined.totals.ordinaryDirectCostDollars, 69);
  assert.equal(combined.totals.ordinaryDirectMarginDollars, -40);
  const partial = summarizeDirectCosts({ ...categories, banking: null });
  assert.equal(partial.totalDollars, null);
  assert.equal(partial.knownSubtotalDollars, 59);
  assert.throws(() => summarizeDirectCosts({ ...categories, paymentExposure: 1 }));
  assert.throws(() => summarizeDirectCosts({ ...categories, database: undefined }));
  assert.throws(() => summarizeDirectCosts({ ...categories, database: Number.MAX_VALUE, compute: Number.MAX_VALUE }));
});


test('scenario rejects arithmetic overflow rather than returning an infinite margin', () => {
  const input = { tiers, aiDollarsPerTurn: 0.002, otherDirectDollars: 0, subscriptionFeesDollars: 0, paymentExposureDollars: null };
  assert.throws(() => evaluateScenario({ ...input, aiDollarsPerTurn: Number.MAX_VALUE }), /overflow/);
  assert.throws(() => evaluateScenario({ ...input, otherDirectDollars: Number.MAX_VALUE, subscriptionFeesDollars: Number.MAX_VALUE }), /overflow/);
  assert.throws(() => evaluateScenario({ ...input, tiers: tiers.map(tier => ({ ...tier, workspaces: Number.MAX_SAFE_INTEGER })) }), /overflow/);
});


test('pack sensitivity treats a 20 percent cost markup differently from a 20 percent revenue margin', () => {
  const ten = evaluatePackEconomics({ priceDollars: 10, creditCount: 10000, markup: 0.2, cardRate: 0.029, cardFixedDollars: 0.30 });
  assert.ok(Math.abs(ten.providerDollars - 8.333333333333334) < 1e-12);
  assert.ok(Math.abs(ten.cardFeeDollars - 0.59) < 1e-12);
  assert.ok(Math.abs(ten.marginPercent - 10.76666666666667) < 1e-12);
  const hundred = evaluatePackEconomics({ priceDollars: 100, creditCount: 100000, markup: 0.2, cardRate: 0.029, cardFixedDollars: 0.30 });
  assert.ok(Math.abs(hundred.cardFeeDollars - 3.2) < 1e-12);
  assert.ok(Math.abs(hundred.marginPercent - 13.46666666666667) < 1e-12);
  assert.equal(evaluatePackEconomics({ priceDollars: 10, creditCount: 10000, markup: 0.2, cardRate: null, cardFixedDollars: 0.30 }).marginDollars, null);
  assert.throws(() => evaluatePackEconomics({ priceDollars: 10, creditCount: 10000, markup: 0.2, cardRate: 1.1, cardFixedDollars: 0.30 }));
});

test('per-plan workload scenarios propagate missing rates instead of implying a complete margin', () => {
  const workload = evaluateWorkload({ codeAnswers: 5, cachedAnswers: 10, ordinaryInitialCalls: 80, longInitialCalls: 20,
    retryCalls: 10, fallbackCalls: 5, ocrImages: 4,
    rates: { ordinaryInitialCalls: 0.002, longInitialCalls: 0.01, retryCalls: 0.002, fallbackCalls: 0.02, ocrImages: 0.001 } });
  const planTiers = tiers.map(tier => ({ ...tier, ...(tier.plan === 'growth' ? { aiDollarsPerWorkspace: workload.totalDollars } : {}) }));
  const inputs = { tiers: planTiers, aiDollarsPerTurn: 0.002, otherDirectDollars: 3, subscriptionFeesDollars: 2, paymentExposureDollars: null };
  const known = evaluateScenario(inputs);
  assert.ok(Math.abs(known.byPlan[1].aiDollarsPerWorkspace - 0.484) < 1e-12);
  assert.ok(Math.abs(known.totals.aiDollars - 1.284) < 1e-12);
  const missing = evaluateScenario({ ...inputs, tiers: planTiers.map(tier => tier.plan === 'growth' ? { ...tier, aiDollarsPerWorkspace: null } : tier) });
  assert.equal(missing.totals.aiDollars, null);
  assert.ok(Math.abs(missing.totals.knownAiSubtotalDollars - 0.8) < 1e-12);
  assert.equal(missing.totals.ordinaryDirectMarginDollars, null);
  assert.equal(missing.byPlan[1].aiDollarsPerActiveSeat, null);
  assert.equal(evaluateScenario({ ...inputs, aiDollarsPerTurn: null }).totals.aiDollars, null);
  assert.throws(() => evaluateScenario({ ...inputs, tiers: planTiers.map(tier => ({ ...tier, aiDollarsPerWorkspace: -1 })) }));
  // An empty plan needs no rate and is not a reason to suppress an otherwise complete total.
  const unused = planTiers.map(tier => tier.workspaces === 0 ? { ...tier, aiDollarsPerWorkspace: null } : tier);
  assert.ok(Number.isFinite(evaluateScenario({ ...inputs, tiers: unused }).totals.aiDollars));
  const zeroCalls = tiers.map(tier => ({ ...tier, modelTurnsPerWorkspace: 0 }));
  assert.equal(evaluateScenario({ ...inputs, tiers: zeroCalls, aiDollarsPerTurn: null }).totals.aiDollars, 0);
});

test('subscription-scoped pricing counts subscription revenue and shared allowance once, not once per book', () => {
  const shared = tiers.map(tier => tier.plan === 'growth'
    ? { ...tier, workspaces: 10, subscriptions: 2, creditsPerSubscription: 5000, activeSeatsPerWorkspace: 3 }
    : { ...tier, workspaces: 0, subscriptions: 0, creditsPerSubscription: tier.creditsPerWorkspace });
  const inputs = { tiers: shared, aiDollarsPerTurn: 0.002, otherDirectDollars: 4, subscriptionFeesDollars: 2, paymentExposureDollars: null };
  const result = evaluateScenario(inputs);
  const growth = result.byPlan.find(plan => plan.plan === 'growth');
  assert.equal(growth.subscriptions, 2);
  assert.equal(result.totals.subscriptions, 2);
  assert.equal(growth.workspaces, 10);
  assert.equal(growth.activeSeats, 30, 'seat-workspace assignments, not deduplicated people');
  assert.equal(growth.grossSubscriptionDollars, 58);
  assert.equal(growth.aiDollars, 2);
  assert.ok(Math.abs(growth.estimatedFullCreditRedemptionDollars - 10 / 1.2) < 1e-12);
  assert.equal(result.totals.ordinaryDirectMarginDollars, 50);
  const invalid = shared.map(tier => tier.plan === 'growth' ? { ...tier, creditsPerSubscription: undefined } : tier);
  assert.throws(() => evaluateScenario({ ...inputs, tiers: invalid }), /subscription/);
  assert.throws(() => evaluateScenario({ ...inputs, tiers: shared.map(tier => ({ ...tier, subscriptions: -1 })) }), /subscription/);
});

test('shared example separately counts ten paying subscriptions and their books at each workload', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = spawnSync(process.execPath, ['scripts/cr11-cost-sensitivity.mjs', '--shared-example'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const scenarios = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(scenarios.length, 9);
  const low = scenarios.find(s => s.paying === 10 && s.illustrativeTurnsPerWorkspace === 25);
  assert.equal(low.scope, 'shared-subscription-illustration');
  assert.equal(low.totals.workspaces, 60); // 40 free + 20 paid books
  assert.equal(low.totals.subscriptions, 50); // 40 free + 10 paid subscriptions
  assert.equal(low.totals.grossSubscriptionDollars, 6 * 29 + 3 * 99 + 299);
  assert.ok(Math.abs(low.totals.aiDollars - 60 * 25 * 0.175 / 104) < 1e-12);
  assert.equal(low.totals.ordinaryDirectMarginDollars, null);
  assert.equal(spawnSync(process.execPath, ['scripts/cr11-cost-sensitivity.mjs', '--unknown']).status === 0, false);
});
