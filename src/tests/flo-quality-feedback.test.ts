import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFeedbackReport, contentSharingDecision, DEFAULT_SHARE, effectiveShareOptions, FEEDBACK_CATEGORIES,
  feedbackPreview, feedbackProblems, feedbackReference, sharingExplanation,
} from '../lib/floQuality/feedback';
import { diagnosticsDecision, executionRetention, FLO_RETENTION, FLO_TRAINING_POLICY, RETENTION_NOTICE, supportContentExpiresAt } from '../lib/floQuality/retention';

const cleaned = {
  questionAndAnswer: 'Question: [CUSTOMER_1] owes [AMOUNT_1]\nAnswer: Yes, [AMOUNT_1].',
  previousMessages: 'Person: [CUSTOMER_1]\nFlo: [AMOUNT_1]',
  selectedAccountingDetails: 'period: [DATE_1]',
  diagnostics: 'model=gpt-6-luna; checks amount=PASS',
};

test('the eleven accounting categories are the dialog’s list, in both languages', () => {
  assert.equal(FEEDBACK_CATEGORIES.length, 11);
  assert.deepEqual(FEEDBACK_CATEGORIES.map(c => c.id), [
    'incorrect_financial_info', 'misunderstood_question', 'wrong_customer_or_document', 'wrong_period',
    'missing_info', 'wrong_calculation', 'inappropriate_action', 'too_slow', 'unhelpful',
    'language_translation', 'other',
  ]);
  for (const category of FEEDBACK_CATEGORIES) assert.ok(category.he && category.label);
});

test('a bare rating is allowed; only the rating and execution id are required', () => {
  assert.deepEqual(feedbackProblems({ executionId: 'exec-12345678', rating: 'down' }), []);
  assert.deepEqual(feedbackProblems({ executionId: 'exec-12345678', rating: 'up' }), []);
  assert.deepEqual(feedbackProblems({ executionId: 'x', rating: 'down' }).map(problem => problem.field), ['executionId']);
  assert.equal(feedbackProblems({ executionId: 'exec-12345678', rating: 'down', categories: ['not_a_category'] }).length, 1);
  assert.equal(feedbackProblems({ executionId: 'exec-12345678', rating: 'down', note: 'x'.repeat(2001) }).length, 1);
});

test('a workspace policy or role that cannot disclose books externally cannot tick content boxes', () => {
  assert.deepEqual(contentSharingDecision('owner', 'members'), { allowed: true, reason: 'allowed', policy: 'members' });
  assert.equal(contentSharingDecision('viewer', 'members').allowed, false);
  assert.equal(contentSharingDecision('bookkeeper', 'managers').reason, 'managers-only');
  assert.equal(contentSharingDecision('accountant', 'managers').allowed, true);
  assert.equal(contentSharingDecision('owner', 'off').reason, 'policy-off');
  const restricted = effectiveShareOptions({ ...DEFAULT_SHARE, questionAndAnswer: true, previousMessages: true }, contentSharingDecision('bookkeeper', 'managers'));
  assert.deepEqual(restricted, { ...DEFAULT_SHARE, questionAndAnswer: false, previousMessages: false });
  assert.match(sharingExplanation(contentSharingDecision('viewer'), 'he'), /התפקיד/);
});

test('the preview shows exactly what is sent and what is not, with the cleaned text', () => {
  const preview = feedbackPreview({
    language: 'en', rating: 'down', categories: ['wrong_period'], hasNote: true,
    share: { ...DEFAULT_SHARE, questionAndAnswer: true },
    decision: contentSharingDecision('owner'), cleaned,
  });
  const byLabel = Object.fromEntries(preview.items.map(item => [item.label, item]));
  assert.equal(byLabel['Technical details'].included, true);
  assert.equal(byLabel['Your question and Flo’s answer'].included, true);
  assert.equal(byLabel['Earlier messages'].included, false);
  assert.equal(byLabel['Accounting details'].included, false);
  assert.equal(preview.cleanedText, cleaned.questionAndAnswer);
  assert.ok(preview.retention.some(line => /30 days/.test(line)));
  assert.ok(preview.retention.some(line => /never used to train/.test(line)));
  assert.equal(preview.sending, true);
});

test('the report body contains only the ticked content and always names the execution', () => {
  const report = buildFeedbackReport({
    executionId: 'exec-12345678', rating: 'down', categories: ['incorrect_financial_info'],
    note: 'The total looks wrong', share: { ...DEFAULT_SHARE, questionAndAnswer: false }, decision: contentSharingDecision('owner'), cleaned,
  });
  assert.match(report.ticketBody, /Execution: exec-12345678/);
  assert.match(report.ticketBody, /Incorrect financial information/);
  assert.match(report.ticketBody, /The total looks wrong/);
  assert.doesNotMatch(report.ticketBody, /\[CUSTOMER_1\] owes/, 'unticked question and answer must not be sent');
  assert.doesNotMatch(report.ticketBody, /period: \[DATE_1\]/, 'unticked accounting details must not be sent');
  assert.deepEqual(report.shared, { diagnostics: cleaned.diagnostics });

  const shared = buildFeedbackReport({
    executionId: 'exec-12345678', rating: 'down', categories: [], share: { ...DEFAULT_SHARE, questionAndAnswer: true },
    decision: contentSharingDecision('owner'), cleaned,
  });
  assert.match(shared.ticketBody, /\[CUSTOMER_1\] owes \[AMOUNT_1\]/);
  assert.equal(shared.shared.questionAndAnswer, cleaned.questionAndAnswer);
  assert.deepEqual(shared.shared, { diagnostics: cleaned.diagnostics, questionAndAnswer: cleaned.questionAndAnswer });
  assert.match(feedbackReference('feedback-abcd1234ef'), /^ABCD1234$/);
});

test('the support case leaves the model and cost fields out of its diagnostics', () => {
  const report = buildFeedbackReport({
    executionId: 'exec-12345678', rating: 'down', categories: [],
    share: { ...DEFAULT_SHARE, diagnostics: true }, decision: contentSharingDecision('owner'),
    cleaned: { ...cleaned, diagnostics: 'prompt=p1; model=gpt-6-luna; latencyMs=900; costCents=1.2; checks amount=PASS' },
  });
  assert.match(report.ticketBody, /Technical diagnostics:/);
  assert.match(report.ticketBody, /prompt=p1/);
  assert.match(report.ticketBody, /checks amount=PASS/);
  assert.doesNotMatch(report.ticketBody, /costCents|model=/);
});

test('D1/D2 retention: free is cleaned by default, paid only on report or opt-in, and both can opt out', () => {
  assert.equal(diagnosticsDecision({ plan: 'free', trigger: 'turn' }).level, 'cleaned');
  assert.equal(diagnosticsDecision({ plan: 'paid', trigger: 'turn' }).level, 'metadata');
  assert.equal(diagnosticsDecision({ plan: 'paid', trigger: 'report' }).level, 'cleaned');
  assert.equal(diagnosticsDecision({ plan: 'paid', preference: 'on', trigger: 'turn' }).level, 'cleaned');
  assert.equal(diagnosticsDecision({ plan: 'free', preference: 'off', trigger: 'turn' }).level, 'metadata');
  assert.equal(diagnosticsDecision({ plan: 'free', trigger: 'turn', cleaningFailed: true }).level, 'metadata');
  const retention = executionRetention('2026-12-20T00:00:00.000Z', 'cleaned');
  assert.equal(retention.metadataExpiresAt, '2027-03-20T00:00:00.000Z');
  assert.equal(retention.diagnosticsExpiresAt, '2027-01-19T00:00:00.000Z');
  assert.equal(FLO_RETENTION.supportDaysAfterClose, 30);
  assert.equal(supportContentExpiresAt('2026-12-01T00:00:00.000Z'), '2026-12-31T00:00:00.000Z');
});

test('D4: customer content is never used for training, and the notice says so in both languages', () => {
  assert.equal(FLO_TRAINING_POLICY.customerContentUsedForTraining, false);
  assert.equal(FLO_TRAINING_POLICY.cleanedContentUsedForTraining, false);
  assert.match(RETENTION_NOTICE.en.training, /never used to train/);
  assert.match(RETENTION_NOTICE.he.training, /אימון/);
});
