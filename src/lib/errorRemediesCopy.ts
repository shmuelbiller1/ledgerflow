import { remediesRows } from '../locales/both/remedies';
import type { Language } from '../locales/config';
import type { BuiltInErrorRemedyRule, DescribedError } from './errorRemedies';

/**
 * The sentences a refusal is explained with, in every configured language (AI12-N3).
 *
 * Kept apart from the rules that classify a refusal so the two concerns are separate files: the
 * classifier is logic, this is copy. Every rule has a pair here, and the compiler enforces that a new
 * rule cannot be added without every language (the record is typed by `ErrorRemedyRule`).
 */

const RULES: readonly BuiltInErrorRemedyRule[] = [
  'billApprovalRole',
  'billApprovalSecondPerson',
  'billApprovalBeforePayment',
  'paymentStatus',
  'fieldNotAllowed',
  'lockedPeriod',
  'sessionEnded',
  'permission',
  'unreachable',
  'alreadyExists',
  'gone',
  'otherWorkspace',
  'unbalanced',
  'invalid',
];

type Row = Partial<Record<Language, string>> | undefined;
const row = (key: string): Row => (remediesRows as unknown as Record<string, Row>)[key];

function text(key: string, language: Language): string {
  const value = row(key)?.[language];
  return typeof value === 'string' && value.trim() ? value : (row(key)?.en ?? '');
}

function copyIn(language: Language): Record<BuiltInErrorRemedyRule, DescribedError> {
  const copy = {} as Record<BuiltInErrorRemedyRule, DescribedError>;
  for (const rule of RULES) {
    const id = `errorRemediesCopy.english.${rule}`;
    copy[rule] = {
      title: text(`${id}.title`, language),
      remedy: text(`${id}.remedy`, language),
    };
  }
  return copy;
}

function unknownIn(language: Language): DescribedError {
  return {
    title: text('errorRemediesCopy.unknown_en.title', language),
    remedy: text('errorRemediesCopy.unknown_en.remedy', language),
  };
}

export const ENGLISH: Record<BuiltInErrorRemedyRule, DescribedError> = copyIn('en');
export const HEBREW: Record<BuiltInErrorRemedyRule, DescribedError> = copyIn('he');
export const SPANISH: Record<BuiltInErrorRemedyRule, DescribedError> = copyIn('es');

export const UNKNOWN_EN: DescribedError = unknownIn('en');
export const UNKNOWN_HE: DescribedError = unknownIn('he');
export const UNKNOWN_ES: DescribedError = unknownIn('es');
