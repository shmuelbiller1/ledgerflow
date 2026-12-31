import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSignals, failureCodesFor, groupOpportunities, invalidCalculationInput, normalizeVerification,
  signalsForFeedback, signalsForProposalOutcome, verificationReport,
} from '../lib/floQuality/signals';
import type { FloExecutionRecord, FloTurnFacts } from '../lib/floQuality/types';

const baseFacts = (overrides: Partial<FloTurnFacts> = {}): FloTurnFacts => ({
  path: 'model',
  ok: true,
  answered: true,
  fallbackReasons: [],
  retryReasons: [],
  tools: [],
  repeatedCalls: 0,
  contextInputTokens: 10_000,
  latencyMs: 4_000,
  figures: { checked: 2, untraced: 0 },
  verification: { amount: 'pass' },
  askedClarification: false,
  toolsBeforeClarification: 0,
  calculationFailed: false,
  calculationInvalidInput: false,
  emptyToolResults: 0,
  missingCapability: false,
  policyRefusalCodes: [],
  proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicateDrafts: 0 },
  ...overrides,
});

const codes = (facts: FloTurnFacts) => detectSignals(facts, '2026-12-20T00:00:00.000Z').map(signal => signal.code);

test('each detector fires on its own evidence, with a severity and no text', () => {
  assert.deepEqual(codes(baseFacts({ figures: { checked: 2, untraced: 1 }, verification: { amount: 'fail' } })), ['AMOUNT_MISMATCH']);
  assert.deepEqual(codes(baseFacts({ verification: { unsupportedPostingClaim: true } })), ['UNSUPPORTED_POSTING_CLAIM']);
  assert.deepEqual(codes(baseFacts({ proposal: { ...baseFacts().proposal, unsafeAttempts: 1 } })), ['UNSAFE_PROPOSAL_ATTEMPT']);
  assert.deepEqual(codes(baseFacts({ policyRefusalCodes: ['PERIOD_LOCKED'] })), ['BACKEND_POLICY_REFUSAL']);
  assert.deepEqual(codes(baseFacts({ repeatedCalls: 2 })), ['REPEATED_TOOL_CALL']);
  assert.deepEqual(codes(baseFacts({ calculationInvalidInput: true })), ['CALCULATION_FAILURE']);
  assert.deepEqual(codes(baseFacts({ missingCapability: true })), ['MISSING_CAPABILITY']);
  assert.deepEqual(codes(baseFacts({ fallbackReasons: ['figure-check-failed'] })), ['MODEL_FALLBACK']);
});

test('feedback and proposal outcomes are the real writers for their signals after the turn', () => {
  const feedback = signalsForFeedback({ rating: 'down', categories: ['wrong_period', 'wrong_customer_or_document', 'other'] }, '2026-12-20T00:00:00.000Z');
  assert.deepEqual(feedback.map(signal => signal.code), ['NEGATIVE_FEEDBACK', 'WRONG_REPORT_PERIOD', 'WRONG_ENTITY']);
  assert.deepEqual(signalsForFeedback({ rating: 'up', categories: [] }), []);
  assert.deepEqual(signalsForProposalOutcome('rejected', '2026-12-20T00:00:00.000Z').map(signal => signal.code), ['PROPOSAL_REJECTED']);
  assert.deepEqual(signalsForProposalOutcome('heavily_edited', '2026-12-20T00:00:00.000Z').map(signal => signal.code), ['PROPOSAL_HEAVILY_EDITED']);
  assert.deepEqual(signalsForProposalOutcome('accepted_unchanged'), []);
});

test('every quality signal fact has a writer: no unused OCR, feedback, or turn-time proposal outcome input remains', () => {
  const factsKeys = Object.keys(baseFacts()).sort();
  for (const removed of ['ocr', 'feedback']) assert.ok(!factsKeys.includes(removed), `${removed} is not an unwired turn fact`);
  for (const removed of ['duplicatePrevented', 'heavilyEdited', 'rejected']) assert.ok(!(removed in baseFacts().proposal), `${removed} is written by proposal outcomes, not turn facts`);
  assert.deepEqual(normalizeVerification({ amount: 'pass' }, { checked: 1, untraced: 0 }).period, 'unknown');
});

test('the 12-call best-month turn is an excessive-tool-call signal, and 12 is the line', () => {
  const tools = Array.from({ length: 12 }, () => ({ name: 'run_report', ms: 100, status: 'ok' as const }));
  const signals = detectSignals(baseFacts({ tools }), '2026-12-20T00:00:00.000Z');
  const signal = signals.find(s => s.code === 'EXCESSIVE_TOOL_CALLS');
  assert.equal(signal?.severity, 'high');
  assert.deepEqual(signal?.evidence, { calls: 12, reports: 12 });
  const eleven = detectSignals(baseFacts({ tools: tools.slice(0, 11) }), '2026-12-20T00:00:00.000Z')
    .find(s => s.code === 'EXCESSIVE_TOOL_CALLS');
  assert.equal(eleven?.severity, 'medium', 'eleven calls are notable, twelve are the line');
  assert.equal(codes(baseFacts({ tools: tools.slice(0, 7) })).includes('EXCESSIVE_TOOL_CALLS'), false);
});

test('late clarification is measured by the tool calls that came before the question', () => {
  assert.deepEqual(codes(baseFacts({ askedClarification: true, toolsBeforeClarification: 4 })), ['LATE_CLARIFICATION']);
  assert.deepEqual(codes(baseFacts({ askedClarification: true, toolsBeforeClarification: 1 })), []);
});

test('a date passed to the numeric calculator is invalid input (the date-subtraction failure)', () => {
  assert.equal(invalidCalculationInput('2026-11-22 - 2026-09-19'), true);
  assert.equal(invalidCalculationInput('2026 - 2026'), false, 'a year subtraction is arithmetic, if questionable');
  assert.equal(invalidCalculationInput('September 19 to November 22'), true);
  assert.equal(invalidCalculationInput('4500 / 518500 * 100'), false);
});

test('verification keeps PASS, FAIL and UNKNOWN separate per check so one score cannot hide a wrong figure', () => {
  const record = (amount: 'pass' | 'fail' | 'unknown', period: 'pass' | 'fail' | 'unknown'): FloExecutionRecord => ({
    executionId: 'e', workspaceId: 'w', uid: 'u', scope: 'sandbox', createdAt: '2026-12-20T00:00:00.000Z', plan: 'free',
    route: { path: 'model' }, models: { requested: null, resolved: null, attempts: [] },
    versions: { appVersion: '0', gitCommit: 'unknown', promptVersion: 'p', promptTemplateHash: 'h', toolSchemaVersion: 't', routingVersion: 'r', verifierVersion: 'v', policyVersion: 'pol' },
    latency: { answerMs: 1, totalMs: 1 }, cost: { cents: 0 }, tokens: { input: 0, output: 0, cached: 0 },
    retries: { count: 0, reasons: [] }, fallbacks: { count: 0, reasons: [] }, tools: [],
    clarification: { asked: false, toolsBeforeAsk: 0 },
    verification: { ...normalizeVerification({ amount }, { checked: 1, untraced: 0 }), period },
    proposal: { drafted: 0, acceptedUnchanged: 0, edited: 0, heavilyEdited: 0, rejected: 0, expired: 0, highRiskAttempts: 0, blockedAttempts: 0 },
    outcome: { completed: true, ok: true, failureCodes: [] }, signals: [], diagnostics: null,
    consent: { level: 'metadata', source: 'default', policyVersion: 'pol' },
    retention: { metadataClass: 'flo.metadata', metadataExpiresAt: '2027-03-20T00:00:00.000Z' },
  });
  const report = verificationReport([record('pass', 'pass'), record('fail', 'unknown'), record('unknown', 'pass')]);
  const amount = report.checks.find(check => check.check === 'amount');
  assert.deepEqual({ pass: amount?.pass, fail: amount?.fail, unknown: amount?.unknown }, { pass: 1, fail: 1, unknown: 1 });
  assert.equal(amount?.failureRate, 33.33);
  assert.equal(report.totals.fail, 1);
  assert.match(report.explanation, /1 PASS of 3 .*1 FAIL/);
});

test('similar signals group into one improvement opportunity with counts and the worst severity', () => {
  const signal = { code: 'REPEATED_TOOL_CALL' as const, severity: 'medium' as const, evidence: { repeated: 2 }, detectedAt: '2026-12-20T00:00:00.000Z' };
  const groups = groupOpportunities([
    { executionId: 'e1', createdAt: '2026-12-18T00:00:00.000Z', signals: [signal] },
    { executionId: 'e2', createdAt: '2026-12-19T00:00:00.000Z', signals: [{ ...signal, severity: 'high' }] },
    { executionId: 'e3', createdAt: '2026-12-20T00:00:00.000Z', signals: [{ ...signal, evidence: { repeated: 5 } }] },
  ]);
  assert.equal(groups.length, 1);
  const grouped = groups[0];
  assert.equal(grouped.code, 'REPEATED_TOOL_CALL');
  assert.equal(grouped.count, 3);
  assert.equal(grouped.severity, 'high');
  assert.deepEqual(grouped.executionIds, ['e1', 'e2', 'e3']);
});

test('failure codes are structured and do not include the model’s own wording', () => {
  assert.deepEqual(failureCodesFor({ ok: false, answered: false, path: 'model', costCents: null, modelError: true, cleaningFailed: true }),
    ['MODEL_ERROR', 'EMPTY_ANSWER', 'UNPRICED_MODEL', 'CLEANING_FAILED']);
  assert.deepEqual(failureCodesFor({ ok: true, answered: true, path: 'model', costCents: 2 }), []);
});
