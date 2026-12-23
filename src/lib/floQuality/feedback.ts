/**
 * FLO-Q Phase 2: per-answer feedback, its accounting categories, what the person agrees to share and
 * exactly what will be sent.
 *
 * A bare 👍 or 👎 is always allowed and needs no content. The dialog's share checkboxes decide what
 * leaves the workspace; the preview is built from the same decision object that is stored, so what the
 * person sees is what is sent. A role that may not disclose the books externally (an accounting firm's
 * policy can restrict it) cannot tick the content boxes — the server re-checks this, never the browser.
 */
import { floQualityRows, floQualityWords } from '../../locales/both/flo-quality';
import { RETENTION_NOTICE } from './retention';

export type FloFeedbackRating = 'up' | 'down';

export interface FeedbackCategory {
  id: string;
  label: string;
  he: string;
  /** Content-free signal the category maps to, when it has one. */
  signal?: 'AMOUNT_MISMATCH' | 'WRONG_FINANCIAL_METRIC' | 'WRONG_REPORT_PERIOD' | 'WRONG_ENTITY' | 'UNSUPPORTED_POSTING_CLAIM' | 'UNSAFE_PROPOSAL_ATTEMPT' | 'MISSING_CAPABILITY' | 'SLOW_RESPONSE';
}

export const FEEDBACK_CATEGORIES: readonly FeedbackCategory[] = [
  { id: 'incorrect_financial_info', label: floQualityRows['feedback.incorrect_financial_info.label'].en, he: floQualityRows['feedback.incorrect_financial_info.label'].he, signal: 'WRONG_FINANCIAL_METRIC' },
  { id: 'misunderstood_question', label: floQualityRows['feedback.misunderstood_question.label'].en, he: floQualityRows['feedback.misunderstood_question.label'].he },
  { id: 'wrong_customer_or_document', label: floQualityRows['feedback.wrong_customer_or_document.label'].en, he: floQualityRows['feedback.wrong_customer_or_document.label'].he, signal: 'WRONG_ENTITY' },
  { id: 'wrong_period', label: floQualityRows['feedback.wrong_period.label'].en, he: floQualityRows['feedback.wrong_period.label'].he, signal: 'WRONG_REPORT_PERIOD' },
  { id: 'missing_info', label: floQualityRows['feedback.missing_info.label'].en, he: floQualityRows['feedback.missing_info.label'].he, signal: 'MISSING_CAPABILITY' },
  { id: 'wrong_calculation', label: floQualityRows['feedback.wrong_calculation.label'].en, he: floQualityRows['feedback.wrong_calculation.label'].he, signal: 'AMOUNT_MISMATCH' },
  { id: 'inappropriate_action', label: floQualityRows['feedback.inappropriate_action.label'].en, he: floQualityRows['feedback.inappropriate_action.label'].he, signal: 'UNSAFE_PROPOSAL_ATTEMPT' },
  { id: 'too_slow', label: floQualityRows['feedback.too_slow.label'].en, he: floQualityRows['feedback.too_slow.label'].he, signal: 'SLOW_RESPONSE' },
  { id: 'unhelpful', label: floQualityRows['feedback.unhelpful.label'].en, he: floQualityRows['feedback.unhelpful.label'].he },
  { id: 'language_translation', label: floQualityRows['feedback.language_translation.label'].en, he: floQualityRows['feedback.language_translation.label'].he },
  { id: 'other', label: floQualityRows['feedback.other.label'].en, he: floQualityRows['feedback.other.label'].he },
] as const;

export type FeedbackCategoryId = (typeof FEEDBACK_CATEGORIES)[number]['id'];

export interface ShareOptions {
  /** Technical diagnostics: model, timings, checks. Default on; content-free. */
  diagnostics: boolean;
  /** The cleaned question and Flo's answer (D3: only when ticked). */
  questionAndAnswer: boolean;
  /** The cleaned previous messages of this chat (D3: only when ticked). */
  previousMessages: boolean;
  /** Selected accounting details: period, basis, account (cleaned). */
  selectedAccountingDetails: boolean;
}

export const DEFAULT_SHARE: ShareOptions = {
  diagnostics: true,
  questionAndAnswer: false,
  previousMessages: false,
  selectedAccountingDetails: false,
};

export type FloContentSharingPolicy = 'members' | 'managers' | 'off';
export type WorkspaceRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

export interface SharingDecision {
  allowed: boolean;
  reason: 'allowed' | 'policy-off' | 'managers-only' | 'viewer-cannot-share';
  /** The policy the workspace applies today; shown next to the checkboxes. */
  policy: FloContentSharingPolicy;
}

/**
 * Who may tick a content box. The workspace policy wins over the role: an accounting firm can set
 * `managers`, and a viewer may never share the books externally.
 */
export function contentSharingDecision(role: WorkspaceRole, policy: FloContentSharingPolicy = 'members'): SharingDecision {
  if (policy === 'off') return { allowed: false, reason: 'policy-off', policy };
  if (role === 'viewer') return { allowed: false, reason: 'viewer-cannot-share', policy };
  if (policy === 'managers' && role !== 'owner' && role !== 'accountant') {
    return { allowed: false, reason: 'managers-only', policy };
  }
  return { allowed: true, reason: 'allowed', policy };
}

/** Content boxes whose tick is accepted. Diagnostics is not content and is always allowed. */
export function effectiveShareOptions(requested: ShareOptions, decision: SharingDecision): ShareOptions {
  if (decision.allowed) return { ...requested, diagnostics: requested.diagnostics !== false };
  return { ...DEFAULT_SHARE, diagnostics: requested.diagnostics !== false, questionAndAnswer: false, previousMessages: false, selectedAccountingDetails: false };
}

export interface FeedbackInput {
  executionId: string;
  rating: FloFeedbackRating;
  categories?: string[];
  note?: string;
  share?: Partial<ShareOptions>;
}

export interface FeedbackProblem {
  field: 'rating' | 'categories' | 'note' | 'share' | 'executionId';
  message: string;
}

/** Validation shared by the dialog and the route; never trusts the browser's own limits. */
export function feedbackProblems(input: FeedbackInput): FeedbackProblem[] {
  const problems: FeedbackProblem[] = [];
  if (input.rating !== 'up' && input.rating !== 'down') problems.push({ field: 'rating', message: 'Choose 👍 or 👎.' });
  if (!/^[A-Za-z0-9:_-]{8,200}$/.test(String(input.executionId || ''))) problems.push({ field: 'executionId', message: 'This answer has no execution id.' });
  const known = new Set(FEEDBACK_CATEGORIES.map(c => c.id));
  for (const category of input.categories ?? []) {
    if (!known.has(category)) problems.push({ field: 'categories', message: `Unknown category: ${category}` });
  }
  if ((input.categories?.length ?? 0) > FEEDBACK_CATEGORIES.length) problems.push({ field: 'categories', message: 'Too many categories.' });
  if (typeof input.note === 'string' && input.note.length > 2000) problems.push({ field: 'note', message: 'Keep the note under 2000 characters.' });
  return problems;
}

export interface PreviewItem {
  label: string;
  detail: string;
  included: boolean;
}

export interface FeedbackPreview {
  items: PreviewItem[];
  /** The cleaned text that will be attached, when the person shared it. */
  cleanedText?: string;
  retention: string[];
  sending: boolean;
}

/**
 * What will be sent and what will not. `cleaned` is the cleaner's output for the shared text (the
 * route produces it before the dialog shows the preview), so the person sees the placeholders exactly.
 */
export function feedbackPreview(input: {
  language: 'en' | 'he';
  share: ShareOptions;
  decision: SharingDecision;
  rating: FloFeedbackRating;
  categories: readonly string[];
  hasNote: boolean;
  cleaned?: { questionAndAnswer?: string; previousMessages?: string; selectedAccountingDetails?: string; diagnostics?: string };
}): FeedbackPreview {
  const t = RETENTION_NOTICE[input.language];
  const share = effectiveShareOptions(input.share, input.decision);
  const items: PreviewItem[] = [
    { label: floQualityWords.t('feedback.yourRating', undefined, input.language), detail: input.rating === 'up' ? '👍' : '👎', included: true },
  ];
  if (input.categories.length) {
    items.push({
      label: floQualityWords.t('feedback.whatWentWrong', undefined, input.language),
      detail: input.categories.map(id => {
        const category = FEEDBACK_CATEGORIES.find(c => c.id === id);
        return category ? (input.language === 'he' ? category.he : category.label) : id;
      }).join(', '),
      included: true,
    });
  }
  items.push({
    label: floQualityWords.t('feedback.yourNote', undefined, input.language),
    detail: input.hasNote ? (floQualityWords.t('feedback.noteYouWrote', undefined, input.language)) : (floQualityWords.t('feedback.noNote', undefined, input.language)),
    included: input.hasNote,
  });
  items.push({
    label: floQualityWords.t('feedback.technicalDetails', undefined, input.language),
    detail: floQualityWords.t('feedback.modelTimingsWhichChecksPassed', undefined, input.language),
    included: share.diagnostics,
  });
  items.push({
    label: floQualityWords.t('feedback.yourQuestionFlosAnswer', undefined, input.language),
    detail: share.questionAndAnswer ? (input.cleaned?.questionAndAnswer || (floQualityWords.t('feedback.cleanedCopyWillBeSent', undefined, input.language))) : (floQualityWords.t('feedback.notSent', undefined, input.language)),
    included: share.questionAndAnswer,
  });
  items.push({
    label: floQualityWords.t('feedback.earlierMessages', undefined, input.language),
    detail: share.previousMessages ? (input.cleaned?.previousMessages || (floQualityWords.t('feedback.cleanedCopyWillBeSent', undefined, input.language))) : (floQualityWords.t('feedback.notSent', undefined, input.language)),
    included: share.previousMessages,
  });
  items.push({
    label: floQualityWords.t('feedback.accountingDetails', undefined, input.language),
    detail: share.selectedAccountingDetails ? (input.cleaned?.selectedAccountingDetails || (floQualityWords.t('feedback.cleanedDetailsWillBeSent', undefined, input.language))) : (floQualityWords.t('feedback.notSent', undefined, input.language)),
    included: share.selectedAccountingDetails,
  });
  return {
    items,
    ...(share.questionAndAnswer && input.cleaned?.questionAndAnswer ? { cleanedText: input.cleaned.questionAndAnswer } : {}),
    retention: [t.metadata, ...(share.questionAndAnswer || share.previousMessages ? [t.cleaned] : []), t.support, t.never, t.training],
    sending: input.rating === 'down' || input.categories.length > 0 || input.hasNote,
  };
}

export interface FeedbackReport {
  ticketSubject: string;
  /** The message body the support system stores. Cleaned text only; never a raw amount or name. */
  ticketBody: string;
  /** Content attached to the quality record (cleaned), absent when nothing was shared. */
  shared: {
    questionAndAnswer?: string;
    previousMessages?: string;
    selectedAccountingDetails?: string;
    diagnostics?: string;
  };
}

/**
 * Build the support ticket and the quality record's shared content from one decision object. It is a
 * pure function so the exact body can be asserted in tests: no unticked field can appear in it.
 */
export function buildFeedbackReport(input: {
  executionId: string;
  rating: FloFeedbackRating;
  categories: readonly string[];
  note?: string;
  share: ShareOptions;
  decision: SharingDecision;
  cleaned?: { questionAndAnswer?: string; previousMessages?: string; selectedAccountingDetails?: string; diagnostics?: string };
  reference?: string;
}): FeedbackReport {
  const share = effectiveShareOptions(input.share, input.decision);
  const shared = {
    ...(share.diagnostics && input.cleaned?.diagnostics ? { diagnostics: input.cleaned.diagnostics } : {}),
    ...(share.questionAndAnswer && input.cleaned?.questionAndAnswer ? { questionAndAnswer: input.cleaned.questionAndAnswer } : {}),
    ...(share.previousMessages && input.cleaned?.previousMessages ? { previousMessages: input.cleaned.previousMessages } : {}),
    ...(share.selectedAccountingDetails && input.cleaned?.selectedAccountingDetails ? { selectedAccountingDetails: input.cleaned.selectedAccountingDetails } : {}),
  };
  const categories = input.categories
    .map(id => FEEDBACK_CATEGORIES.find(c => c.id === id)?.label || id)
    .join(', ');
  const lines = [
    `Flo answer report${input.reference ? ` · ${input.reference}` : ''}`,
    `Rating: ${input.rating === 'up' ? '👍 helpful' : '👎 not helpful'}`,
    ...(categories ? [`Category: ${categories}`] : []),
    ...(input.note?.trim() ? [`Note: ${input.note.trim().slice(0, 2000)}`] : []),
    `Execution: ${input.executionId}`,
    ...(shared.diagnostics ? ['', 'Technical diagnostics:', shared.diagnostics] : []),
    ...(shared.questionAndAnswer ? ['', 'Question and answer (cleaned):', shared.questionAndAnswer] : []),
    ...(shared.previousMessages ? ['', 'Earlier messages (cleaned):', shared.previousMessages] : []),
    ...(shared.selectedAccountingDetails ? ['', 'Accounting details (cleaned):', shared.selectedAccountingDetails] : []),
    ...(!shared.questionAndAnswer && !shared.previousMessages
      ? ['', 'The person did not share their conversation.']
      : []),
    '',
    'Retention: 30 days after this case closes.',
  ];
  return {
    ticketSubject: `Flo report: ${categories || (input.rating === 'up' ? 'helpful' : 'not helpful')}`.slice(0, 200),
    ticketBody: lines.join('\n'),
    shared,
  };
}

/** Short reference shown in the dialog and used to find the case. */
export function feedbackReference(ticketId: string): string {
  return ticketId.replace(/^feedback-/, '').slice(0, 8).toUpperCase();
}

/** The text the dialog shows next to the checkboxes, so a restricted role understands why. */
export function sharingExplanation(decision: SharingDecision, language: 'en' | 'he'): string {
  if (decision.allowed) {
    return floQualityWords.t('feedback.youChooseWhatShareAnything', undefined, language);
  }
  return floQualityWords.t(decision.reason === 'policy-off' ? 'feedback.workspaceNotAllowedShare' : 'feedback.roleCannotDisclose', undefined, language);
}
