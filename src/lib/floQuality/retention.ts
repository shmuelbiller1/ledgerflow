import type { FloDiagnosticsLevel } from './types';

export const FLO_RETENTION = {
  metadataDays: 90,
  diagnosticsDays: 30,
  supportDaysAfterClose: 30,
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
  preference?: 'on' | 'off' | 'default';
  trigger: 'turn' | 'report';
  cleaningFailed?: boolean;
  preferenceKnown?: boolean;
}

export interface DiagnosticsDecision {
  level: FloDiagnosticsLevel;
  source: 'default' | 'opt-in' | 'report' | 'opt-out';
  reason: 'free-default' | 'preference-on' | 'preference-off' | 'report-opt-in' | 'paid-metadata' | 'cleaning-failed' | 'preference-unavailable';
}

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

export function supportContentExpiresAt(closedAt: Date | string | null | undefined): string | null {
  if (!closedAt) return null;
  return addDays(closedAt, FLO_RETENTION.supportDaysAfterClose).toISOString();
}

export function retentionExpired(expiresAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  const at = new Date(expiresAt);
  return Number.isNaN(at.getTime()) ? false : at.getTime() <= now.getTime();
}

export const FLO_TRAINING_POLICY = {
  customerContentUsedForTraining: false,
  cleanedContentUsedForTraining: false,
  basis: 'D4 (20 Dec 2026): improvement comes from tests, prompts, tools and routing.',
} as const;

export const RETENTION_NOTICE = {
  en: {
    metadata: 'Technical details of this answer (model, timing, which checks passed) are kept 90 days.',
    cleaned: 'A cleaned copy of the question and answer is kept 30 days for quality checks. Names, amounts and contact details are replaced; it is still treated as private.',
    support: 'What you share is kept until 30 days after your case closes, or 30 days from sharing when it opens no case.',
    never: 'Deleting a chat never deletes your ledger or the accounting audit trail.',
    training: 'Your content is never used to train AI models.',
  },
  he: {
    metadata: 'פרטים טכניים של התשובה (מודל, זמנים, אילו בדיקות עברו) נשמרים 90 יום.',
    cleaned: 'עותק מנוקה של השאלה והתשובה נשמר 30 יום לבדיקות איכות. שמות, סכומים ופרטי קשר מוחלפים; הוא עדיין נחשב למידע פרטי.',
    support: 'מה שתשתפו נשמר עד 30 יום לאחר סגירת הפנייה, או 30 יום מרגע השיתוף כשאין פנייה.',
    never: 'מחיקת שיחה אינה מוחקת את הספרים או את יומן הביקורת החשבונאית.',
    training: 'התוכן שלכם אינו משמש לאימון מודלי AI.',
  },
} as const;
