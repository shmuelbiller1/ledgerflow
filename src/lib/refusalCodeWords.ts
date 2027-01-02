/**
 * N-3: the words for each refusal code (English and Hebrew). Kept apart from refusalCodes.ts so the first screen's
 * bundle does not carry them: refusalCodes.ts loads this file in the background as soon as it is first used.
 */
import { refusalsRows } from '../locales/both/refusals';
import type { RefusalEntry } from './refusalCodes';
import { refusals } from '../locales/areas/refusals';
import refusalsHebrew from '../locales/he/refusals.json';
import refusalsSpanish from '../locales/es/refusals.json';
import { registerAreaText } from '../locales/table';

registerAreaText('he', refusals.name, refusalsHebrew);
registerAreaText('es', refusals.name, refusalsSpanish);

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
    es: {
      title: refusals.t(`${id}.title`, undefined, 'es'),
      remedy: refusals.t(`${id}.remedy`, undefined, 'es'),
    },
  };
}

export const REFUSAL_CODES: Readonly<Record<string, RefusalEntry>> = {
  LEGACY_AI_UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.title'].es, remedy: refusalsRows['refusalCodeWords.LEGACY_AI_UNAVAILABLE.remedy'].es } },
  INVALID_INPUT: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.INVALID_INPUT.title'].en, remedy: refusalsRows['refusalCodeWords.INVALID_INPUT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.INVALID_INPUT.title'].he, remedy: refusalsRows['refusalCodeWords.INVALID_INPUT.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.INVALID_INPUT.title'].es, remedy: refusalsRows['refusalCodeWords.INVALID_INPUT.remedy'].es } },
  NOT_FOUND: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.NOT_FOUND.remedy'].es } },
  REPORT_NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That report is not available', remedy: 'Choose one of the available reports and try again.' },
    he: { title: '\u05d4\u05d3\u05d5\u05d7 \u05d4\u05d6\u05d4 \u05d0\u05d9\u05e0\u05d5 \u05d6\u05de\u05d9\u05df', remedy: '\u05d9\u05e9 \u05dc\u05d1\u05d7\u05d5\u05e8 \u05d0\u05d7\u05d3 \u05de\u05d4\u05d3\u05d5\u05d7\u05d5\u05ea \u05d4\u05d6\u05de\u05d9\u05e0\u05d9\u05dd \u05d5\u05dc\u05e0\u05e1\u05d5\u05ea \u05e9\u05d5\u05d1.' },
    es: { title: 'Ese informe no está disponible', remedy: 'Elige uno de los informes disponibles e inténtalo de nuevo.' } },
  CONFLICT: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.CONFLICT.title'].en, remedy: refusalsRows['refusalCodeWords.CONFLICT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.CONFLICT.title'].he, remedy: refusalsRows['refusalCodeWords.CONFLICT.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.CONFLICT.title'].es, remedy: refusalsRows['refusalCodeWords.CONFLICT.remedy'].es } },
  ALREADY_RESOLVED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.title'].en, remedy: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.title'].he, remedy: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.title'].es, remedy: refusalsRows['refusalCodeWords.ALREADY_RESOLVED.remedy'].es } },
  LINK_TARGET_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.LINK_TARGET_NOT_FOUND.remedy'].es } },
  ACCOUNT_NOT_FOUND: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.ACCOUNT_NOT_FOUND.remedy'].es } },
  SERVER_NOT_CONFIGURED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.title'].en, remedy: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.title'].he, remedy: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.title'].es, remedy: refusalsRows['refusalCodeWords.SERVER_NOT_CONFIGURED.remedy'].es } },
  PAYMENTS_NOT_SET_UP: areaRefusal('paymentsNotSetUp'),
  ROLE_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ROLE_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ROLE_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ROLE_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ROLE_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ROLE_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.ROLE_REQUIRED.remedy'].es } },
  FORBIDDEN: {
    en: { title: refusalsRows['refusalCodeWords.FORBIDDEN.title'].en, remedy: refusalsRows['refusalCodeWords.FORBIDDEN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.FORBIDDEN.title'].he, remedy: refusalsRows['refusalCodeWords.FORBIDDEN.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.FORBIDDEN.title'].es, remedy: refusalsRows['refusalCodeWords.FORBIDDEN.remedy'].es } },
  PERIOD_LOCKED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.PERIOD_LOCKED.title'].en, remedy: refusalsRows['refusalCodeWords.PERIOD_LOCKED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PERIOD_LOCKED.title'].he, remedy: refusalsRows['refusalCodeWords.PERIOD_LOCKED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PERIOD_LOCKED.title'].es, remedy: refusalsRows['refusalCodeWords.PERIOD_LOCKED.remedy'].es } },
  EXECUTION_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.EXECUTION_NOT_FOUND.remedy'].es } },
  GRANT_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.GRANT_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.GRANT_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.GRANT_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.GRANT_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.GRANT_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.GRANT_REQUIRED.remedy'].es } },
  GRANT_INACTIVE: {
    en: { title: refusalsRows['refusalCodeWords.GRANT_INACTIVE.title'].en, remedy: refusalsRows['refusalCodeWords.GRANT_INACTIVE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.GRANT_INACTIVE.title'].he, remedy: refusalsRows['refusalCodeWords.GRANT_INACTIVE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.GRANT_INACTIVE.title'].es, remedy: refusalsRows['refusalCodeWords.GRANT_INACTIVE.remedy'].es } },
  WORKSPACE_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.WORKSPACE_NOT_FOUND.remedy'].es } },
  UNAUTHENTICATED: {
    en: { title: refusalsRows['refusalCodeWords.UNAUTHENTICATED.title'].en, remedy: refusalsRows['refusalCodeWords.UNAUTHENTICATED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNAUTHENTICATED.title'].he, remedy: refusalsRows['refusalCodeWords.UNAUTHENTICATED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.UNAUTHENTICATED.title'].es, remedy: refusalsRows['refusalCodeWords.UNAUTHENTICATED.remedy'].es } },
  RATE_LIMIT_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.title'].es, remedy: refusalsRows['refusalCodeWords.RATE_LIMIT_EXCEEDED.remedy'].es } },
  NOT_A_MEMBER: {
    en: { title: refusalsRows['refusalCodeWords.NOT_A_MEMBER.title'].en, remedy: refusalsRows['refusalCodeWords.NOT_A_MEMBER.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.NOT_A_MEMBER.title'].he, remedy: refusalsRows['refusalCodeWords.NOT_A_MEMBER.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.NOT_A_MEMBER.title'].es, remedy: refusalsRows['refusalCodeWords.NOT_A_MEMBER.remedy'].es } },
  DUPLICATE_RECORD: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.title'].en, remedy: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.title'].he, remedy: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.title'].es, remedy: refusalsRows['refusalCodeWords.DUPLICATE_RECORD.remedy'].es } },
  WORKSPACE_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.title'].es, remedy: refusalsRows['refusalCodeWords.WORKSPACE_MISMATCH.remedy'].es } },
  ACCOUNT_NOT_USABLE: areaRefusal('accountNotUsable'),
  PERSON_ONLY: {
    en: { title: refusalsRows['refusalCodeWords.PERSON_ONLY.title'].en, remedy: refusalsRows['refusalCodeWords.PERSON_ONLY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PERSON_ONLY.title'].he, remedy: refusalsRows['refusalCodeWords.PERSON_ONLY.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PERSON_ONLY.title'].es, remedy: refusalsRows['refusalCodeWords.PERSON_ONLY.remedy'].es } },
  PAYMENT_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.PAYMENT_REQUIRED.remedy'].es } },
  BAD_GROUP: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.BAD_GROUP.title'].en, remedy: refusalsRows['refusalCodeWords.BAD_GROUP.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.BAD_GROUP.title'].he, remedy: refusalsRows['refusalCodeWords.BAD_GROUP.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.BAD_GROUP.title'].es, remedy: refusalsRows['refusalCodeWords.BAD_GROUP.remedy'].es } },
  WORKSPACE_SCOPE: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.title'].es, remedy: refusalsRows['refusalCodeWords.WORKSPACE_SCOPE.remedy'].es } },
  QUOTA_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.title'].es, remedy: refusalsRows['refusalCodeWords.QUOTA_EXCEEDED.remedy'].es } },
  UNSAFE_WEBHOOK_TARGET: {
    en: { title: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.title'].en, remedy: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.title'].he, remedy: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.title'].es, remedy: refusalsRows['refusalCodeWords.UNSAFE_WEBHOOK_TARGET.remedy'].es } },
  TWO_STEP_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.TWO_STEP_REQUIRED.remedy'].es } },
  OVER_BUDGET: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.OVER_BUDGET.title'].en, remedy: refusalsRows['refusalCodeWords.OVER_BUDGET.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.OVER_BUDGET.title'].he, remedy: refusalsRows['refusalCodeWords.OVER_BUDGET.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.OVER_BUDGET.title'].es, remedy: refusalsRows['refusalCodeWords.OVER_BUDGET.remedy'].es } },
  INVALID_OPERATION_ID: {
    en: { title: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.title'].en, remedy: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.title'].he, remedy: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.title'].es, remedy: refusalsRows['refusalCodeWords.INVALID_OPERATION_ID.remedy'].es } },
  WORKSPACE_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.WORKSPACE_REQUIRED.remedy'].es } },
  UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.UNAVAILABLE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.UNAVAILABLE.title'].es, remedy: refusalsRows['refusalCodeWords.UNAVAILABLE.remedy'].es } },
  PLAN_CAPACITY_EXCEEDED: {
    en: { title: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.title'].en, remedy: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.title'].he, remedy: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.title'].es, remedy: refusalsRows['refusalCodeWords.PLAN_CAPACITY_EXCEEDED.remedy'].es } },
  ENTITY_CAPACITY_EXCEEDED: areaRefusal('entityCapacityExceeded'),
  FIRM_CLIENT_CAPACITY_EXCEEDED: areaRefusal('firmClientCapacityExceeded'),
  STORAGE_CAPACITY_EXCEEDED: areaRefusal('storageCapacityExceeded'),
  CONNECTION_IDENTITY_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.title'].es, remedy: refusalsRows['refusalCodeWords.CONNECTION_IDENTITY_MISMATCH.remedy'].es } },
  COMMAND_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.COMMAND_NOT_FOUND.remedy'].es } },
  TURN_NOT_READY: {
    en: { title: refusalsRows['refusalCodeWords.TURN_NOT_READY.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_NOT_READY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_NOT_READY.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_NOT_READY.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_NOT_READY.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_NOT_READY.remedy'].es } },
  TURN_IN_PROGRESS: {
    en: { title: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_IN_PROGRESS.remedy'].es } },
  TURN_UNCERTAIN: {
    en: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.remedy'].es },
    byScope: {
      sandbox: {
        en: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.remedy'].en },
        he: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.remedy'].he },
        es: { title: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_UNCERTAIN.sandbox.remedy'].es },
      },
    },
  },
  TURN_EXPIRED: {
    en: { title: refusalsRows['refusalCodeWords.TURN_EXPIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_EXPIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_EXPIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_EXPIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_EXPIRED.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_EXPIRED.remedy'].es } },
  TURN_MISMATCH: {
    en: { title: refusalsRows['refusalCodeWords.TURN_MISMATCH.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_MISMATCH.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_MISMATCH.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_MISMATCH.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_MISMATCH.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_MISMATCH.remedy'].es } },
  TURN_ID_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_ID_REQUIRED.remedy'].es } },
  TURN_LIMIT: {
    en: { title: refusalsRows['refusalCodeWords.TURN_LIMIT.title'].en, remedy: refusalsRows['refusalCodeWords.TURN_LIMIT.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.TURN_LIMIT.title'].he, remedy: refusalsRows['refusalCodeWords.TURN_LIMIT.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.TURN_LIMIT.title'].es, remedy: refusalsRows['refusalCodeWords.TURN_LIMIT.remedy'].es } },
  ASSISTANT_MODEL_UNAVAILABLE: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.title'].es, remedy: refusalsRows['refusalCodeWords.ASSISTANT_MODEL_UNAVAILABLE.remedy'].es } },
  ASSISTANT_LIMIT_REACHED: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.title'].es, remedy: refusalsRows['refusalCodeWords.ASSISTANT_LIMIT_REACHED.remedy'].es } },
  ASSISTANT_FAILED_TODAY: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.title'].es, remedy: refusalsRows['refusalCodeWords.ASSISTANT_FAILED_TODAY.remedy'].es } },
  ADMIN_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.ADMIN_REQUIRED.remedy'].es } },
  ADMIN_STEP_UP_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.ADMIN_STEP_UP_REQUIRED.remedy'].es } },
  FIELD_NOT_ALLOWED: {
    en: { title: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.title'].en, remedy: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.title'].he, remedy: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.title'].es, remedy: refusalsRows['refusalCodeWords.FIELD_NOT_ALLOWED.remedy'].es } },
  PRINCIPAL_NOT_ALLOWED: {
    en: { title: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.title'].en, remedy: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.title'].he, remedy: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.title'].es, remedy: refusalsRows['refusalCodeWords.PRINCIPAL_NOT_ALLOWED.remedy'].es } },
  ACTION_UNDECLARED: {
    en: { title: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.title'].en, remedy: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.title'].he, remedy: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.title'].es, remedy: refusalsRows['refusalCodeWords.ACTION_UNDECLARED.remedy'].es } },
  // RCC-1: a report filter that cannot be honoured is refused rather than ignored; the server's sentence names which one
  LABEL_UNSUPPORTED: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.title'].es, remedy: refusalsRows['refusalCodeWords.LABEL_UNSUPPORTED.remedy'].es } },
  LABEL_AMBIGUOUS: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.title'].es, remedy: refusalsRows['refusalCodeWords.LABEL_AMBIGUOUS.remedy'].es } },
  LABEL_UNKNOWN: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.title'].es, remedy: refusalsRows['refusalCodeWords.LABEL_UNKNOWN.remedy'].es } },
  LABEL_SYNTAX: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.LABEL_SYNTAX.title'].en, remedy: refusalsRows['refusalCodeWords.LABEL_SYNTAX.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.LABEL_SYNTAX.title'].he, remedy: refusalsRows['refusalCodeWords.LABEL_SYNTAX.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.LABEL_SYNTAX.title'].es, remedy: refusalsRows['refusalCodeWords.LABEL_SYNTAX.remedy'].es } },
  UNSUPPORTED_PARAMETER: { keepsServerWords: true,
    en: { title: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.title'].en, remedy: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.title'].he, remedy: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.title'].es, remedy: refusalsRows['refusalCodeWords.UNSUPPORTED_PARAMETER.remedy'].es } },
  VERIFIED_EMAIL_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.VERIFIED_EMAIL_REQUIRED.remedy'].es } },
  ASSISTANT_WORLD_SCOPE: {
    en: { title: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.title'].en, remedy: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.title'].he, remedy: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.title'].es, remedy: refusalsRows['refusalCodeWords.ASSISTANT_WORLD_SCOPE.remedy'].es } },
  INVALID_DATE: {
    en: { title: refusalsRows['refusalCodeWords.INVALID_DATE.title'].en, remedy: refusalsRows['refusalCodeWords.INVALID_DATE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.INVALID_DATE.title'].he, remedy: refusalsRows['refusalCodeWords.INVALID_DATE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.INVALID_DATE.title'].es, remedy: refusalsRows['refusalCodeWords.INVALID_DATE.remedy'].es } },
  UNKNOWN_CURRENCY: {
    en: { title: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.title'].en, remedy: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.title'].he, remedy: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.title'].es, remedy: refusalsRows['refusalCodeWords.UNKNOWN_CURRENCY.remedy'].es } },
  DUE_BEFORE_INVOICE_DATE: {
    en: { title: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.title'].en, remedy: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.title'].he, remedy: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.title'].es, remedy: refusalsRows['refusalCodeWords.DUE_BEFORE_INVOICE_DATE.remedy'].es } },
  EMPTY_JOURNAL_ENTRY: {
    en: { title: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.title'].en, remedy: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.title'].he, remedy: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.title'].es, remedy: refusalsRows['refusalCodeWords.EMPTY_JOURNAL_ENTRY.remedy'].es } },
  REVENUE_ACCOUNT_INVALID: {
    en: { title: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.title'].en, remedy: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.title'].he, remedy: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.title'].es, remedy: refusalsRows['refusalCodeWords.REVENUE_ACCOUNT_INVALID.remedy'].es } },
  CUSTOMER_REQUIRED: {
    en: { title: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.title'].en, remedy: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.title'].he, remedy: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.title'].es, remedy: refusalsRows['refusalCodeWords.CUSTOMER_REQUIRED.remedy'].es } },
  PARTY_NOT_FOUND: {
    en: { title: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.title'].en, remedy: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.remedy'].en },
    he: { title: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.title'].he, remedy: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.remedy'].he },
    es: { title: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.title'].es, remedy: refusalsRows['refusalCodeWords.PARTY_NOT_FOUND.remedy'].es } },
};

