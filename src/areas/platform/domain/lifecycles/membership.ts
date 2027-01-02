/**
 * Pure membership and credential lifecycle (spec section "3. Model checking the lifecycles").
 * States: invited, member with role, suspended, removed, deleted.
 * Events: invite, accept, demote, suspend, remove, delete, retry queued work, issue credential.
 *
 * No database calls, no I/O and no clock read: every event carries its own time (`at`) and the
 * caller reads time from the phase 0 Runtime clock. The two rules this machine must keep:
 *  - revoke then retry never runs the removed person's queued action;
 *  - no credential outlives its person's authority beyond the 5 second read window.
 */
import type { Role } from '../authz/types';

/** The accepted window for reads after authority ends; writes, money and credentials close at 0. */
export const AUTHORITY_READ_WINDOW_MS = 5_000;

export type MembershipStatus = 'invited' | 'member' | 'suspended' | 'removed' | 'deleted';

export type CredentialKind = 'session' | 'flo' | 'partner_app' | 'key';

export type CredentialUse = 'read' | 'write' | 'money' | 'credential';

export interface MembershipCredential {
  id: string;
  kind: CredentialKind;
  issuedAt: number;
  /** Highest role the credential was issued for; a demotion below it revokes the credential. */
  roleCeiling?: Role;
  revokedAt?: number | null;
}

export interface QueuedWorkItem {
  id: string;
  actorId: string;
  status: 'queued' | 'running' | 'done' | 'blocked_authz';
  attempts: number;
  code?: string;
  lastAttemptAt?: number;
}

export interface MembershipState {
  personId: string;
  status: MembershipStatus;
  role?: Role;
  invitedBy?: string;
  authorityEndedAt?: number | null;
  credentials: MembershipCredential[];
  queuedWork: QueuedWorkItem[];
  /** Every queued action that actually ran, in order. Used by tests to prove it ran at most once. */
  ranWorkIds: string[];
}

export type MembershipEvent =
  | { type: 'invite'; at: number; by: string; role: Role }
  | { type: 'accept'; at: number }
  | { type: 'demote'; at: number; role: Role }
  | { type: 'suspend'; at: number }
  | { type: 'remove'; at: number }
  | { type: 'delete'; at: number }
  | { type: 'issue_credential'; at: number; credential: MembershipCredential }
  | { type: 'retry_queued_work'; at: number; workId: string }
  | { type: 'queue_work'; at: number; workId: string };

const ROLE_RANK: Readonly<Record<Role, number>> = Object.freeze({
  viewer: 0, bookkeeper: 1, accountant: 2, owner: 3,
});

function rank(role: Role | undefined): number {
  return role ? ROLE_RANK[role] : -1;
}

function revokeLiveCredentials(credentials: readonly MembershipCredential[], at: number): MembershipCredential[] {
  return credentials.map(credential => (
    credential.revokedAt == null ? { ...credential, revokedAt: at } : { ...credential }
  ));
}

function revokeAboveRole(credentials: readonly MembershipCredential[], role: Role, at: number): MembershipCredential[] {
  return credentials.map(credential => (
    credential.revokedAt == null && credential.roleCeiling && rank(credential.roleCeiling) > rank(role)
      ? { ...credential, revokedAt: at }
      : { ...credential }
  ));
}

/** The initial state of a person who has not accepted yet: invited, with no credentials. */
export function initialMembership(personId: string): MembershipState {
  return {
    personId,
    status: 'invited',
    authorityEndedAt: null,
    credentials: [],
    queuedWork: [],
    ranWorkIds: [],
  };
}

function withWork(state: MembershipState, workId: string, change: (item: QueuedWorkItem) => QueuedWorkItem): MembershipState {
  return {
    ...state,
    queuedWork: state.queuedWork.map(item => (item.id === workId ? change(item) : item)),
  };
}

function blockQueuedWork(state: MembershipState, workId: string, at: number, code: string): MembershipState {
  return withWork(state, workId, item => {
    if (item.status !== 'queued' && item.status !== 'running') return item;
    return { ...item, status: 'blocked_authz', code, attempts: item.attempts + 1, lastAttemptAt: at };
  });
}

/**
 * Apply one event to a membership state. An event that is not valid from the current state leaves
 * the state unchanged (for example accepting a removed invite); the model test checks the states.
 */
export function applyMembershipEvent(state: MembershipState, event: MembershipEvent): MembershipState {
  switch (event.type) {
    case 'invite': {
      if (state.status !== 'invited') return state;
      return { ...state, status: 'invited', role: event.role, invitedBy: event.by };
    }
    case 'accept': {
      if (state.status !== 'invited' || !state.role) return state;
      return { ...state, status: 'member', authorityEndedAt: null };
    }
    case 'demote': {
      if (state.status !== 'member') return state;
      if (rank(event.role) >= rank(state.role)) return state;
      return {
        ...state,
        role: event.role,
        credentials: revokeAboveRole(state.credentials, event.role, event.at),
      };
    }
    case 'suspend': {
      if (state.status !== 'member' && state.status !== 'invited') return state;
      return {
        ...state,
        status: 'suspended',
        authorityEndedAt: event.at,
        credentials: revokeLiveCredentials(state.credentials, event.at),
        queuedWork: state.queuedWork.map(item => (
          item.status === 'queued' || item.status === 'running'
            ? { ...item, status: 'blocked_authz', code: 'ACCOUNT_SUSPENDED', attempts: item.attempts + 1, lastAttemptAt: event.at }
            : item
        )),
      };
    }
    case 'remove': {
      if (state.status !== 'member' && state.status !== 'suspended' && state.status !== 'invited') return state;
      return {
        ...state,
        status: 'removed',
        authorityEndedAt: event.at,
        credentials: revokeLiveCredentials(state.credentials, event.at),
        queuedWork: state.queuedWork.map(item => (
          item.status === 'queued' || item.status === 'running'
            ? { ...item, status: 'blocked_authz', code: 'NOT_A_MEMBER', attempts: item.attempts + 1, lastAttemptAt: event.at }
            : item
        )),
      };
    }
    case 'delete': {
      if (state.status === 'deleted') return state;
      return {
        ...state,
        status: 'deleted',
        authorityEndedAt: event.at,
        credentials: revokeLiveCredentials(state.credentials, event.at),
        queuedWork: state.queuedWork.map(item => (
          item.status === 'queued' || item.status === 'running'
            ? { ...item, status: 'blocked_authz', code: 'ACCOUNT_SUSPENDED', attempts: item.attempts + 1, lastAttemptAt: event.at }
            : item
        )),
      };
    }
    case 'issue_credential': {
      if (state.status !== 'member') return state;
      const live: MembershipCredential = { ...event.credential, issuedAt: event.at, revokedAt: null };
      return { ...state, credentials: [...state.credentials, live] };
    }
    case 'queue_work': {
      const item: QueuedWorkItem = { id: event.workId, actorId: state.personId, status: 'queued', attempts: 0 };
      return { ...state, queuedWork: [...state.queuedWork, item] };
    }
    case 'retry_queued_work': {
      const item = state.queuedWork.find(entry => entry.id === event.workId);
      if (!item) return state;
      if (item.status === 'done' || item.status === 'blocked_authz') return state;
      if (state.status !== 'member') {
        return blockQueuedWork(state, event.workId, event.at, state.status === 'suspended' || state.status === 'deleted' ? 'ACCOUNT_SUSPENDED' : 'NOT_A_MEMBER');
      }
      return {
        ...withWork(state, event.workId, entry => ({
          ...entry, status: 'done', attempts: entry.attempts + 1, lastAttemptAt: event.at,
        })),
        ranWorkIds: [...state.ranWorkIds, event.workId],
      };
    }
  }
}

export interface CredentialAuthorityResult {
  allowed: boolean;
  code?: 'CREDENTIAL_REVOKED' | 'ACCOUNT_SUSPENDED';
  /** True while a revoked credential is still inside the accepted 5 second read window. */
  readWindow?: boolean;
}

/**
 * Whether a credential may be used for this kind of call at `now`. When authority ends, reads stay
 * usable for at most AUTHORITY_READ_WINDOW_MS; writes, money and credential calls close at once.
 */
export function credentialAuthority(
  state: MembershipState,
  credentialId: string,
  now: number,
  use: CredentialUse,
): CredentialAuthorityResult {
  const credential = state.credentials.find(entry => entry.id === credentialId);
  if (!credential) return { allowed: false, code: 'CREDENTIAL_REVOKED' };
  const revokedAt = credential.revokedAt ?? (state.status === 'member' ? null : state.authorityEndedAt ?? null);
  if (revokedAt == null) {
    return state.status === 'member' ? { allowed: true } : { allowed: false, code: 'ACCOUNT_SUSPENDED' };
  }
  if (use === 'read' && now - revokedAt <= AUTHORITY_READ_WINDOW_MS) {
    return { allowed: true, readWindow: true };
  }
  return {
    allowed: false,
    code: state.status === 'suspended' || state.status === 'deleted' ? 'ACCOUNT_SUSPENDED' : 'CREDENTIAL_REVOKED',
  };
}

/** True when the person is a live member and a queued action may run now. */
export function mayRunQueuedWork(state: MembershipState): boolean {
  return state.status === 'member';
}
