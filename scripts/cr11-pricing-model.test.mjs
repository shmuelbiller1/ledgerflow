import test from 'node:test';
import assert from 'node:assert/strict';
import { collectEvidence, buildModel, renderReport, summarizeRun } from './cr11-pricing-model.mjs';

test('saved evidence reconciles with issue #1423 and flags the latest-run difference', () => {
  const evidence = collectEvidence();
  assert.equal(evidence.lunaOnly.passed, 103);
  assert.equal(evidence.lunaOnly.turns, 104);
  assert.ok(Math.abs(evidence.lunaOnly.billedDollars - 0.175074) < 1e-9);
  assert.equal(evidence.routed.passed, 99);
  assert.equal(evidence.routed.turns, 104);
  assert.ok(Math.abs(evidence.routed.billedDollars - 0.475996) < 1e-9);
  assert.equal(evidence.latest.passed, 101);
  assert.equal(evidence.latest.turns, 104);
  assert.ok(Math.abs(evidence.latest.billedDollars - 0.197554) < 1e-9);
  assert.equal(evidence.earlierLuna208.correct, 199);
  assert.equal(evidence.earlierLuna208.total, 208);
  assert.ok(Math.abs(evidence.earlierLuna208.billedCents - 26.51) < 1e-9);
  assert.equal(evidence.ocr.images, 20);
  assert.equal(evidence.ocr.allFiveRight, 12);
  assert.ok(Math.abs(evidence.ocr.billedCents - 0.62) < 1e-9);
  assert.equal(evidence.archivePresent, false);
});

test('summarizer rejects missing or malformed run data instead of inventing numbers', () => {
  const summary = summarizeRun('sample', { turns: [
    { configuration: 'gpt-6-luna', model: 'gpt-6-luna', tier: 'single', reason: 'single-model', pass: true, billedCents: 12.5 },
    { configuration: 'gpt-6-luna', model: 'gpt-6-luna', tier: 'single', reason: 'single-model', pass: false, billedCents: 7.5 },
  ] });
  assert.equal(summary.length, 1);
  assert.equal(summary[0].turns, 2);
  assert.equal(summary[0].passed, 1);
  assert.equal(summary[0].billedCents, 20);
  assert.equal(summary[0].perTurnDollars, 0.1);
});

test('model keeps unknown non-AI cost and payment exposure as null and shows worked AI sensitivity', () => {
  const evidence = collectEvidence();
  const model = buildModel(evidence);
  const turn = evidence.lunaOnly.billedDollars / evidence.lunaOnly.turns;
  assert.ok(Math.abs(model.assumptions.lunaTurnDollars - turn) < 1e-12);
  const low = model.perPlanTurnCost.find(r => r.plan === 'growth');
  assert.ok(Math.abs(low.perWorkspace[200] - 200 * turn) < 1e-12);
  assert.ok(Math.abs(low.perActiveSeat[200] - 200 * turn / 2) < 1e-12);
  assert.ok(Math.abs(low.fullCreditRedemptionCostDollars - 5000 / 1000 / 1.2) < 1e-12);
  const shared = model.scenarios.find(s => s.paying === 10 && s.turns === 25).result;
  assert.equal(shared.totals.workspaces, 50);
  assert.equal(shared.totals.grossSubscriptionDollars, 770);
  assert.equal(shared.totals.ordinaryDirectCostDollars, null);
  assert.equal(shared.totals.ordinaryDirectMarginDollars, null);
  assert.equal(shared.totals.paymentExposureDollars, null);
  assert.ok(Math.abs(shared.totals.aiDollars - 50 * 25 * turn) < 1e-9);
  assert.equal(model.workloadExample.totalDollars, null, 'missing long-call rate keeps the total unknown');
  assert.ok(model.workloadExample.knownSubtotalDollars > 0);
});

test('report states evidence limits, suggested ranges and no approved price change', () => {
  const report = renderReport();
  assert.match(report, /101\/104 correct/);
  assert.match(report, /103\/104 correct/);
  assert.match(report, /not a production invoice/);
  assert.match(report, /unknown \(null\)/);
  assert.match(report, /suggestions for the owner to test/);
  assert.match(report, /\$29–\$49/);
  assert.match(report, /Do not publish them as a rate card/);
  assert.match(report, /no production workload limit is justified yet/i);
  assert.match(report, /CR-D1/);
});

test('report keeps provider/hosted costs null and cites the 21 Dec CR10 measurements', () => {
  const report = renderReport();
  assert.match(report, /Saved provider-cost unknowns/);
  assert.match(report, /AI provider invoices \(OpenAI \/ Google \/ Anthropic account billing\) \| unknown \(null\)/);
  assert.match(report, /Hosted database \/ compute \/ storage/);
  assert.match(report, /Actual production usage and paid mix \| unknown \(null\)/);
  assert.match(report, /21 Dec 2026 CR10 run/);
  assert.match(report, /4,010 ms single; 4,585 ms wall/);
  assert.match(report, /4,220 ms single request/);
  assert.match(report, /527 ms primary pivot/);
  assert.match(report, /history|not a cost-based conclusion/i);
});
