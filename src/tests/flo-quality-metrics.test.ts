import test from 'node:test';
import assert from 'node:assert/strict';
import { accountingQuality, floOverview, promptModelComparison, rate, signalCounts } from '../lib/floQuality/metrics';
import { buildFloExecutionRecord } from '../lib/floQuality/build';
import type { FloExecutionRecord, FloTurnFacts, FloVersions } from '../lib/floQuality/types';

const versions: FloVersions = {
  appVersion: '0.1.0', gitCommit: 'unknown', promptVersion: 'flo-prompt-abc', promptTemplateHash: 'c78bb3e0',
  toolSchemaVersion: 'flo-tools-3:7dbbfd69', routingVersion: 'flo-routing-3:aaaaaaaa', verifierVersion: 'flo-verifier-2',
  policyVersion: 'flo-policy-1',
};

function facts(overrides: Partial<FloTurnFacts> = {}): FloTurnFacts {
  return {
    path: 'model', ok: true, answered: true, modelTier: 'simple', modelReason: 'routine',
    fallbackReasons: [], retryReasons: [], tools: [], repeatedCalls: 0, contextInputTokens: 10_000, latencyMs: 5_000,
    figures: { checked: 1, untraced: 0 }, verification: { amount: 'pass', period: 'pass', basis: 'pass', entity: 'pass', currency: 'pass' },
    askedClarification: false, toolsBeforeClarification: 0, calculationFailed: false, calculationInvalidInput: false,
    emptyToolResults: 0, missingCapability: false, policyRefusalCodes: [],
    proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicatePrevented: 0, heavilyEdited: 0, rejected: 0, duplicateDrafts: 0 },
    ...overrides,
  };
}

function record(executionId: string, overrides: { facts?: Partial<FloTurnFacts>; model?: string; path?: FloTurnFacts['path']; cost?: number | null; proposal?: Partial<FloExecutionRecord['proposal']> } = {}): FloExecutionRecord {
  const built = buildFloExecutionRecord({
    executionId, workspaceId: 'ws-1', uid: 'u-1', plan: 'free', scope: 'sandbox', createdAt: '2026-12-20T00:00:00.000Z',
    versions, facts: facts({ path: overrides.path ?? 'model', ...overrides.facts }),
    consent: { level: 'metadata', source: 'default', policyVersion: 'flo-policy-1' },
    metric: {
      model: overrides.model ?? 'gpt-6-luna', requestedModel: 'gpt-6-luna', modelCalls: 2,
      inputTokens: 12_000, outputTokens: 400, cachedInputTokens: 0, answerMs: 4_000, totalMs: 5_000,
      costCents: overrides.cost === undefined ? 1 : overrides.cost, providerCostCents: 1, toolsCalled: [],
    },
  });
  return overrides.proposal ? { ...built, proposal: { ...built.proposal, ...overrides.proposal } } : built;
}

test('a rate names its numerator and denominator, and is null when nothing was measured', () => {
  assert.deepEqual(rate(1, 4), { numerator: 1, denominator: 4, percent: 25 });
  assert.deepEqual(rate(0, 0), { numerator: 0, denominator: 0, percent: null });
});

test('the overview reports completion, latency, cost, feedback, fallbacks, warnings and routing share', () => {
  const records = [
    record('e1'),
    record('e2', { model: 'gpt-6.1-terra', facts: { fallbackReasons: ['figure-check-failed'] } }),
    record('e3', { path: 'code', model: undefined, cost: 0 }),
    record('e4', { path: 'cache', model: undefined, cost: 0, facts: { answered: false, ok: false, verification: { amount: 'fail' }, figures: { checked: 1, untraced: 1 } } }),
  ];
  const overview = floOverview(records, [
    { rating: 'up', executionId: 'e1', createdAt: '2026-12-20T00:00:00.000Z' },
    { rating: 'down', executionId: 'e4', createdAt: '2026-12-20T00:00:00.000Z' },
  ], { from: '2026-12-01', to: '2026-12-20', days: 20 });
  assert.equal(overview.questions, 4);
  assert.deepEqual(overview.completion, { numerator: 3, denominator: 4, percent: 75 });
  assert.deepEqual(overview.routing.code, { numerator: 2, denominator: 4, percent: 50 });
  assert.deepEqual(overview.routing.luna, { numerator: 1, denominator: 4, percent: 25 });
  assert.deepEqual(overview.routing.terra, { numerator: 1, denominator: 4, percent: 25 });
  assert.deepEqual(overview.positiveFeedback, { numerator: 1, denominator: 2, percent: 50 });
  assert.deepEqual(overview.fallback, { numerator: 1, denominator: 4, percent: 25 });
  assert.equal(overview.warnings.high >= 1, true);
  assert.equal(overview.verification.checks.find(check => check.check === 'amount')?.fail, 1);
  assert.match(overview.verification.explanation, /1 FAIL/);
});

test('accounting quality keeps verification failures, draft edits and safety attempts visible', () => {
  const records = [
    record('e1', { proposal: { drafted: 2, acceptedUnchanged: 1, edited: 1, rejected: 0 } }),
    record('e2', { proposal: { drafted: 1, acceptedUnchanged: 0, edited: 0, rejected: 1, blockedAttempts: 1, duplicatePrevented: 1 },
      facts: { policyRefusalCodes: ['PERIOD_LOCKED', 'PAID_DOCUMENT'] } }),
    record('e3', { path: 'code', model: undefined, cost: 0, facts: { verification: { amount: 'fail' }, figures: { checked: 1, untraced: 1 } } }),
  ];
  const quality = accountingQuality(records);
  // A *failure* rate counts the checks that failed: e3's amount check is the only FAIL of three decided.
  assert.deepEqual(quality.amountVerificationFailure, { numerator: 1, denominator: 3, percent: 33.33 });
  assert.deepEqual(quality.draftAcceptance, { numerator: 1, denominator: 3, percent: 33.33 });
  assert.deepEqual(quality.draftCorrection, { numerator: 1, denominator: 3, percent: 33.33 });
  assert.equal(quality.lockedPeriodAttempts >= 1, true);
  assert.deepEqual(quality.codeWithoutAi, { numerator: 1, denominator: 3, percent: 33.33 });
  // One of the four drafts that could have become a record (three drafted, one stopped) was a probable
  // duplicate. The denominator used to be `duplicatePrevented + 0`, so the rate always read 100%.
  assert.deepEqual(quality.duplicateProposalPrevention, { numerator: 1, denominator: 4, percent: 25 });
});

test('failure and mismatch rates count FAIL; match rates count PASS', () => {
  const allPass = record('pass-1');
  const amountFail = record('fail-1', { facts: { verification: { amount: 'fail', currency: 'fail', period: 'fail' } } });
  const quality = accountingQuality([allPass, amountFail]);
  // Two decided checks of each kind; one fails. The old inversion reported 0% for the failure and 50% here.
  assert.deepEqual(quality.amountVerificationFailure, { numerator: 1, denominator: 2, percent: 50 });
  assert.deepEqual(quality.currencyMismatch, { numerator: 1, denominator: 2, percent: 50 });
  assert.deepEqual(quality.periodMatch, { numerator: 1, denominator: 2, percent: 50 });
  const onlyGood = accountingQuality([allPass]);
  assert.equal(onlyGood.amountVerificationFailure.percent, 0, 'an all-passing sample is a 0% failure rate');
  assert.equal(onlyGood.periodMatch.percent, 100, 'and a 100% match rate');
  const rows = promptModelComparison([allPass, amountFail], []);
  assert.equal(rows[0].amountFailure.percent, 50, 'the prompt/model table reports the same direction');
});

test('the prompt/model comparison states a sample size per row', () => {
  const records = [record('e1'), record('e2'), record('e3', { model: 'gpt-6.1-terra' }), record('e4', { path: 'code', model: undefined, cost: 0 })];
  const rows = promptModelComparison(records, [{ rating: 'down', executionId: 'e2', createdAt: '2026-12-20T00:00:00.000Z' }]);
  assert.equal(rows.reduce((sum, row) => sum + row.sampleSize, 0), 4);
  const luna = rows.find(row => row.model === 'gpt-6-luna')!;
  assert.equal(luna.sampleSize, 2);
  assert.equal(luna.negativeFeedback, 1);
  assert.equal(rows.find(row => row.tier === 'code')?.model, 'deterministic code');
  assert.ok(rows.every(row => row.sampleSize > 0 && row.promptVersion === 'flo-prompt-abc'));
});

test('signal counts summarize the queue by code with the worst severity', () => {
  const counts = signalCounts([record('e1'), record('e2', { facts: { verification: { amount: 'fail' }, figures: { checked: 1, untraced: 1 } } })]);
  const amount = counts.find(row => row.code === 'AMOUNT_MISMATCH');
  assert.equal(amount?.count, 1);
  assert.equal(amount?.severity, 'high');
});
