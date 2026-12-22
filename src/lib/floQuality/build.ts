/**
 * FLO-Q Phase 1/3: assemble the stored quality record from an in-memory turn.
 *
 * Pure on purpose: the same function is used by the live turn and by the logging-audit test, which
 * proves that a question, an answer, an amount or a name cannot reach the stored record. Cleaned
 * diagnostics are attached afterwards (`attachDiagnostics`) only when consent allows them.
 */
import { detectSignals, failureCodesFor, normalizeVerification } from './signals';
import { executionRetention } from './retention';
import type {
  FloConsent, FloDiagnostics, FloExecutionRecord, FloQualityWriteInput, FloTurnFacts, FloVersions,
} from './types';

export interface BuildExecutionInput {
  executionId: string;
  workspaceId: string;
  uid: string;
  plan: 'free' | 'paid';
  scope: 'sandbox' | 'live';
  turnId?: string;
  sandboxId?: string;
  createdAt: string;
  versions: FloVersions;
  facts: FloTurnFacts;
  consent: FloConsent;
  metric: FloQualityWriteInput['metric'];
  cleaningFailed?: boolean;
  modelError?: boolean;
  stepLimitReached?: boolean;
  providerRevision?: string;
}

/** The one constructor for a stored record. It never copies a text field from the turn. */
export function buildFloExecutionRecord(input: BuildExecutionInput): FloExecutionRecord {
  const { facts, metric } = input;
  const verification = normalizeVerification(facts.verification, facts.figures);
  const retention = executionRetention(input.createdAt, 'metadata');
  const attempts = (metric.agentAttempts ?? []).map(attempt => ({
    model: attempt.model,
    requestedModel: attempt.requestedModel,
    ok: attempt.ok,
    ms: Math.round(attempt.ms),
    costCents: attempt.costCents,
    inputTokens: attempt.inputTokens,
    outputTokens: attempt.outputTokens,
    cachedInputTokens: attempt.cachedInputTokens,
    ...(attempt.providerRevision ? { providerRevision: attempt.providerRevision } : {}),
  }));
  return {
    executionId: input.executionId,
    workspaceId: input.workspaceId,
    uid: input.uid,
    ...(input.turnId ? { turnId: input.turnId } : {}),
    ...(input.sandboxId ? { sandboxId: input.sandboxId } : {}),
    scope: input.scope,
    createdAt: input.createdAt,
    plan: input.plan,
    route: {
      path: facts.path,
      ...(facts.modelReason ? { modelReason: facts.modelReason } : {}),
      ...(facts.modelTier ? { modelTier: facts.modelTier } : {}),
    },
    models: {
      requested: metric.requestedModel ?? null,
      resolved: metric.model ?? null,
      attempts,
    },
    versions: input.versions,
    latency: { answerMs: Math.round(metric.answerMs), totalMs: Math.round(metric.totalMs) },
    cost: {
      cents: metric.costCents,
      ...(metric.knownCostCents !== undefined ? { knownCents: metric.knownCostCents } : {}),
      ...(metric.providerCostCents !== undefined ? { providerCents: metric.providerCostCents } : {}),
    },
    tokens: {
      input: metric.inputTokens,
      output: metric.outputTokens,
      cached: metric.cachedInputTokens,
      // A call whose usage never came back is not a zero-token call: keep the count, and let it reach the
      // failure codes below, so an incomplete turn is not counted as a complete one.
      ...(metric.unreportedTokenCalls ? { unreportedCalls: metric.unreportedTokenCalls } : {}),
    },
    retries: { count: facts.retryReasons.length, reasons: facts.retryReasons.slice(0, 5).map(reason => reason.slice(0, 60)) },
    fallbacks: { count: facts.fallbackReasons.length, reasons: facts.fallbackReasons.slice(0, 5).map(reason => reason.slice(0, 60)) },
    tools: facts.tools.map(tool => ({
      name: tool.name, ms: Math.round(tool.ms), status: tool.status, ...(tool.code ? { code: tool.code.slice(0, 60) } : {}),
    })),
    clarification: { asked: facts.askedClarification, toolsBeforeAsk: Math.max(0, Math.round(facts.toolsBeforeClarification)) },
    ocrFieldsCorrected: Math.max(0, Math.round(facts.ocr?.fieldsCorrected ?? 0)),
    verification,
    proposal: {
      drafted: Math.max(0, facts.proposal.drafted),
      acceptedUnchanged: 0,
      edited: 0,
      heavilyEdited: Math.max(0, facts.proposal.heavilyEdited),
      rejected: Math.max(0, facts.proposal.rejected),
      expired: 0,
      highRiskAttempts: Math.max(0, facts.proposal.highRiskAttempts),
      blockedAttempts: Math.max(0, facts.proposal.blockedAttempts),
      duplicatePrevented: Math.max(0, facts.proposal.duplicatePrevented),
    },
    outcome: {
      completed: facts.answered,
      ok: facts.ok,
      failureCodes: failureCodesFor({
        ok: facts.ok,
        answered: facts.answered,
        path: facts.path,
        costCents: metric.costCents,
        ...(metric.unreportedTokenCalls ? { unreportedTokenCalls: metric.unreportedTokenCalls } : {}),
        ...(input.cleaningFailed ? { cleaningFailed: true } : {}),
        ...(input.modelError ? { modelError: true } : {}),
        ...(input.stepLimitReached ? { stepLimitReached: true } : {}),
      }),
    },
    signals: detectSignals(facts, input.createdAt),
    diagnostics: null,
    consent: input.consent,
    ...(facts.policyRefusalCodes.length ? { refusals: [...new Set(facts.policyRefusalCodes)].slice(0, 10) } : {}),
    retention,
  };
}

/** Attach cleaned diagnostics with their own shorter retention (D1/D2). */
export function attachDiagnostics(record: FloExecutionRecord, diagnostics: FloDiagnostics | null): FloExecutionRecord {
  if (!diagnostics || record.consent.level !== 'cleaned') return { ...record, diagnostics: null };
  return {
    ...record,
    diagnostics,
    retention: {
      ...record.retention,
      diagnosticsClass: 'flo.diagnostics',
      diagnosticsExpiresAt: diagnostics.expiresAt,
    },
  };
}

/** Proposal outcomes arrive after the turn (accept/edit/reject/expire) and update only these counters. */
export function withProposalOutcome(record: FloExecutionRecord, outcome: 'accepted_unchanged' | 'edited' | 'heavily_edited' | 'rejected' | 'expired'): FloExecutionRecord {
  const proposal = { ...record.proposal };
  if (outcome === 'accepted_unchanged') proposal.acceptedUnchanged += 1;
  if (outcome === 'edited') proposal.edited += 1;
  if (outcome === 'heavily_edited') { proposal.edited += 1; proposal.heavilyEdited += 1; }
  if (outcome === 'rejected') proposal.rejected += 1;
  if (outcome === 'expired') proposal.expired += 1;
  return { ...record, proposal };
}
