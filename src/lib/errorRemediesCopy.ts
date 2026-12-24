import { remediesRows } from '../locales/both/remedies';
import type { DescribedError, ErrorRemedyRule } from './errorRemedies';

/**
 * The sentences a refusal is explained with, in both languages (AI12-N3).
 *
 * Kept apart from the rules that classify a refusal so the two concerns are separate files: the
 * classifier is logic, this is copy. Every rule has a pair here, and the compiler enforces that a new
 * rule cannot be added without both languages (the record is typed by `ErrorRemedyRule`).
 */

export const ENGLISH: Record<ErrorRemedyRule, DescribedError> = {
  billApprovalRole: {
    title: remediesRows['errorRemediesCopy.english.billApprovalRole.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalRole.remedy'].en,
  },
  billApprovalSecondPerson: {
    title: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.remedy'].en,
  },
  billApprovalBeforePayment: {
    title: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.remedy'].en,
  },
  fieldNotAllowed: {
    title: remediesRows['errorRemediesCopy.english.fieldNotAllowed.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.fieldNotAllowed.remedy'].en,
  },
  lockedPeriod: {
    title: remediesRows['errorRemediesCopy.english.lockedPeriod.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.lockedPeriod.remedy'].en,
  },
  sessionEnded: {
    title: remediesRows['errorRemediesCopy.english.sessionEnded.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.sessionEnded.remedy'].en,
  },
  permission: {
    title: remediesRows['errorRemediesCopy.english.permission.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.permission.remedy'].en,
  },
  unreachable: {
    title: remediesRows['errorRemediesCopy.english.unreachable.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.unreachable.remedy'].en,
  },
  alreadyExists: {
    title: remediesRows['errorRemediesCopy.english.alreadyExists.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.alreadyExists.remedy'].en,
  },
  gone: {
    title: remediesRows['errorRemediesCopy.english.gone.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.gone.remedy'].en,
  },
  otherWorkspace: {
    title: remediesRows['errorRemediesCopy.english.otherWorkspace.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.otherWorkspace.remedy'].en,
  },
  unbalanced: {
    title: remediesRows['errorRemediesCopy.english.unbalanced.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.unbalanced.remedy'].en,
  },
  invalid: {
    // the refusal's own words are the useful part, so they are kept and quoted
    title: remediesRows['errorRemediesCopy.english.invalid.title'].en,
    remedy: remediesRows['errorRemediesCopy.english.invalid.remedy'].en,
  },
};

export const HEBREW: Record<ErrorRemedyRule, DescribedError> = {
  billApprovalRole: {
    title: remediesRows['errorRemediesCopy.english.billApprovalRole.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalRole.remedy'].he,
  },
  billApprovalSecondPerson: {
    title: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.remedy'].he,
  },
  billApprovalBeforePayment: {
    title: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.remedy'].he,
  },
  fieldNotAllowed: {
    title: remediesRows['errorRemediesCopy.english.fieldNotAllowed.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.fieldNotAllowed.remedy'].he,
  },
  lockedPeriod: {
    title: remediesRows['errorRemediesCopy.english.lockedPeriod.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.lockedPeriod.remedy'].he,
  },
  sessionEnded: {
    title: remediesRows['errorRemediesCopy.english.sessionEnded.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.sessionEnded.remedy'].he,
  },
  permission: {
    title: remediesRows['errorRemediesCopy.english.permission.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.permission.remedy'].he,
  },
  unreachable: {
    title: remediesRows['errorRemediesCopy.english.unreachable.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.unreachable.remedy'].he,
  },
  alreadyExists: {
    title: remediesRows['errorRemediesCopy.english.alreadyExists.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.alreadyExists.remedy'].he,
  },
  gone: {
    title: remediesRows['errorRemediesCopy.english.gone.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.gone.remedy'].he,
  },
  otherWorkspace: {
    title: remediesRows['errorRemediesCopy.english.otherWorkspace.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.otherWorkspace.remedy'].he,
  },
  unbalanced: {
    title: remediesRows['errorRemediesCopy.english.unbalanced.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.unbalanced.remedy'].he,
  },
  invalid: {
    title: remediesRows['errorRemediesCopy.english.invalid.title'].he,
    remedy: remediesRows['errorRemediesCopy.english.invalid.remedy'].he,
  },
};

export const SPANISH: Record<ErrorRemedyRule, DescribedError> = {
  billApprovalRole: {
    title: remediesRows['errorRemediesCopy.english.billApprovalRole.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalRole.remedy'].es,
  },
  billApprovalSecondPerson: {
    title: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalSecondPerson.remedy'].es,
  },
  billApprovalBeforePayment: {
    title: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.billApprovalBeforePayment.remedy'].es,
  },
  fieldNotAllowed: {
    title: remediesRows['errorRemediesCopy.english.fieldNotAllowed.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.fieldNotAllowed.remedy'].es,
  },
  lockedPeriod: {
    title: remediesRows['errorRemediesCopy.english.lockedPeriod.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.lockedPeriod.remedy'].es,
  },
  sessionEnded: {
    title: remediesRows['errorRemediesCopy.english.sessionEnded.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.sessionEnded.remedy'].es,
  },
  permission: {
    title: remediesRows['errorRemediesCopy.english.permission.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.permission.remedy'].es,
  },
  unreachable: {
    title: remediesRows['errorRemediesCopy.english.unreachable.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.unreachable.remedy'].es,
  },
  alreadyExists: {
    title: remediesRows['errorRemediesCopy.english.alreadyExists.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.alreadyExists.remedy'].es,
  },
  gone: {
    title: remediesRows['errorRemediesCopy.english.gone.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.gone.remedy'].es,
  },
  otherWorkspace: {
    title: remediesRows['errorRemediesCopy.english.otherWorkspace.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.otherWorkspace.remedy'].es,
  },
  unbalanced: {
    title: remediesRows['errorRemediesCopy.english.unbalanced.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.unbalanced.remedy'].es,
  },
  invalid: {
    title: remediesRows['errorRemediesCopy.english.invalid.title'].es,
    remedy: remediesRows['errorRemediesCopy.english.invalid.remedy'].es,
  },
};

export const UNKNOWN_EN: DescribedError = {
  title: remediesRows['errorRemediesCopy.unknown_en.title'].en,
  remedy: remediesRows['errorRemediesCopy.unknown_en.remedy'].en,
};

export const UNKNOWN_HE: DescribedError = {
  title: remediesRows['errorRemediesCopy.unknown_en.title'].he,
  remedy: remediesRows['errorRemediesCopy.unknown_en.remedy'].he,
};

export const UNKNOWN_ES: DescribedError = {
  title: remediesRows['errorRemediesCopy.unknown_en.title'].es,
  remedy: remediesRows['errorRemediesCopy.unknown_en.remedy'].es,
};
