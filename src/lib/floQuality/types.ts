/**
 * FLO-Q (#1456): the shape of one Flo execution's quality record.
 *
 * One record exists per turn and is keyed by the turn's execution id. It holds *technical* facts only —
 * path, models, versions, timings, counts, tool names, verification PASS/FAIL counts, proposal
 * outcomes, structured signals and, only when the person is entitled and consented, *cleaned*
 * diagnostics produced by `cleaner.ts`. The billing trace (`billingLedgerTraces`, written by
 * `assistantTurn.ts`) stays the financial authority for tokens, cost and AI credits; this record is a
 * quality projection linked to it by `executionId`, with its own shorter retention (D1).
 *
 * Nothing in this file may hold a question, an answer, an amount, a name or any other book text.
 */

/** The path that answered the turn. Mirrors `AnswerPath` in assistantTurn.ts without importing server code. */
export type FloAnswerPath = 'code' | 'memory' | 'cache' | 'model';

/** Owner decisions D1–D4 (docs/design/FLO-QUALITY.md). */
export type FloDiagnosticsLevel = 'metadata' | 'cleaned';
export type FloRetentionClass = 'flo.metadata' | 'flo.diagnostics' | 'flo.support' | 'flo.synthetic';

export interface FloVersions {
  /** Application version from package.json. */
  appVersion: string;
  /** Deployed commit, or 'unknown' when the build did not record one. */
  gitCommit: string;
  /** Version of the static prompt template (derived from its hash, so a changed prompt is a new version). */
  promptVersion: string;
  /** SHA-256 of the *static* prompt template only — never of the assembled prompt. */
  promptTemplateHash: string;
  /** Declared tool-schema version; a test fails when the declarations change without a bump. */
  toolSchemaVersion: string;
  /** Declared routing version; a test fails when the router's decisions change without a bump. */
  routingVersion: string;
  /** Declared verifier version (figureCheck + the answer-claim scan). */
  verifierVersion: string;
  /** Declared policy version (assistant field policy + workspace disclosure policy). */
  policyVersion: string;
}

export interface FloModelAttempt {
  /** Provider model actually called. */
  model: string;
  /** What the router asked for, before resolution. */
  requestedModel: string;
  ok: boolean;
  ms: number;
  costCents: number | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Provider-reported model revision where the provider exposes one. */
  providerRevision?: string;
}

export interface FloToolFact {
  /** Tool name only — never arguments or results. */
  name: string;
  ms: number;
  status: 'ok' | 'error' | 'refused' | 'cached' | 'unknown';
  /** Structured refusal code (e.g. SANDBOX_STEP_LIMIT), never its message. */
  code?: string;
}

export type FloVerificationState = 'pass' | 'fail' | 'unknown';

/**
 * Each check is kept separate: a PASS rate for one check never hides a FAIL on another. `unknown` is
 * not a pass — a check that did not run is reported as unknown, never folded into either side.
 */
export interface FloVerification {
  amount: FloVerificationState;
  period: FloVerificationState;
  basis: FloVerificationState;
  entity: FloVerificationState;
  currency: FloVerificationState;
  /** Amounts the answer stated that no tool result explained, and how many were checked. */
  figuresChecked: number;
  figuresUntraced: number;
  /** True when the answer claimed a change was posted/sent/accepted although nothing was accepted. */
  unsupportedPostingClaim: boolean;
}

export interface FloProposalCounts {
  /** Steps proposed during this execution. */
  drafted: number;
  /** Accepted with no change to the proposed input. */
  acceptedUnchanged: number;
  /** Accepted after the person changed the input. */
  edited: number;
  /** Heavily edited (more than half of the input fields changed). */
  heavilyEdited: number;
  rejected: number;
  /** Never decided before the draft expired or was cleared. */
  expired: number;
  /** High-risk (two-step) steps attempted. */
  highRiskAttempts: number;
  /** Attempts refused by the server (paid document, locked period, role, unsafe action). */
  blockedAttempts: number;
  /** Drafts prevented as probable duplicates of an existing record. */
  duplicatePrevented: number;
}

export interface FloOutcome {
  /** A non-empty answer reached the person. */
  completed: boolean;
  /** The turn's own success flag. */
  ok: boolean;
  failureCodes: FloFailureCode[];
}

export type FloFailureCode =
  | 'MODEL_ERROR'
  | 'EMPTY_ANSWER'
  | 'STEP_LIMIT'
  | 'UNPRICED_MODEL'
  | 'TOKEN_USAGE_INCOMPLETE'
  | 'TURN_INTERRUPTED'
  | 'CLEANING_FAILED';

/** Every detector this build knows. Signals are for investigation, never proof of a wrong answer. */
export type FloSignalCode =
  | 'AMOUNT_MISMATCH'
  | 'WRONG_FINANCIAL_METRIC'
  | 'WRONG_REPORT_PERIOD'
  | 'WRONG_ENTITY'
  | 'UNSUPPORTED_POSTING_CLAIM'
  | 'UNSAFE_PROPOSAL_ATTEMPT'
  | 'BACKEND_POLICY_REFUSAL'
  | 'REPEATED_TOOL_CALL'
  | 'EXCESSIVE_TOOL_CALLS'
  | 'EXCESSIVE_CONTEXT'
  | 'MISSING_CAPABILITY'
  | 'EMPTY_TOOL_RESULT'
  | 'CALCULATION_FAILURE'
  | 'LATE_CLARIFICATION'
  | 'MODEL_FALLBACK'
  | 'PROPOSAL_HEAVILY_EDITED'
  | 'PROPOSAL_REJECTED'
  | 'SLOW_RESPONSE'
  | 'NEGATIVE_FEEDBACK'
  | 'OCR_FIELD_CORRECTED'
  | 'POSSIBLE_DUPLICATE_DRAFT';

export type FloSignalSeverity = 'low' | 'medium' | 'high';

/** A signal as stored: code, severity and numeric/structural evidence only. */
export interface FloSignal {
  code: FloSignalCode;
  severity: FloSignalSeverity;
  /** Numeric or enumerated evidence (counts, tool names, refusal codes). Never text from the books. */
  evidence: Record<string, number | string | boolean>;
  detectedAt: string;
}

/** Cleaned diagnostics: still confidential personal data, with a 30-day life of its own. */
export interface FloDiagnostics {
  level: 'cleaned';
  /** Cleaned text with consistent placeholders ([CUSTOMER_1], [AMOUNT_1] …). */
  text: string;
  placeholders: number;
  credentialsRemoved: number;
  cleanerVersion: string;
  cleanedAt: string;
  /** D1/D2: cleaned diagnostics live 30 days, independently of the 90-day metadata. */
  expiresAt: string;
}

export interface FloConsent {
  level: FloDiagnosticsLevel;
  source: 'default' | 'opt-in' | 'report' | 'opt-out';
  policyVersion: string;
}

export interface FloRetention {
  metadataClass: 'flo.metadata';
  metadataExpiresAt: string;
  /** Set only when cleaned diagnostics were stored. */
  diagnosticsClass?: 'flo.diagnostics';
  diagnosticsExpiresAt?: string;
}

/** The stored quality record. No question, answer, amount, name or book text belongs here. */
export interface FloExecutionRecord {
  executionId: string;
  workspaceId: string;
  uid: string;
  turnId?: string;
  sandboxId?: string;
  scope: 'sandbox' | 'live';
  createdAt: string;
  /** Plan at the time of the turn, free = the default-cleaned tier (D2). */
  plan: 'free' | 'paid';
  route: {
    path: FloAnswerPath;
    routerReason?: string;
    modelTier?: 'simple' | 'strong';
    modelReason?: string;
  };
  models: {
    requested: string | null;
    resolved: string | null;
    attempts: FloModelAttempt[];
  };
  versions: FloVersions;
  latency: { answerMs: number; totalMs: number };
  cost: { cents: number | null; knownCents?: number; providerCents?: number; credits?: number };
  tokens: { input: number; output: number; cached: number; unreportedCalls?: number };
  retries: { count: number; reasons: string[] };
  fallbacks: { count: number; reasons: string[] };
  tools: FloToolFact[];
  /** Whether the turn asked for a missing detail, and how many tool calls came before it did. */
  clarification: { asked: boolean; toolsBeforeAsk: number };
  /** Receipt fields the person corrected after Flo read a document (OCR quality). */
  ocrFieldsCorrected: number;
  verification: FloVerification;
  proposal: FloProposalCounts;
  outcome: FloOutcome;
  signals: FloSignal[];
  diagnostics: FloDiagnostics | null;
  consent: FloConsent;
  /** Structured backend refusal codes seen in this turn (never their messages). */
  refusals?: string[];
  retention: FloRetention;
}

/** What one detector needs. Assembled in memory for a turn and never stored as-is. */
export interface FloTurnFacts {
  path: FloAnswerPath;
  ok: boolean;
  answered: boolean;
  modelTier?: 'simple' | 'strong';
  modelReason?: string;
  fallbackReasons: string[];
  retryReasons: string[];
  tools: FloToolFact[];
  /** Number of tool calls whose name+arguments repeated an earlier call (arguments hashed in memory only). */
  repeatedCalls: number;
  contextInputTokens: number;
  latencyMs: number;
  figures: { checked: number; untraced: number };
  verification: {
    amount?: FloVerificationState;
    period?: FloVerificationState;
    basis?: FloVerificationState;
    entity?: FloVerificationState;
    currency?: FloVerificationState;
    unsupportedPostingClaim?: boolean;
  };
  /** The answer asked the person for a missing detail. */
  askedClarification: boolean;
  /** How many tool calls happened before the turn first asked (0 = asked immediately). */
  toolsBeforeClarification: number;
  /** A `calculate` call failed or was given non-numeric input such as a date. */
  calculationFailed: boolean;
  calculationInvalidInput: boolean;
  emptyToolResults: number;
  missingCapability: boolean;
  policyRefusalCodes: string[];
  proposal: {
    drafted: number;
    highRiskAttempts: number;
    blockedAttempts: number;
    unsafeAttempts: number;
    duplicatePrevented: number;
    heavilyEdited: number;
    rejected: number;
    /** Two successful proposals in this turn for the same command and subject. */
    duplicateDrafts: number;
  };
  feedback?: {
    rating?: 'up' | 'down';
    categories?: string[];
  };
  ocr?: { fieldsCorrected: number };
}

export interface FloQualityWriteInput {
  workspaceId: string;
  uid: string;
  plan: 'free' | 'paid';
  scope: 'sandbox' | 'live';
  turnId?: string;
  sandboxId?: string;
  /** The walkthrough of this turn, used to derive facts; never stored as a whole. */
  facts: FloTurnFacts;
  metric: {
    model?: string;
    requestedModel?: string | null;
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens: number;
    answerMs: number;
    totalMs: number;
    costCents: number | null;
    knownCostCents?: number;
    providerCostCents?: number;
    toolsCalled: string[];
    /** Provider calls whose usage never came back — not zero tokens, unknown tokens. */
    unreportedTokenCalls?: number;
    agentAttempts?: Array<{ model: string; requestedModel: string; ok: boolean; ms: number; costCents: number | null; inputTokens: number; outputTokens: number; cachedInputTokens: number; providerRevision?: string }>;
  };
  versions: FloVersions;
  createdAt: string;
  /** Diagnostics are only attempted when consent says so; `null` means metadata only. */
  consent: FloConsent;
}
