/**
 * N-3: the words for each refusal code (English and Hebrew). Kept apart from refusalCodes.ts so the first screen's
 * bundle does not carry them: refusalCodes.ts loads this file in the background as soon as it is first used.
 */
import { refusalsRows } from '../locales/both/refusals';
import type { RefusalEntry } from './refusalCodes';
import { refusals } from '../locales/areas/refusals';
import refusalsHebrew from '../locales/he/refusals.json';
import { registerAreaText } from '../locales/table';

registerAreaText('he', refusals.name, refusalsHebrew);

type AreaRefusalId =
  | 'entityCapacityExceeded'
  | 'firmClientCapacityExceeded'
  | 'storageCapacityExceeded'
  | 'paymentsNotSetUp'
  | 'accountNotUsable';

function areaRefusal(id: AreaRefusalId, keepsServerWords = false): RefusalEntry {
  return {
    ...(keepsServerWords ? { keepsServerWords: true } : {}),
    en: {
      title: refusals.t(`${id}.title`, undefined, 'en'),
      remedy: refusals.t(`${id}.remedy`, undefined, 'en'),
    },
    he: {
      title: refusals.t(`${id}.title`, undefined, 'he'),
      remedy: refusals.t(`${id}.remedy`, undefined, 'he'),
    },
  };
}

export const REFUSAL_CODES: Readonly<Record<string, RefusalEntry>> = {
  LEGACY_AI_UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.remedy'].he } },
  INVALID_INPUT: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.INVALID_INPUT.title'].en, remedy: refusalsRows['refusalCodeWords.INVALID_INPUT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.INVALID_INPUT.title'].he, remedy: refusalsRows['refusalCodeWords.INVALID_INPUT.remedy'].he } },
  NOT_FOUND: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.NOT_FOUND.remedy'].he } },
  REPORT_NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That report is not available', remedy: 'Choose one of the available reports and try again.' },
    he: { title: '\u05d4\u05d3\u05d5\u05d7 \u05d4\u05d6\u05d4 \u05d0\u05d9\u05e0\u05d5 \u05d6\u05de\u05d9\u05df', remedy: '\u05d9\u05e9 \u05dc\u05d1\u05d7\u05d5\u05e8 \u05d0\u05d7\u05d3 \u05de\u05d4\u05d3\u05d5\u05d7\u05d5\u05ea \u05d4\u05d6\u05de\u05d9\u05e0\u05d9\u05dd \u05d5\u05dc\u05e0\u05e1\u05d5\u05ea \u05e9\u05d5\u05d1.' } },
  CONFLICT: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.CONFLICT.title'].en, remedy: refusalsRows['refusalCodeWords.CONFLICT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.CONFLICT.title'].he, remedy: refusalsRows['refusalCodeWords.CONFLICT.remedy'].he } },
  ALREADY_RESOLVED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.title'].en, remedy: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.title'].he, remedy: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.remedy'].he } },
  LINK_TARGET_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.remedy'].he } },
  ACCOUNT_NOT_FOUND: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.remedy'].he } },
  SERVER_NOT_CONFIGURED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.title'].en, remedy: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.title'].he, remedy: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.remedy'].he } },
  PAYMENTS_NOT_SET_UP: areaRefusal('paymentsNotSetUp'),
  ROLE_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ROLE_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ROLE_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ROLE_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ROLE_REQUIRED.remedy'].he } },
  FORBIDDEN: {
    en: { title: refusalsRows['refusalCodeWords.FORBIDDEN.title'].en, remedy: refusalsRows['refusalCodeWords.FORBIDDEN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.FORBIDDEN.title'].he, remedy: refusalsRows['refusalCodeWords.FORBIDDEN.remedy'].he } },
  PERIOD_LOCKED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.PERIOD_LOCKED.title'].en, remedy: refusalsRows['refusalCodeWords.PERIOD_LOCKED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PERIOD_LOCKED.title'].he, remedy: refusalsRows['refusalCodeWords.PERIOD_LOCKED.remedy'].he } },
  EXECUTION_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.remedy'].he } },
  GRANT_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.GRANT_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.GRANT_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.GRANT_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.GRANT_REQUIRED.remedy'].he } },
  GRANT_INACTIVE: {
    en: { title: refusalsRows['refusalCodeWords.GRANT_INACTIVE.title'].en, remedy: refusalsRows['refusalCodeWords.GRANT_INACTIVE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.GRANT_INACTIVE.title'].he, remedy: refusalsRows['refusalCodeWords.GRANT_INACTIVE.remedy'].he } },
  WORKSPACE_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.remedy'].he } },
  UNAUTHENTICATED: {
    en: { title: refusalsRows['refusalCodeWords.UNAUTHENTICATED.title'].en, remedy: refusalsRows['refusalCodeWords.UNAUTHENTICATED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNAUTHENTICATED.title'].he, remedy: refusalsRows['refusalCodeWords.UNAUTHENTICATED.remedy'].he } },
  RATE_LIMIT_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.remedy'].he } },
  NOT_A_MEMBER: {
    en: { title: refusalsRows['refusalCodeWords.NOT_A_MEMBER.title'].en, remedy: refusalsRows['refusalCodeWords.NOT_A_MEMBER.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.NOT_A_MEMBER.title'].he, remedy: refusalsRows['refusalCodeWords.NOT_A_MEMBER.remedy'].he } },
  DUPLICATE_RECORD: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.title'].en, remedy: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.title'].he, remedy: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.remedy'].he } },
  WORKSPACE_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.remedy'].he } },
  ACCOUNT_NOT_USABLE: areaRefusal('accountNotUsable'),
  PERSON_ONLY: {
    en: { title: refusalsRows['refusalCodeWords.PERSON_ONLY.title'].en, remedy: refusalsRows['refusalCodeWords.PERSON_ONLY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PERSON_ONLY.title'].he, remedy: refusalsRows['refusalCodeWords.PERSON_ONLY.remedy'].he } },
  PAYMENT_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.remedy'].he } },
  BAD_GROUP: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.BAD_GROUP.title'].en, remedy: refusalsRows['refusalCodeWords.BAD_GROUP.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.BAD_GROUP.title'].he, remedy: refusalsRows['refusalCodeWords.BAD_GROUP.remedy'].he } },
  WORKSPACE_SCOPE: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.remedy'].he } },
  QUOTA_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.remedy'].he } },
  UNSAFE_WEBHOOK_TARGET: {
    en: { title: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.title'].en, remedy: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.title'].he, remedy: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.remedy'].he } },
  TWO_STEP_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.remedy'].he } },
  OVER_BUDGET: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.OVER_BUDGET.title'].en, remedy: refusalsRows['refusalCodeWords.OVER_BUDGET.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.OVER_BUDGET.title'].he, remedy: refusalsRows['refusalCodeWords.OVER_BUDGET.remedy'].he } },
  INVALID_OPERATION_ID: {
    en: { title: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.title'].en, remedy: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.title'].he, remedy: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.remedy'].he } },
  WORKSPACE_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.remedy'].he } },
  UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.UNAVAILABLE.remedy'].he } },
  PLAN_CAPACITY_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.remedy'].he } },
  ENTITY_CAPACITY_EXCEEDED: areaRefusal('entityCapacityExceeded'),
  FIRM_CLIENT_CAPACITY_EXCEEDED: areaRefusal('firmClientCapacityExceeded'),
  STORAGE_CAPACITY_EXCEEDED: areaRefusal('storageCapacityExceeded'),
  CONNECTION_IDENTITY_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.remedy'].he } },
  COMMAND_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.remedy'].he } },
  TURN_NOT_READY: {
    en: { title: refusalsRows['refusalCodeWords.TURN_NOT_READY.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_NOT_READY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_NOT_READY.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_NOT_READY.remedy'].he } },
  TURN_IN_PROGRESS: {
    en: { title: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.remedy'].he } },
  TURN_UNCERTAIN: {
    en: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.remedy'].he },
    byScope: {
      sandbox: {
        en: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.remedy'].en },
        he: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.remedy'].he },
      },
    },
  },
  TURN_EXPIRED: {
    en: { title: refusalsRows['refusalCodeWords.TURN_EXPIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_EXPIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_EXPIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_EXPIRED.remedy'].he } },
  TURN_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.TURN_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_MISMATCH.remedy'].he } },
  TURN_ID_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.remedy'].he } },
  TURN_LIMIT: {
    en: { title: refusalsRows['refusalCodeWords.TURN_LIMIT.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_LIMIT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_LIMIT.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_LIMIT.remedy'].he } },
  ASSISTANT_MODEL_UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.remedy'].he } },
  ASSISTANT_LIMIT_REACHED: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.remedy'].he } },
  ASSISTANT_FAILED_TODAY: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.remedy'].he } },
  ADMIN_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.remedy'].he } },
  ADMIN_STEP_UP_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.remedy'].he } },
  // RCC-1: a report filter that cannot be honoured is refused rather than ignored; the server's sentence names which one
  LABEL_UNSUPPORTED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.remedy'].he } },
  LABEL_AMBIGUOUS: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.remedy'].he } },
  LABEL_UNKNOWN: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.remedy'].he } },
  LABEL_SYNTAX: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_SYNTAX.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_SYNTAX.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_SYNTAX.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_SYNTAX.remedy'].he } },
  UNSUPPORTED_PARAMETER: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.title'].en, remedy: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.title'].he, remedy: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.remedy'].he } },
  VERIFIED_EMAIL_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.remedy'].he } },
  ASSISTANT_WORLD_SCOPE: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.remedy'].he } },
};

