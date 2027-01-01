/**
 * The four core types of the permission redesign (spec "Core model").
 * The pure parts live here; nothing else may define its own version of them.
 */

export type PrincipalKind =
  | 'person'
  | 'platform_admin'
  | 'flo'
  | 'partner_app'
  | 'connection_key'
  | 'api_key'
  | 'system_job'
  | 'provider_webhook'
  | 'public_link'
  | 'anonymous';

export type Role = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

export type ActionId = string;

export interface Principal {
  kind: PrincipalKind;
  id: string;
  /** The person a delegated credential acts for (Flo, partner, key issuer). */
  actingFor?: string;
  /** Set for every credential that belongs to one workspace. */
  boundWorkspaceId?: string;
  /** Session id, token jti, grant id, key id: what a revoker ends. */
  credentialId: string;
  /** Epoch ms. */
  credentialIssuedAt: number;
  ceiling?: { role?: Role; scopes?: string[]; operations?: string[]; fields?: string[] };
  assurance: { aal: 'aal1' | 'aal2' | 'none'; authTime?: number; stepUpAt?: number };
}

export interface AuthzRequest {
  /** e.g. 'vendor.bank_details.set'. */
  action: ActionId;
  principal: Principal;
  /** null only for actions whose tenant rule is 'none' or 'person'. */
  workspaceId: string | null;
  /** The record acted on, loaded by the caller. */
  target?: TargetRef;
  /** Every record acted on when one request covers more than one (for example every bill in a payout run). */
  targets?: TargetRef[];
  /** Input field paths present, for field actions. */
  fields?: string[];
  /** Extra facts an action's declaration names, e.g. amountMinor. */
  facts?: Record<string, unknown>;
}

export interface TargetRef {
  table: string;
  id: string;
  workspaceId: string | null;
  ownerUid?: string;
}

export type RefusalCode =
  | 'UNAUTHENTICATED'
  | 'ACTION_UNDECLARED'
  | 'PRINCIPAL_NOT_ALLOWED'
  | 'PERSON_ONLY'
  | 'CREDENTIAL_REVOKED'
  | 'CREDENTIAL_EXPIRED'
  | 'ACCOUNT_SUSPENDED'
  | 'WORKSPACE_SCOPE'
  | 'WORKSPACE_NOT_FOUND'
  | 'NOT_A_MEMBER'
  | 'ROLE_REQUIRED'
  | 'SCOPE_REQUIRED'
  | 'FIELD_NOT_ALLOWED'
  | 'TARGET_NOT_FOUND'
  | 'TWO_STEP_REQUIRED'
  | 'RECENT_SIGN_IN_REQUIRED'
  | 'ADMIN_STEP_UP_REQUIRED'
  | 'WORKSPACE_FROZEN'
  | 'AUTOMATION_STOPPED'
  | 'PLAN_LIMIT'
  | 'INVITER_NOT_AUTHORIZED'
  | 'SENDER_NOT_BOUND'
  | 'LINK_INVALID'
  | 'AUTHZ_UNAVAILABLE'
  | 'effects-exceeded';

export type RefusalStatus = 400 | 401 | 403 | 404 | 409 | 423 | 500 | 503;

/** HTTP status kept per refusal code. WORKSPACE_FROZEN stays 403 until the app handles 423. */
export const REFUSAL_STATUS: Readonly<Record<RefusalCode, RefusalStatus>> = Object.freeze({
  UNAUTHENTICATED: 401,
  ACTION_UNDECLARED: 403,
  PRINCIPAL_NOT_ALLOWED: 403,
  PERSON_ONLY: 403,
  CREDENTIAL_REVOKED: 401,
  CREDENTIAL_EXPIRED: 401,
  ACCOUNT_SUSPENDED: 403,
  WORKSPACE_SCOPE: 403,
  WORKSPACE_NOT_FOUND: 404,
  NOT_A_MEMBER: 403,
  ROLE_REQUIRED: 403,
  SCOPE_REQUIRED: 403,
  FIELD_NOT_ALLOWED: 403,
  TARGET_NOT_FOUND: 404,
  TWO_STEP_REQUIRED: 403,
  RECENT_SIGN_IN_REQUIRED: 403,
  ADMIN_STEP_UP_REQUIRED: 403,
  WORKSPACE_FROZEN: 403,
  AUTOMATION_STOPPED: 409,
  PLAN_LIMIT: 403,
  INVITER_NOT_AUTHORIZED: 403,
  SENDER_NOT_BOUND: 400,
  LINK_INVALID: 404,
  AUTHZ_UNAVAILABLE: 503,
  'effects-exceeded': 500,
});

export interface DecisionFacts {
  role?: Role;
  workspaceId?: string | null;
  fieldGroups?: string[];
  [key: string]: unknown;
}

export type Decision =
  | { allow: true; action: ActionId; role?: Role; checkedAt: number; facts: DecisionFacts }
  | { allow: false; action: ActionId; code: RefusalCode; status: RefusalStatus; reason: string };

export type AllowDecision = Extract<Decision, { allow: true }>;
export type RefuseDecision = Extract<Decision, { allow: false }>;

export function refusal(
  action: ActionId,
  code: RefusalCode,
  reason: string,
  status: RefusalStatus = REFUSAL_STATUS[code],
): RefuseDecision {
  return { allow: false, action, code, status, reason };
}

export const ROLE_RANK: Readonly<Record<Role, number>> = Object.freeze({
  viewer: 0,
  bookkeeper: 1,
  accountant: 2,
  owner: 3,
});

/** The lower of a live role and a credential's role ceiling. */
export function lowerRole(live: Role, ceiling: Role | undefined): Role {
  if (!ceiling) return live;
  return ROLE_RANK[ceiling] < ROLE_RANK[live] ? ceiling : live;
}
