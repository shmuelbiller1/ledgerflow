/**
 * FLO-Q owner decisions D1–D4, in one place (defaults set 20 Dec 2026, owner to confirm).
 *
 * D1 Retention: technical metadata 90 days; cleaned diagnostics 30 days; customer-shared support content
 *    30 days after the case closes; synthetic tests and prompt versions kept while useful; the accounting
 *    audit follows statutory retention. Deleting a chat never deletes ledger or accounting-audit records.
 *    These rules also cover backups, error monitoring and AI providers.
 * D2 Who gets cleaned diagnostics: on by default for Free plan users; on paid plans only when the customer
 *    presses 👎 / Report or opts in. Paid plans can turn it off in Settings. Free users can see and turn it
 *    off too. If cleaning fails for a turn, store metadata only.
 * D3 Shared full conversations: stored only when the customer ticks "include my question and Flo's answer",
 *    and deleted 30 days after the case closes.
 * D4 Training: customer content (even cleaned) is not used to train or fine-tune models. Improvement comes
 *    from tests, prompts, tools and routing; changing this needs a separate owner decision.
 */
import { floQualitySharedRows } from '../../locales/both/flo-quality-shared';
import { LANGUAGES, type Language } from '../../locales/config';
import type { FloDiagnosticsLevel } from './types';

export const FLO_RETENTION = {
  /** Technical metadata of every execution (no content). */
  metadataDays: 90,
  /** Cleaned diagnostics, a separate and shorter lifetime. */
  diagnosticsDays: 30,
  /** Customer-shared support content, counted from the moment the case closes. */
  supportDaysAfterClose: 30,
  /** Synthetic regression cases and prompt versions are kept while useful (no expiry by this job). */
  syntheticKept: true,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(from: Date | string, days: number): Date {
  const start = typeof from === 'string' ? new Date(from) : new Date(from.getTime());
  if (Number.isNaN(start.getTime())) throw new Error('Invalid date for retention');
  return new Date(start.getTime() + days * DAY_MS);
}

export interface DiagnosticsDecisionInput {
  plan: 'free' | 'paid';
  /** The person's own choice, stored on the workspace or their profile. */
  preference?: 'on' | 'off' | 'default';
  /** A bare 👎/Report is the opt-in event on a paid plan (D2). */
  trigger: 'turn' | 'report';
  /** Cleaning is best-effort; on failure the turn stores metadata only. */
  cleaningFailed?: boolean;
  /**
   * False when the saved preference could not be read. Consent that cannot be established is never
   * assumed: the turn stores metadata only rather than guessing an opt-out away.
   */
  preferenceKnown?: boolean;
}

export interface DiagnosticsDecision {
  level: FloDiagnosticsLevel;
  source: 'default' | 'opt-in' | 'report' | 'opt-out';
  reason: 'free-default' | 'preference-on' | 'preference-off' | 'report-opt-in' | 'paid-metadata' | 'cleaning-failed' | 'preference-unavailable';
}

/**
 * Decide whether this turn may store cleaned diagnostics. A bare rating never requires content; this
 * only decides whether cleaned text is kept when the person is entitled to it.
 */
export function diagnosticsDecision(input: DiagnosticsDecisionInput): DiagnosticsDecision {
  if (input.cleaningFailed) return { level: 'metadata', source: 'default', reason: 'cleaning-failed' };
  if (input.preferenceKnown === false) return { level: 'metadata', source: 'default', reason: 'preference-unavailable' };
  if (input.preference === 'off') return { level: 'metadata', source: 'opt-out', reason: 'preference-off' };
  if (input.preference === 'on') return { level: 'cleaned', source: 'opt-in', reason: 'preference-on' };
  if (input.trigger === 'report') return { level: 'cleaned', source: 'report', reason: 'report-opt-in' };
  if (input.plan === 'free') return { level: 'cleaned', source: 'default', reason: 'free-default' };
  return { level: 'metadata', source: 'default', reason: 'paid-metadata' };
}

export interface ExecutionRetention {
  metadataClass: 'flo.metadata';
  metadataExpiresAt: string;
  diagnosticsClass?: 'flo.diagnostics';
  diagnosticsExpiresAt?: string;
}

export function executionRetention(createdAt: Date | string, level: FloDiagnosticsLevel): ExecutionRetention {
  return {
    metadataClass: 'flo.metadata',
    metadataExpiresAt: addDays(createdAt, FLO_RETENTION.metadataDays).toISOString(),
    ...(level === 'cleaned' ? { diagnosticsExpiresAt: addDays(createdAt, FLO_RETENTION.diagnosticsDays).toISOString() } : {}),
  };
}

/**
 * Support content lives 30 days after the case closes. While the case is open the content stays with it
 * (D3), but never without a date: the sweep re-dates an open case's content by another 30 days each time
 * it comes due, so nothing shared is kept indefinitely and nothing is deleted while the case is live.
 */
export function supportContentExpiresAt(closedAt: Date | string | null | undefined): string | null {
  if (!closedAt) return null;
  return addDays(closedAt, FLO_RETENTION.supportDaysAfterClose).toISOString();
}

/** A row is past its own retention when this is true; the sweeper deletes diagnostics first, then metadata. */
export function retentionExpired(expiresAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  const at = new Date(expiresAt);
  return Number.isNaN(at.getTime()) ? false : at.getTime() <= now.getTime();
}

/**
 * D4: customer content is never used to train or fine-tune models. This constant is exported so code
 * and tests can assert the policy rather than restating it; no code path may flip it without an owner
 * decision recorded in docs/design/FLO-QUALITY.md.
 */
export const FLO_TRAINING_POLICY = {
  customerContentUsedForTraining: false,
  cleanedContentUsedForTraining: false,
  basis: 'D4 (20 Dec 2026): improvement comes from tests, prompts, tools and routing.',
} as const;

/** What the customer is told, in the reader's language, before a report is sent. */
export interface RetentionNoticeText {
  metadata: string;
  cleaned: string;
  support: string;
  never: string;
  training: string;
}

/** The five sentences of the retention notice in one language (blank column falls back to English). */
export function retentionNotice(language: Language): RetentionNoticeText {
  return {
    metadata: floQualitySharedRows['retention.metadata'][language],
    cleaned: floQualitySharedRows['retention.cleaned'][language],
    support: floQualitySharedRows['retention.support'][language],
    never: floQualitySharedRows['retention.never'][language],
    training: floQualitySharedRows['retention.training'][language],
  };
}

export const RETENTION_NOTICE: Readonly<Record<Language, RetentionNoticeText>> = Object.fromEntries(
  LANGUAGES.map(language => [language, retentionNotice(language)]),
) as Record<Language, RetentionNoticeText>;
