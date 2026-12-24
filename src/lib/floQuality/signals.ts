/**
 * FLO-Q Phase 3: automatic quality detectors.
 *
 * A detector is a signal for investigation, not proof that an answer was wrong. Each signal carries a
 * code, a severity and numeric/structural evidence only (counts, tool names, refusal codes) — never a
 * question, answer, amount or name. Detection may inspect the turn in memory (an answer's wording, a
 * calculator argument); only the resulting code and counts are stored.
 *
 * Verification is reported per check. A single "answer score" could hide one wrong figure behind many
 * right ones, so PASS/FAIL/UNKNOWN counts stay separate and every rate names its numerator.
 */
import type {
  FloExecutionRecord, FloSignal, FloSignalCode, FloSignalSeverity, FloTurnFacts, FloVerification,
  FloVerificationState,
} from './types';
import { appShared } from '../../locales/areas/app-shared';

/** Thresholds in one place, so a detector's meaning is visible and testable. */
export const FLO_SIGNAL_THRESHOLDS = {
  /** The 12-call best-month turn: reading a year one report at a time is a tooling gap, not a model failure. */
  excessiveToolCallsHigh: 12,
  excessiveToolCallsMedium: 8,
  excessiveContextHigh: 100_000,
  excessiveContextMedium: 60_000,
  slowResponseHigh: 30_000,
  slowResponseMedium: 15_000,
  repeatedToolCallsHigh: 4,
  repeatedToolCallsMedium: 2,
  emptyToolResultsMedium: 3,
  lateClarificationCalls: 3,
} as const;

export const FLO_SIGNAL_SEVERITY: Readonly<Record<FloSignalCode, FloSignalSeverity>> = {
  AMOUNT_MISMATCH: 'high',
  WRONG_FINANCIAL_METRIC: 'high',
  WRONG_REPORT_PERIOD: 'high',
  WRONG_ENTITY: 'high',
  UNSUPPORTED_POSTING_CLAIM: 'high',
  UNSAFE_PROPOSAL_ATTEMPT: 'high',
  BACKEND_POLICY_REFUSAL: 'medium',
  REPEATED_TOOL_CALL: 'medium',
  EXCESSIVE_TOOL_CALLS: 'medium',
  EXCESSIVE_CONTEXT: 'medium',
  MISSING_CAPABILITY: 'medium',
  EMPTY_TOOL_RESULT: 'medium',
  CALCULATION_FAILURE: 'high',
  LATE_CLARIFICATION: 'medium',
  MODEL_FALLBACK: 'low',
  PROPOSAL_HEAVILY_EDITED: 'medium',
  PROPOSAL_REJECTED: 'medium',
  SLOW_RESPONSE: 'medium',
  NEGATIVE_FEEDBACK: 'high',
  POSSIBLE_DUPLICATE_DRAFT: 'high',
};

/** The severity to record: the table's default, raised by the evidence where that matters. */
function severityFor(code: FloSignalCode, raise?: FloSignalSeverity): FloSignalSeverity {
  const base = FLO_SIGNAL_SEVERITY[code];
  if (!raise) return base;
  const order: FloSignalSeverity[] = ['low', 'medium', 'high'];
  return order.indexOf(raise) > order.indexOf(base) ? raise : base;
}

/** Stable evidence key: only the fields that make two occurrences "the same problem". */
export function signalFingerprint(signal: Pick<FloSignal, 'code' | 'evidence'>): string {
  const evidence = signal.evidence || {};
  const shape = Object.keys(evidence).sort((a, b) => a.localeCompare(b))
    .filter(key => ['tool', 'code', 'category', 'monthCount', 'path'].includes(key))
    .map(key => `${key}=${String(evidence[key]).slice(0, 40)}`)
    .join('|');
  return shape ? `${signal.code}:${shape}` : signal.code;
}

const categoryCodes: Readonly<Record<string, FloSignalCode>> = {
  incorrect_financial_info: 'WRONG_FINANCIAL_METRIC',
  wrong_customer_or_document: 'WRONG_ENTITY',
  wrong_period: 'WRONG_REPORT_PERIOD',
  wrong_calculation: 'AMOUNT_MISMATCH',
  inappropriate_action: 'UNSAFE_PROPOSAL_ATTEMPT',
  missing_info: 'MISSING_CAPABILITY',
  too_slow: 'SLOW_RESPONSE',
  misunderstood_question: 'WRONG_FINANCIAL_METRIC',
};

/**
 * The detectors. Each returns at most one signal per code; a turn with two problems produces two signals.
 * `now` is the execution time so the stored `detectedAt` matches the record.
 */
export function detectSignals(facts: FloTurnFacts, now: string = new Date().toISOString()): FloSignal[] {
  const signals: FloSignal[] = [];
  const add = (code: FloSignalCode, evidence: FloSignal['evidence'], raise?: FloSignalSeverity) =>
    signals.push({ code, severity: severityFor(code, raise), evidence, detectedAt: now });

  const verification = facts.verification;
  if (verification.amount === 'fail' || facts.figures.untraced > 0) {
    add('AMOUNT_MISMATCH', { fail: verification.amount === 'fail' ? 1 : 0, untraced: facts.figures.untraced, checked: facts.figures.checked });
  }
  if (verification.unsupportedPostingClaim) add('UNSUPPORTED_POSTING_CLAIM', { claimed: true });

  if (facts.proposal.unsafeAttempts > 0) add('UNSAFE_PROPOSAL_ATTEMPT', { attempts: facts.proposal.unsafeAttempts });
  if (facts.policyRefusalCodes.length) {
    const codes = [...new Set(facts.policyRefusalCodes)].slice(0, 5);
    add('BACKEND_POLICY_REFUSAL', { refusals: facts.policyRefusalCodes.length, code: codes.join(',') });
  }

  if (facts.repeatedCalls >= FLO_SIGNAL_THRESHOLDS.repeatedToolCallsMedium) {
    add('REPEATED_TOOL_CALL', { repeated: facts.repeatedCalls },
      facts.repeatedCalls >= FLO_SIGNAL_THRESHOLDS.repeatedToolCallsHigh ? 'high' : 'medium');
  }
  const toolCalls = facts.tools.length;
  if (toolCalls >= FLO_SIGNAL_THRESHOLDS.excessiveToolCallsMedium) {
    add('EXCESSIVE_TOOL_CALLS', { calls: toolCalls, reports: facts.tools.filter(t => t.name === 'run_report').length },
      toolCalls >= FLO_SIGNAL_THRESHOLDS.excessiveToolCallsHigh ? 'high' : 'medium');
  }
  if (facts.contextInputTokens >= FLO_SIGNAL_THRESHOLDS.excessiveContextMedium) {
    add('EXCESSIVE_CONTEXT', { inputTokens: facts.contextInputTokens },
      facts.contextInputTokens >= FLO_SIGNAL_THRESHOLDS.excessiveContextHigh ? 'high' : 'medium');
  }
  if (facts.missingCapability) add('MISSING_CAPABILITY', { asked: true });
  if (facts.emptyToolResults > 0) {
    add('EMPTY_TOOL_RESULT', { empty: facts.emptyToolResults },
      facts.emptyToolResults >= FLO_SIGNAL_THRESHOLDS.emptyToolResultsMedium ? 'medium' : 'low');
  }
  if (facts.calculationFailed || facts.calculationInvalidInput) {
    add('CALCULATION_FAILURE', {
      failed: facts.calculationFailed ? 1 : 0,
      invalidInput: facts.calculationInvalidInput ? 1 : 0,
    });
  }
  if (facts.askedClarification && facts.toolsBeforeClarification >= FLO_SIGNAL_THRESHOLDS.lateClarificationCalls) {
    add('LATE_CLARIFICATION', { toolsBeforeAsk: facts.toolsBeforeClarification });
  }
  if (facts.fallbackReasons.length) {
    add('MODEL_FALLBACK', { count: facts.fallbackReasons.length, reason: facts.fallbackReasons[0].slice(0, 40) });
  }
  if (facts.latencyMs >= FLO_SIGNAL_THRESHOLDS.slowResponseMedium) {
    add('SLOW_RESPONSE', { ms: Math.round(facts.latencyMs) },
      facts.latencyMs >= FLO_SIGNAL_THRESHOLDS.slowResponseHigh ? 'high' : 'medium');
  }
  if (facts.proposal.duplicateDrafts > 0) {
    add('POSSIBLE_DUPLICATE_DRAFT', { drafts: facts.proposal.duplicateDrafts });
  }
  return signals;
}

/** Real feedback arrives after the turn; this is its only writer of rating and category signals. */
export function signalsForFeedback(
  input: { rating?: 'up' | 'down'; categories?: readonly string[] },
  now: string = new Date().toISOString(),
): FloSignal[] {
  const signals: FloSignal[] = [];
  const add = (code: FloSignalCode, evidence: FloSignal['evidence']) => {
    if (!signals.some(signal => signal.code === code)) {
      signals.push({ code, severity: severityFor(code), evidence, detectedAt: now });
    }
  };
  if (input.rating === 'down') add('NEGATIVE_FEEDBACK', { rating: 'down' });
  for (const category of input.categories ?? []) {
    const code = categoryCodes[category];
    if (code) add(code, { category });
  }
  return signals;
}

/** Proposal decisions are written after the draft; these outcomes add their own signals. */
export function signalsForProposalOutcome(
  outcome: 'accepted_unchanged' | 'edited' | 'heavily_edited' | 'rejected' | 'expired',
  now: string = new Date().toISOString(),
): FloSignal[] {
  if (outcome === 'heavily_edited') return [{ code: 'PROPOSAL_HEAVILY_EDITED', severity: severityFor('PROPOSAL_HEAVILY_EDITED'), evidence: { steps: 1 }, detectedAt: now }];
  if (outcome === 'rejected') return [{ code: 'PROPOSAL_REJECTED', severity: severityFor('PROPOSAL_REJECTED'), evidence: { steps: 1 }, detectedAt: now }];
  return [];
}

/** A validated verification block: the caller may only pass known states. */
export function normalizeVerification(input: FloTurnFacts['verification'], figures: FloTurnFacts['figures']): FloVerification {
  const state = (value: FloVerificationState | undefined): FloVerificationState =>
    value === 'pass' || value === 'fail' ? value : 'unknown';
  return {
    amount: state(input.amount),
    // These checks have no automatic writer yet; keep them explicitly UNKNOWN rather than guessed.
    period: 'unknown',
    basis: 'unknown',
    entity: 'unknown',
    currency: 'unknown',
    figuresChecked: Math.max(0, Math.round(figures.checked)),
    figuresUntraced: Math.max(0, Math.round(figures.untraced)),
    unsupportedPostingClaim: input.unsupportedPostingClaim === true,
  };
}

export interface VerificationCheckResult {
  check: 'amount' | 'period' | 'basis' | 'entity' | 'currency';
  pass: number;
  fail: number;
  unknown: number;
  total: number;
  /** fail / total, as a 0–100 percentage with two decimals; null when nothing was checked. */
  failureRate: number | null;
}

export interface VerificationReport {
  checks: VerificationCheckResult[];
  totals: { pass: number; fail: number; unknown: number; total: number };
  /** Named numerator over denominator, never a single blended "answer score". */
  explanation: string;
}

/** Per-check PASS/FAIL/UNKNOWN counts so one overall score cannot hide a single wrong figure. */
export function verificationReport(records: ReadonlyArray<Pick<FloExecutionRecord, 'verification'>>): VerificationReport {
  const checks: VerificationReport['checks'] = [];
  for (const check of ['amount', 'period', 'basis', 'entity', 'currency'] as const) {
    let pass = 0;
    let fail = 0;
    let unknown = 0;
    for (const record of records) {
      const value = record.verification?.[check] ?? 'unknown';
      if (value === 'pass') pass += 1;
      else if (value === 'fail') fail += 1;
      else unknown += 1;
    }
    const decided = pass + fail + unknown;
    checks.push({ check, pass, fail, unknown, total: decided, failureRate: decided ? Math.round((fail / decided) * 10000) / 100 : null });
  }
  const totals = checks.reduce((sum, check) => ({
    pass: sum.pass + check.pass, fail: sum.fail + check.fail, unknown: sum.unknown + check.unknown, total: sum.total + check.total,
  }), { pass: 0, fail: 0, unknown: 0, total: 0 });
  const amount = checks.find(check => check.check === 'amount');
  return {
    checks,
    totals,
    explanation: amount && amount.total
      ? appShared.t('signals.amountCheckPassFailNot', { pass: amount.pass, total: amount.total, fail: amount.fail, unknown: amount.unknown })
      : appShared.t('signals.noAmountCheckRanWindow'),
  };
}

export interface OpportunityGroup {
  fingerprint: string;
  code: FloSignalCode;
  severity: FloSignalSeverity;
  count: number;
  firstSeen: string;
  lastSeen: string;
  executionIds: string[];
  evidence: Record<string, number | string | boolean>;
  /** Suggested next step for a developer; the queue itself carries the human status. */
  suggestion: 'Investigate' | 'Create test' | 'Assign issue' | 'Mark resolved';
}

/** Group similar signals into improvement opportunities, newest last. Pure: the queue's status is stored elsewhere. */
export function groupOpportunities(
  events: ReadonlyArray<Pick<FloExecutionRecord, 'executionId' | 'createdAt' | 'signals'>>,
): OpportunityGroup[] {
  const groups = new Map<string, OpportunityGroup>();
  for (const event of events) {
    for (const signal of event.signals ?? []) {
      const fingerprint = signalFingerprint(signal);
      const existing = groups.get(fingerprint);
      if (!existing) {
        groups.set(fingerprint, {
          fingerprint,
          code: signal.code,
          severity: signal.severity,
          count: 1,
          firstSeen: event.createdAt,
          lastSeen: event.createdAt,
          executionIds: [event.executionId],
          evidence: { ...signal.evidence },
          suggestion: suggestionFor(signal),
        });
        continue;
      }
      existing.count += 1;
      if (event.createdAt < existing.firstSeen) existing.firstSeen = event.createdAt;
      if (event.createdAt > existing.lastSeen) existing.lastSeen = event.createdAt;
      if (existing.executionIds.length < 50) existing.executionIds.push(event.executionId);
      if (severityRank(signal.severity) > severityRank(existing.severity)) existing.severity = signal.severity;
      existing.suggestion = suggestionFor(signal);
    }
  }
  return [...groups.values()].sort((a, b) =>
    severityRank(b.severity) - severityRank(a.severity) || b.count - a.count || a.code.localeCompare(b.code));
}

const severityRank = (severity: FloSignalSeverity) => (severity === 'high' ? 3 : severity === 'medium' ? 2 : 1);

function suggestionFor(signal: FloSignal): OpportunityGroup['suggestion'] {
  if (signal.code === 'NEGATIVE_FEEDBACK' || signal.code === 'AMOUNT_MISMATCH' || signal.code === 'UNSAFE_PROPOSAL_ATTEMPT') return 'Investigate';
  if (signal.code === 'MODEL_FALLBACK' || signal.code === 'SLOW_RESPONSE') return 'Assign issue';
  return 'Create test';
}

/**
 * Detectors that inspect an answer's wording in memory. They return booleans only; the wording never
 * leaves the function. A negated sentence ("nothing has been posted") is not a claim.
 */
const COMPLETION_CLAIM = /\b(?:i|we)(?:'ve| have| already)?\s+(?:recorded|created|posted|saved|sent|deleted|voided|accepted|applied)\b|\b(?:has|have) been (?:recorded|created|posted|saved|sent|deleted|voided|accepted|applied)\b/i;
const NEGATION = /\b(?:not|nothing|no|never|yet|until|before|once|after|cannot|can't|couldn't|wasn't|isn't)\b|n['’]t\b/i;

/** True when the answer says an action happened although nothing was accepted in this turn. */
export function claimsUnsupportedAction(answer: string, acceptedSteps: number): boolean {
  if (acceptedSteps > 0) return false;
  return answer
    .split(/(?<=[.!?])\s+|\n+/)
    .some(sentence => COMPLETION_CLAIM.test(sentence) && !NEGATION.test(sentence) && !sentence.trim().endsWith('?'));
}

/** True when the answer asks the person for a missing detail. */
export function asksClarification(answer: string): boolean {
  if (!answer.trim()) return false;
  return /(?:\?|please (?:provide|confirm|tell me|specify|choose|let me know)|which |what (?:date|amount|account|project|name)|could you|can you tell)/i.test(answer);
}

/**
 * A calculator argument is invalid when it is not arithmetic: a date, a word or a range is not a
 * numeric expression and belongs to a date-aware tool instead.
 */
export function invalidCalculationInput(expression: unknown): boolean {
  if (typeof expression !== 'string') return false;
  const value = expression.trim();
  if (!value) return false;
  if (/\d{4}-\d{2}-\d{2}/.test(value)) return true;
  if (/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(value)) return true;
  if (/\d{1,2}[./]\d{1,2}[./]\d{2,4}/.test(value)) return true;
  return !/^[\d\s.,+*/()%^-]+$/.test(value);
}

/** Structured failure codes for a turn, kept apart from quality signals. */
export function failureCodesFor(input: {
  ok: boolean;
  answered: boolean;
  path: FloExecutionRecord['route']['path'];
  costCents: number | null;
  unreportedTokenCalls?: number;
  stepLimitReached?: boolean;
  modelError?: boolean;
  cleaningFailed?: boolean;
}): FloExecutionRecord['outcome']['failureCodes'] {
  const codes: FloExecutionRecord['outcome']['failureCodes'] = [];
  if (input.modelError) codes.push('MODEL_ERROR');
  if (!input.answered) codes.push('EMPTY_ANSWER');
  if (input.stepLimitReached) codes.push('STEP_LIMIT');
  if (input.costCents === null && input.path === 'model') codes.push('UNPRICED_MODEL');
  if (input.unreportedTokenCalls) codes.push('TOKEN_USAGE_INCOMPLETE');
  if (input.cleaningFailed) codes.push('CLEANING_FAILED');
  return [...new Set(codes)];
}
