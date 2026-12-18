/** Illustrative CR11 worksheet, not a pricing decision or production invoice. Run with Node:
 *   node scripts/cr11-cost-sensitivity.mjs
 * or import `evaluateScenario` with measured inputs. Amounts are USD per month.
 * Null means unknown; it is never converted to zero in a direct-cost or margin result.
 */
import { fileURLToPath } from 'node:url';

const plans = ['free', 'growth', 'pro', 'enterprise'];
const finite = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;

/** Explicit monthly infrastructure/service categories in USD. A partial known subtotal is not a
 * complete direct cost or margin. Payment-rail exposure is deliberately not in this list. */
export function summarizeDirectCosts(input) {
  const categories = ['database', 'compute', 'storage', 'realtime', 'bandwidth', 'backups', 'email', 'banking', 'support', 'subscriptionFees'];
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !categories.includes(key))) throw new Error('Invalid cost categories');
  let knownSubtotalDollars = 0;
  const breakdown = categories.map(category => {
    const dollars = input[category];
    if (dollars !== null && !finite(dollars)) throw new Error(`Cost for ${category} must be nonnegative or null`);
    if (dollars !== null) knownSubtotalDollars += dollars;
    return { category, dollars };
  });
  if (!Number.isFinite(knownSubtotalDollars)) throw new Error('Direct cost overflow');
  return { breakdown, knownSubtotalDollars, totalDollars: breakdown.some(row => row.dollars === null) ? null : knownSubtotalDollars };
}

/** Estimate a month of model attempts, not questions: retries and fallback are additional calls.
 * Long initial calls must not also be counted as ordinary initial calls. Code/cache answers do not
 * call a model; `ocrImages` is separate because its cost/quality evidence uses a different unit.
 * Unknown rates stay null even when a known-cost subtotal is available. */
export function evaluateWorkload({ codeAnswers, cachedAnswers, ordinaryInitialCalls, longInitialCalls, retryCalls, fallbackCalls, ocrImages, rates }) {
  const counts = { ordinaryInitialCalls, longInitialCalls, retryCalls, fallbackCalls, ocrImages };
  if (![codeAnswers, cachedAnswers, ...Object.values(counts)].every(x => Number.isSafeInteger(x) && x >= 0) || !rates || typeof rates !== 'object') {
    throw new Error('Workload counts must be nonnegative whole numbers');
  }
  let knownSubtotalDollars = 0;
  const components = Object.entries(counts).map(([kind, count]) => {
    const rate = rates[kind];
    if (rate !== null && !finite(rate)) throw new Error(`Rate for ${kind} must be nonnegative or null`);
    // No attempts incur zero cost even if the rate for hypothetical attempts is unknown.
    const costDollars = count === 0 ? 0 : rate === null ? null : count * rate;
    if (costDollars !== null) {
      knownSubtotalDollars += costDollars;
      if (!Number.isFinite(costDollars) || !Number.isFinite(knownSubtotalDollars)) throw new Error('Workload cost overflow');
    }
    return { kind, count, rateDollars: rate, costDollars };
  });
  const incomplete = components.some(row => row.costDollars === null);
  if (!Number.isSafeInteger(ordinaryInitialCalls + longInitialCalls + retryCalls + fallbackCalls) ||
      !Number.isSafeInteger(codeAnswers + cachedAnswers + ordinaryInitialCalls + longInitialCalls)) throw new Error('Workload count overflow');
  return { codeAnswers, cachedAnswers, components, knownSubtotalDollars,
    totalDollars: incomplete ? null : knownSubtotalDollars,
    initialQuestionsWithModel: ordinaryInitialCalls + longInitialCalls,
    modelCalls: ordinaryInitialCalls + longInitialCalls + retryCalls + fallbackCalls };
}

/** A sensitivity, not Stripe's settlement or a charge calculation. All dollar values are USD;
 * cardRate is a fraction of price and markup is a fraction of provider cost. Assumes full
 * redemption. Null fee inputs keep the margin unknown, not zero. */
export function evaluatePackEconomics({ priceDollars, creditCount, markup, cardRate, cardFixedDollars }) {
  if (!finite(priceDollars) || priceDollars === 0 || !Number.isSafeInteger(creditCount) || creditCount < 0 || !finite(markup) ||
      (cardRate !== null && (!finite(cardRate) || cardRate > 1)) ||
      (cardFixedDollars !== null && !finite(cardFixedDollars))) throw new Error('Invalid pack inputs');
  const providerDollars = creditCount / 1000 / (1 + markup);
  const cardFeeDollars = cardRate === null || cardFixedDollars === null ? null : priceDollars * cardRate + cardFixedDollars;
  const marginDollars = cardFeeDollars === null ? null : priceDollars - providerDollars - cardFeeDollars;
  const marginPercent = marginDollars === null ? null : (marginDollars / priceDollars) * 100;
  if (![providerDollars, cardFeeDollars, marginDollars, marginPercent].every(x => x === null || Number.isFinite(x))) throw new Error('Pack calculation overflow');
  return { providerDollars, cardFeeDollars, marginDollars, marginPercent };
}

export function evaluateScenario({ tiers, aiDollarsPerTurn, otherDirectDollars, subscriptionFeesDollars, paymentExposureDollars }) {
  if ((aiDollarsPerTurn !== null && !finite(aiDollarsPerTurn)) || !Array.isArray(tiers) || tiers.length !== plans.length) throw new Error('Invalid scenario');
  for (const cost of [otherDirectDollars, subscriptionFeesDollars, paymentExposureDollars]) {
    if (cost !== null && !finite(cost)) throw new Error('Unknown costs must be null, otherwise nonnegative');
  }
  const seen = new Set();
  let revenue = 0, knownAiCost = 0, unknownAi = false, totalSeats = 0, totalWorkspaces = 0, totalSubscriptions = 0;
  const byPlan = tiers.map(tier => {
    const { plan, workspaces, activeSeatsPerWorkspace, modelTurnsPerWorkspace, subscriptionDollars, creditsPerWorkspace, creditMarkup } = tier;
    if (!plans.includes(plan) || seen.has(plan) || !Number.isSafeInteger(workspaces) || workspaces < 0 ||
      ![activeSeatsPerWorkspace, modelTurnsPerWorkspace, subscriptionDollars, creditsPerWorkspace, creditMarkup].every(finite)) throw new Error('Invalid plan inputs');
    seen.add(plan);
    // Explicit shared-subscription scenarios must supply both fields together. Legacy callers
    // otherwise retain the documented one-workspace-per-subscription illustration.
    const sharedScope = tier.subscriptions !== undefined || tier.creditsPerSubscription !== undefined;
    if (sharedScope && (!Number.isSafeInteger(tier.subscriptions) || tier.subscriptions < 0 || !finite(tier.creditsPerSubscription))) {
      throw new Error('Subscription count and credits per subscription are both required');
    }
    const subscriptions = sharedScope ? tier.subscriptions : workspaces;
    const creditsPerSubscription = sharedScope ? tier.creditsPerSubscription : creditsPerWorkspace;
    // Optional plan-specific cost can be produced by evaluateWorkload (long calls, retries,
    // fallback and OCR). Undefined means use the common per-turn rate; null means unknown.
    const override = tier.aiDollarsPerWorkspace;
    if (override !== undefined && override !== null && !finite(override)) throw new Error('Invalid plan workload cost');
    const perWorkspace = override !== undefined ? override : modelTurnsPerWorkspace === 0 ? 0 : aiDollarsPerTurn === null ? null : modelTurnsPerWorkspace * aiDollarsPerTurn;
    if (perWorkspace !== null && !finite(perWorkspace)) throw new Error('Scenario value overflow');
    const seats = workspaces * activeSeatsPerWorkspace;
    const cost = workspaces === 0 ? 0 : perWorkspace === null ? null : workspaces * perWorkspace;
    const gross = subscriptions * subscriptionDollars;
    // An illustrative redemption of the entire credit allowance at the given markup. It is not a hard
    // provider cost cap, a forecast of actual redemption, or an additional cost to add to actual turns.
    const estimatedFullCreditRedemption = subscriptions * creditsPerSubscription / 1000 / (1 + creditMarkup);
    if (![seats, gross, estimatedFullCreditRedemption].every(finite) || (cost !== null && !finite(cost))) throw new Error('Scenario value overflow');
    revenue += gross;
    if (cost === null) unknownAi = true; else knownAiCost += cost;
    totalSeats += seats; totalWorkspaces += workspaces; totalSubscriptions += subscriptions;
    if (![revenue, knownAiCost, totalSeats].every(finite) || !Number.isSafeInteger(totalWorkspaces) || !Number.isSafeInteger(totalSubscriptions)) throw new Error('Scenario total overflow');
    return { plan, workspaces, subscriptions, activeSeats: seats, grossSubscriptionDollars: gross, aiDollars: cost,
      aiDollarsPerWorkspace: workspaces && cost !== null ? cost / workspaces : null,
      aiDollarsPerActiveSeat: seats && cost !== null ? cost / seats : null, estimatedFullCreditRedemptionDollars: estimatedFullCreditRedemption };
  });
  const aiCost = unknownAi ? null : knownAiCost;
  const ordinaryCostsKnown = aiCost !== null && otherDirectDollars !== null && subscriptionFeesDollars !== null;
  const ordinaryDirectCost = ordinaryCostsKnown ? aiCost + otherDirectDollars + subscriptionFeesDollars : null;
  const ordinaryDirectMargin = ordinaryDirectCost === null ? null : revenue - ordinaryDirectCost;
  const ordinaryDirectMarginPercent = ordinaryDirectMargin === null || revenue === 0 ? null : ordinaryDirectMargin / revenue * 100;
  if ((ordinaryDirectCost !== null && !Number.isFinite(ordinaryDirectCost)) ||
      (ordinaryDirectMargin !== null && !Number.isFinite(ordinaryDirectMargin)) ||
      (ordinaryDirectMarginPercent !== null && !Number.isFinite(ordinaryDirectMarginPercent))) throw new Error('Scenario margin overflow');
  return { byPlan, totals: { workspaces: totalWorkspaces, subscriptions: totalSubscriptions, activeSeats: totalSeats, grossSubscriptionDollars: revenue,
    aiDollars: aiCost, knownAiSubtotalDollars: knownAiCost, ordinaryDirectCostDollars: ordinaryDirectCost, ordinaryDirectMarginDollars: ordinaryDirectMargin,
    ordinaryDirectMarginPercent,
    // CR-D1's payment economics are separate: never silently count unknown exposure as zero.
    paymentExposureDollars } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length > 3 || (process.argv.length === 3 && process.argv[2] !== '--shared-example')) throw new Error('Only --shared-example is supported');
  // Illustrative only. Default: one book per subscription; shared example: two books per paid
  // subscription, one per free subscription. Both have four free subscriptions per paid one.
  const sharedExample = process.argv[2] === '--shared-example';
  const rates = { free: 0, growth: 29, pro: 99, enterprise: 299 };
  const credits = { free: 250, growth: 5000, pro: 25000, enterprise: 125000 };
  const seats = { free: 1, growth: 2, pro: 5, enterprise: 10 };
  for (const paying of [10, 100, 1000]) for (const turns of [25, 200, 1000]) {
    const counts = { free: 4 * paying, growth: paying * 0.6, pro: paying * 0.3, enterprise: paying * 0.1 };
    const result = evaluateScenario({ aiDollarsPerTurn: 0.175 / 104, otherDirectDollars: null, subscriptionFeesDollars: null, paymentExposureDollars: null,
      tiers: plans.map(plan => ({ plan, workspaces: counts[plan] * (sharedExample && plan !== 'free' ? 2 : 1), activeSeatsPerWorkspace: seats[plan], modelTurnsPerWorkspace: turns,
        subscriptionDollars: rates[plan], creditsPerWorkspace: credits[plan], creditMarkup: 0.2,
        ...(sharedExample ? { subscriptions: counts[plan], creditsPerSubscription: credits[plan] } : {}) })) });
    console.log(JSON.stringify({ paying, scope: sharedExample ? 'shared-subscription-illustration' : 'one-workspace-per-subscription-illustration', illustrativeTurnsPerWorkspace: turns, ...result }));
  }
}
