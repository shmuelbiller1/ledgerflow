/**
 * Errors that say what to do (BO-07): the common causes of a failed save or load, in plain words,
 * each with the remedy. The technical message stays in the console for support.
 *
 * AI12-N3: the same sentences in Hebrew, so a person reading the app in Hebrew is told what happened
 * and what to do in the language they chose. Nothing about *which* refusal is which changed: the rules
 * and their order are the ones that already existed. The refusal's own words — an amount, a formula,
 * a field name — stay exactly as the server wrote them and are isolated inside the sentence.
 */
import { ENGLISH, HEBREW, SPANISH, UNKNOWN_EN, UNKNOWN_HE, UNKNOWN_ES } from './errorRemediesCopy';
import { isRtl, type Language } from '../locales/config';
import { remediesWords } from '../locales/both/remedies';
import { serverWords } from '../locales/serverAnswer';
import { describeRefusalCode, refusalCodeOf, refusalScopeOf } from './refusalCodes';

export interface DescribedError { title: string; remedy: string }

const DOING = {
  create: 'errorRemedies.doing.create', write: 'errorRemedies.doing.create', update: 'errorRemedies.doing.update',
  delete: 'errorRemedies.doing.delete', list: 'errorRemedies.doing.list', get: 'errorRemedies.doing.list',
} as const;

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message);
  return String(error ?? '');
}

/** U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE: keeps a server-written value's own reading order. */
const isolate = (value: string) => `\u2068${value}\u2069`;

/**
 * Which rule a refusal falls under. `null` means "none of the known causes", and the caller says so in
 * plain words with the operation it was doing.
 */
export type ErrorRemedyRule =
  | 'billApprovalRole'
  | 'billApprovalSecondPerson'
  | 'billApprovalBeforePayment'
  | 'paymentStatus'
  | 'paidDocumentEdit'
  | 'fieldNotAllowed'
  | 'lockedPeriod'
  | 'sessionEnded'
  | 'permission'
  | 'unreachable'
  | 'alreadyExists'
  | 'gone'
  | 'otherWorkspace'
  | 'unbalanced'
  | 'invalid';

/** The rules, in the order they are tried. Each entry is the pattern and the id it stands for. */
const RULES: ReadonlyArray<{ id: ErrorRemedyRule; test: RegExp }> = [
  // N-12: the three bill-approval refusals from src/server/services/billApprovalGuard.ts, checked
  // first so their own words are never swallowed by a broader rule below
  { id: 'billApprovalRole', test: /only owners and accountants approve or reject a bill/ },
  { id: 'billApprovalSecondPerson', test: /someone else approves a bill you entered/ },
  { id: 'billApprovalBeforePayment', test: /approved before it is paid/ },
  // Payment-derived status is owned by payment/credit/write-off records; a document save that tries to
  // set or change it is refused with this sentence (src/areas/accounting/server/documentMutationRules.ts).
  { id: 'paymentStatus', test: /payment status changes only when a payment/ },
  // A paid/partially paid/written-off document keeps its total, deposit and status once money is applied
  // (src/server/services/documentPostService.ts). Explain the reason and the next step.
  { id: 'paidDocumentEdit', test: /cannot change the (total|deposit) of a paid or partially paid|total cannot be less than the .*already paid, credited|credite?d or written off|cannot change a settled or written-off/ },
  { id: 'fieldNotAllowed', test: /field ".*" is not allowed|is not allowed on/ },
  { id: 'lockedPeriod', test: /lock(ed)? (date|period)|period is (locked|closed)|closed period|this period is locked|on or before the lock/ },
  { id: 'sessionEnded', test: /sign in required|unauthenticated|jwt|session (has )?expired|not signed in|\b401\b/ },
  { id: 'permission', test: /permission denied|row-level security|forbidden|requires (owner|an? )|not a member|insufficient|\b403\b|42501/ },
  { id: 'unreachable', test: /failed to fetch|networkerror|network request|offline|timed? ?out|econn|load failed/ },
  { id: 'alreadyExists', test: /duplicate key|already exists|23505|unique constraint/ },
  { id: 'gone', test: /not found|p0002|\b404\b|no longer exists/ },
  // AI12-N3: the workspace-scoped routes refuse a row from another workspace with their own sentence; it is
  // not a missing row and not a permission problem, so it gets the one instruction that ends it.
  { id: 'otherWorkspace', test: /not in the selected workspace|workspace mismatch|belongs to a different workspace/ },
  { id: 'unbalanced', test: /unbalanced|does not balance|debits.*credits/ },
  { id: 'invalid', test: /invalid|validation|must be|required|check constraint|zod/ },
];

/** The rule a refusal matches, or `null` when none of the known causes explains it. */
export function classifyError(error: unknown): ErrorRemedyRule | null {
  const m = serverWords(errorMessage(error)).toLowerCase();
  return RULES.find(rule => rule.test.test(m))?.id ?? null;
}




/**
 * The sentence pair for a refusal.
 *
 * `language` is optional so that every caller written before this change keeps the English it showed.
 * A caller that knows the selected language passes it and the same refusal is explained in Hebrew.
 */
export function describeError(error: unknown, operation?: string, language: Language = 'en'): DescribedError {
  const isHe = isRtl(language);
  const copy = language === 'he' ? HEBREW : language === 'es' ? SPANISH : ENGLISH;
  const unknown = language === 'he' ? UNKNOWN_HE : language === 'es' ? UNKNOWN_ES : UNKNOWN_EN;
  // N-3: a refusal the server coded (PERIOD_LOCKED, ROLE_REQUIRED…) is explained by its code, not guessed from wording
  const coded = describeRefusalCode(refusalCodeOf(error), errorMessage(error), language, refusalScopeOf(error));
  if (coded) return coded;
  const rule = classifyError(error);
  if (!rule) {
    const doing = DOING[(operation?.toLowerCase() ?? '') as keyof typeof DOING];
    return doing ? { title: remediesWords.t(doing, undefined, language), remedy: unknown.remedy } : { ...unknown };
  }
  const described = copy[rule] ?? ENGLISH[rule];
  if (rule !== 'invalid') return { ...described };
  // Invalid: the server's own words are the instruction, so they are quoted as written (isolated for direction).
  const detail = isolate(errorMessage(error).slice(0, 140));
  return isHe
    ? { title: described.title, remedy: `${detail} — ${described.remedy}` }
    : { title: described.title, remedy: `${errorMessage(error).slice(0, 140)}. ${described.remedy}` };
}

/** Every rule a refusal can fall under, for tests and for a screen that lists the common causes. */
export function errorRemedyRules(): ErrorRemedyRule[] {
  return RULES.map(rule => rule.id);
}
