import { refusalsRows } from '../locales/both/refusals';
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
    title: refusalsRows['errorRemediesCopy.english.billApprovalRole.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalRole.remedy'].en,
  },
  billApprovalSecondPerson: {
    title: refusalsRows['errorRemediesCopy.english.billApprovalSecondPerson.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalSecondPerson.remedy'].en,
  },
  billApprovalBeforePayment: {
    title: refusalsRows['errorRemediesCopy.english.billApprovalBeforePayment.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalBeforePayment.remedy'].en,
  },
  fieldNotAllowed: {
    title: refusalsRows['errorRemediesCopy.english.fieldNotAllowed.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.fieldNotAllowed.remedy'].en,
  },
  lockedPeriod: {
    title: refusalsRows['errorRemediesCopy.english.lockedPeriod.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.lockedPeriod.remedy'].en,
  },
  sessionEnded: {
    title: refusalsRows['errorRemediesCopy.english.sessionEnded.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.sessionEnded.remedy'].en,
  },
  permission: {
    title: refusalsRows['errorRemediesCopy.english.permission.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.permission.remedy'].en,
  },
  unreachable: {
    title: refusalsRows['errorRemediesCopy.english.unreachable.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.unreachable.remedy'].en,
  },
  alreadyExists: {
    title: refusalsRows['errorRemediesCopy.english.alreadyExists.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.alreadyExists.remedy'].en,
  },
  gone: {
    title: refusalsRows['errorRemediesCopy.english.gone.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.gone.remedy'].en,
  },
  otherWorkspace: {
    title: refusalsRows['errorRemediesCopy.english.otherWorkspace.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.otherWorkspace.remedy'].en,
  },
  unbalanced: {
    title: refusalsRows['errorRemediesCopy.english.unbalanced.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.unbalanced.remedy'].en,
  },
  invalid: {
    // the refusal's own words are the useful part, so they are kept and quoted
    title: refusalsRows['errorRemediesCopy.english.invalid.title'].en,
    remedy: refusalsRows['errorRemediesCopy.english.invalid.remedy'].en,
  },
};

export const HEBREW: Record<ErrorRemedyRule, DescribedError> = {
  billApprovalRole: {
    title: refusalsRows['errorRemediesCopy.english.billApprovalRole.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalRole.remedy'].he,
  },
  billApprovalSecondPerson: {
    title: refusalsRows['errorRemediesCopy.english.billApprovalSecondPerson.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalSecondPerson.remedy'].he,
  },
  billApprovalBeforePayment: {
    title: refusalsRows['errorRemediesCopy.english.billApprovalBeforePayment.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.billApprovalBeforePayment.remedy'].he,
  },
  fieldNotAllowed: {
    title: refusalsRows['errorRemediesCopy.english.fieldNotAllowed.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.fieldNotAllowed.remedy'].he,
  },
  lockedPeriod: {
    title: refusalsRows['errorRemediesCopy.english.lockedPeriod.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.lockedPeriod.remedy'].he,
  },
  sessionEnded: {
    title: refusalsRows['errorRemediesCopy.english.sessionEnded.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.sessionEnded.remedy'].he,
  },
  permission: {
    title: refusalsRows['errorRemediesCopy.english.permission.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.permission.remedy'].he,
  },
  unreachable: {
    title: refusalsRows['errorRemediesCopy.english.unreachable.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.unreachable.remedy'].he,
  },
  alreadyExists: {
    title: refusalsRows['errorRemediesCopy.english.alreadyExists.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.alreadyExists.remedy'].he,
  },
  gone: {
    title: refusalsRows['errorRemediesCopy.english.gone.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.gone.remedy'].he,
  },
  otherWorkspace: {
    title: refusalsRows['errorRemediesCopy.english.otherWorkspace.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.otherWorkspace.remedy'].he,
  },
  unbalanced: {
    title: refusalsRows['errorRemediesCopy.english.unbalanced.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.unbalanced.remedy'].he,
  },
  invalid: {
    title: refusalsRows['errorRemediesCopy.english.invalid.title'].he,
    remedy: refusalsRows['errorRemediesCopy.english.invalid.remedy'].he,
  },
};

export const UNKNOWN_EN: DescribedError = {
  title: refusalsRows['errorRemediesCopy.unknown_en.title'].en,
  remedy: refusalsRows['errorRemediesCopy.unknown_en.remedy'].en,
};

export const UNKNOWN_HE: DescribedError = {
  title: refusalsRows['errorRemediesCopy.unknown_en.title'].he,
  remedy: refusalsRows['errorRemediesCopy.unknown_en.remedy'].he,
};
