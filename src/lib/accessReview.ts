/**
 * Access review (BJ-03 / C-35): one row per person in the workspace — what they may do, when they
 * last entered, what two-step login covers, and when their role last changed. Read-only: it reads
 * the audit trail the browser already has and never changes a role, a person or a table.
 *
 * Two limits, said on the screen as well as here:
 * - The audit trail in this app loads the newest 500 entries of the workspace
 *   (`LEDGER_COLLECTIONS.auditLogs`). "No sign-in found" therefore means "not in the entries shown",
 *   never "never signed in".
 * - Whether another person has an authenticator app is data of the sign-in service; this app can
 *   only read the signed-in person's own. When the workspace requires two-step login for everyone,
 *   a sign-in recorded after that rule was turned on proves the person passed it — that inference is
 *   the only cross-person evidence the browser holds, and it is named as an inference, never a
 *   reading of their account.
 */
import { auditTime } from './auditTime';
import { workspaceRole } from '../areas/platform/domain/workspaceMembership';
import { workspaceMemberIds } from '../areas/platform/domain/workspaceRoster';
import { BRAND } from '../config/brand';
import type { ApprovalDelegate } from './approvalDelegation';
import { peopleShared } from '../locales/areas/people-shared';

export type AccessRole = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';

export const ACCESS_ROLE_LABELS: Record<AccessRole, string> = {
  get owner() { return peopleShared.t('accessReview.owner'); },
  get accountant() { return peopleShared.t('accessReview.accountant'); },
  get bookkeeper() { return peopleShared.t('accessReview.bookkeeper'); },
  get viewer() { return peopleShared.t('accessReview.viewer'); },
};

/** Anything stored in the roles map that is not one of the four roles gets no more than read-only. */
export function accessRole(value: unknown): AccessRole {
  return value === 'owner' || value === 'accountant' || value === 'bookkeeper' || value === 'viewer' ? value : 'viewer';
}

/** The details of an audit entry: a description, or the fields a server or client entry carries. */
export type AuditDetails = string | { description?: unknown; [key: string]: unknown } | null | undefined;

/** The parts of an audit entry this reads; the same shape the Audit Trail screen shows. */
export interface AccessAuditEntry {
  action?: string;
  uid?: string;
  userEmail?: string;
  timestamp?: string | number | { toDate(): Date };
  details?: AuditDetails;
}

function detail(entry: AccessAuditEntry, key: string): string | null {
  const details = entry.details;
  if (!details || typeof details !== 'object') return null;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' && value ? value : null;
}

export type TwoStepState =
  /** the workspace requires two-step login and this person signed in after the rule took effect */
  | 'required-on'
  /** the workspace requires it, but no later sign-in of this person is in the entries shown */
  | 'required-no-signin'
  /** this is the reader and their own account has a verified authenticator */
  | 'self-on'
  /** this is the reader and their own account has none */
  | 'self-off'
  /** this is the reader but their own status could not be read */
  | 'self-unknown'
  /** authoritative server check confirmed a verified authenticator on this member's account (S-21) */
  | 'member-on'
  /** authoritative server check confirmed no verified authenticator on this member's account (S-21) */
  | 'member-off'
  /** no workspace rule, and another person's authenticator status is not readable from this app */
  | 'not-visible';

export const TWO_STEP_LABELS: Record<TwoStepState, string> = {
  get 'required-on'() { return peopleShared.t('accessReview.signedSinceWorkspaceRequired'); },
  get 'required-no-signin'() { return peopleShared.t('accessReview.requiredWorkspaceNoLaterSign'); },
  get 'self-on'() { return peopleShared.t('accessReview.yourAccount'); },
  get 'self-off'() { return peopleShared.t('accessReview.offYourAccount'); },
  get 'self-unknown'() { return peopleShared.t('accessReview.couldNotReadYourAccount'); },
  get 'member-on'() { return peopleShared.t('accessReview.verifiedServer'); },
  get 'member-off'() { return peopleShared.t('accessReview.offCheckedServer'); },
  get 'not-visible'() { return peopleShared.t('accessReview.onlyPersonCanSee'); },
};

export interface MemberSecurityOverride {
  email?: string | null;
  lastSignInAt?: string | null;
  mfaEnrolled?: boolean | null;
}

export interface AccessReviewInput {
  /** the workspace creator: always an owner, whether or not the roles map names them */
  ownerUid: string;
  /** Undefined only for a legacy workspace with no members array; roles are then the fallback. */
  members?: readonly string[];
  roles: Readonly<Record<string, string>>;
  /** Explicit additional workspace owners; distinct from the platform-admin directory. */
  admins?: Readonly<Record<string, boolean>>;
  /** `workspace.requireTwoStep`: everyone in the workspace must use two-step login */
  requireTwoStep: boolean;
  auditLogs: readonly AccessAuditEntry[];
  /** the reader, so their own two-step status can be read from their own account */
  selfUid?: string;
  /** the reader's own verified authenticator: true/false, or null when it could not be read */
  selfTwoStep?: boolean | null;
  /** email per uid where the app can see one (the audit trail and presence records) */
  emails?: Readonly<Record<string, string>>;
  /** S-21: optional authoritative server-side sign-in & MFA snapshot per member uid */
  memberSecurity?: Readonly<Record<string, MemberSecurityOverride>>;
}

export interface AccessReviewRow {
  uid: string;
  email: string;
  role: AccessRole;
  isSelf: boolean;
  /** newest recorded entry into a session of this workspace, from the audit trail */
  lastSignInAt: Date | null;
  roleChangedAt: Date | null;
  roleChangedFrom: AccessRole | null;
  roleChangedTo: AccessRole | null;
  roleChangedBy: string | null;
  /** Retained in the row/CSV shape for compatibility; current active review rows are never role-only. */
  roleOnly: boolean;
  twoStep: TwoStepState;
}

/**
 * Everyone with access under the current membership rule: the owner and the member list, each once.
 * A roles map is a membership fallback only for legacy records with no members array. A stale role
 * key beside an explicit members array is not access and must not reappear in this review.
 */
export function accessPeople(input: Pick<AccessReviewInput, 'ownerUid' | 'members' | 'roles' | 'admins'>): string[] {
  return workspaceMemberIds({
    uid: input.ownerUid,
    members: Array.isArray(input.members) ? input.members : undefined,
    roles: input.roles,
    admins: input.admins,
  });
}

function newest(entries: readonly AccessAuditEntry[]): AccessAuditEntry | null {
  let best: AccessAuditEntry | null = null;
  let bestAt = -Infinity;
  for (const entry of entries) {
    const at = auditTime(entry);
    if (!at) continue;
    if (at.getTime() > bestAt) { best = entry; bestAt = at.getTime(); }
  }
  return best;
}

/** The email this person's own entries carry, newest first; empty when the loaded entries name none. */
export function personEmail(logs: readonly AccessAuditEntry[], uid: string): string {
  const own = newest(logs.filter(log => log.uid === uid && Boolean(log.userEmail)));
  return own?.userEmail || '';
}

/** The newest recorded sign-in of this person, or null when the loaded entries hold none. */
export function lastSignIn(logs: readonly AccessAuditEntry[], uid: string): Date | null {
  const entry = newest(logs.filter(log => log.action === 'USER_LOGIN' && log.uid === uid));
  return entry ? auditTime(entry) : null;
}

/** The newest role change of this person, from the audit entry the server writes (ROLE_CHANGE). */
export function lastRoleChange(logs: readonly AccessAuditEntry[], uid: string): AccessAuditEntry | null {
  return newest(logs.filter(log => log.action === 'ROLE_CHANGE' && detail(log as AccessAuditEntry, 'targetUid') === uid));
}

/** When two-step login for everyone was last turned on or off, as far as the loaded entries show. */
export function twoStepRuleChangedAt(logs: readonly AccessAuditEntry[]): Date | null {
  const entry = newest(logs.filter(log => log.action === 'TWO_STEP_REQUIREMENT_SET'));
  return entry ? auditTime(entry) : null;
}

function twoStepFor(input: AccessReviewInput, uid: string, signInAt: Date | null, ruleChangedAt: Date | null): TwoStepState {
  const isSelf = Boolean(input.selfUid) && input.selfUid === uid;
  const serverMfa = input.memberSecurity?.[uid]?.mfaEnrolled;
  if (input.requireTwoStep) {
    if (serverMfa === true) return 'member-on';
    if (serverMfa === false) return 'member-off';
    // The server and the database refuse a password-only session of every member once the rule is on,
    // so a sign-in recorded after it was turned on is proof the person passed two-step login.
    return ruleChangedAt && signInAt && signInAt.getTime() >= ruleChangedAt.getTime() ? 'required-on' : 'required-no-signin';
  }
  if (isSelf) {
    if (input.selfTwoStep === true) return 'self-on';
    if (input.selfTwoStep === false) return 'self-off';
    if (serverMfa === true) return 'member-on';
    if (serverMfa === false) return 'member-off';
    return 'self-unknown';
  }
  if (serverMfa === true) return 'member-on';
  if (serverMfa === false) return 'member-off';
  return 'not-visible';
}

function resolveMemberSignIn(auditSignIn: Date | null, serverIso: string | null | undefined): Date | null {
  const parsedServer = typeof serverIso === 'string' && serverIso.trim() ? new Date(serverIso) : null;
  const validServer = parsedServer && !Number.isNaN(parsedServer.getTime()) ? parsedServer : null;
  if (!auditSignIn) return validServer;
  if (!validServer) return auditSignIn;
  return validServer.getTime() > auditSignIn.getTime() ? validServer : auditSignIn;
}

/** One row per person, owner first, in the order the workspace lists them. */
export function accessReviewRows(input: AccessReviewInput): AccessReviewRow[] {
  const ruleChangedAt = twoStepRuleChangedAt(input.auditLogs);
  return accessPeople(input).map(uid => {
    const change = lastRoleChange(input.auditLogs, uid);
    const serverEntry = input.memberSecurity?.[uid];
    const auditSignIn = lastSignIn(input.auditLogs, uid);
    const signInAt = resolveMemberSignIn(auditSignIn, serverEntry?.lastSignInAt);
    const changeAt = change ? auditTime(change) : null;
    const serverEmail = typeof serverEntry?.email === 'string' && serverEntry.email.trim() ? serverEntry.email.trim() : '';
    return {
      uid,
      email: input.emails?.[uid] || serverEmail || personEmail(input.auditLogs, uid),
      role: accessRole(workspaceRole({ ...input, uid: input.ownerUid }, uid)),
      isSelf: Boolean(input.selfUid) && input.selfUid === uid,
      lastSignInAt: signInAt,
      roleChangedAt: changeAt,
      roleChangedFrom: change ? accessRole(detail(change, 'beforeRole')) : null,
      roleChangedTo: change ? accessRole(detail(change, 'afterRole')) : null,
      roleChangedBy: change ? (change.userEmail || change.uid || null) : null,
      roleOnly: false,
      twoStep: twoStepFor(input, uid, auditSignIn, ruleChangedAt),
    };
  });
}

/** The ISO day of a moment, in this browser's time zone (the same day an auditor reads on screen). */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const ACCESS_REVIEW_HEADERS = ['Person', 'Email', 'Role', 'Last sign-in', 'Two-step login', 'Role last changed', 'Role change', 'Changed by', 'Note'] as const;

export const AUDITOR_ACCESS_REVIEW_HEADERS = [
  ...ACCESS_REVIEW_HEADERS,
  'Two-person rule',
  'Delegates to',
  'Approves in place of',
  'Expired or inactive delegations',
] as const;

export interface AuditorAccessReviewOptions {
  twoPersonRule?: boolean;
  approvalDelegates?: readonly ApprovalDelegate[] | null;
  /** Civil day YYYY-MM-DD used to classify active vs expired delegations. */
  asOfDate: string;
}

/** CSV rows in the same order, and from the same rows, as the screen shows. Times are ISO for an auditor. */
export function accessReviewCsvRows(rows: readonly AccessReviewRow[]): string[][] {
  return rows.map(row => [
    row.uid,
    row.email,
    ACCESS_ROLE_LABELS[row.role],
    row.lastSignInAt ? row.lastSignInAt.toISOString() : 'Not in the recent audit entries',
    TWO_STEP_LABELS[row.twoStep],
    row.roleChangedAt ? row.roleChangedAt.toISOString() : 'No role change recorded',
    row.roleChangedFrom && row.roleChangedTo ? `${ACCESS_ROLE_LABELS[row.roleChangedFrom]} → ${ACCESS_ROLE_LABELS[row.roleChangedTo]}` : '',
    row.roleChangedBy || '',
    row.roleOnly ? 'Role on record; not in the workspace member list' : '',
  ]);
}

function delegationInactiveReason(
  delegate: ApprovalDelegate,
  byUid: ReadonlyMap<string, AccessReviewRow>,
  asOfDate: string,
): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(delegate.until) || delegate.until < asOfDate) return 'expired';
  const fromRow = byUid.get(delegate.from);
  if (!fromRow || fromRow.roleOnly || (fromRow.role !== 'owner' && fromRow.role !== 'accountant')) {
    return peopleShared.t('accessReview.delegatorNotActiveOwnerAccountant');
  }
  const toRow = byUid.get(delegate.to);
  if (!toRow || toRow.roleOnly || toRow.role === 'viewer') {
    return peopleShared.t('accessReview.delegateNotEligibleWriter');
  }
  return null;
}

function countEffectiveApprovers(
  rows: readonly AccessReviewRow[],
  delegates: readonly ApprovalDelegate[],
  byUid: ReadonlyMap<string, AccessReviewRow>,
  asOfDate: string,
): number {
  const activeIncomingUids = new Set<string>();
  for (const d of delegates) {
    if (delegationInactiveReason(d, byUid, asOfDate) === null) {
      activeIncomingUids.add(d.to);
    }
  }
  let count = 0;
  for (const row of rows) {
    if (row.roleOnly) continue;
    const isNative = row.role === 'owner' || row.role === 'accountant';
    const isDelegated = !isNative && row.role !== 'viewer' && activeIncomingUids.has(row.uid);
    if (isNative || isDelegated) count++;
  }
  return count;
}

export function auditorApprovalSummary(
  rows: readonly AccessReviewRow[],
  options: AuditorAccessReviewOptions,
): { activeCount: number; inactiveCount: number; summary: string } {
  const byUid = new Map(rows.map(row => [row.uid, row]));
  const delegates = options.approvalDelegates ?? [];
  let activeCount = 0;
  let inactiveCount = 0;
  for (const d of delegates) {
    if (delegationInactiveReason(d, byUid, options.asOfDate) === null) activeCount++;
    else inactiveCount++;
  }
  const soleApprover = countEffectiveApprovers(rows, delegates, byUid, options.asOfDate) <= 1;
  let ruleLabel = peopleShared.t('accessReview.twoPersonRuleOff');
  if (options.twoPersonRule) {
    ruleLabel = soleApprover
      ? peopleShared.t('accessReview.twoPersonRulePreparersCannot')
      : peopleShared.t('accessReview.twoPersonRulePreparersCannot2');
  }
  const delLabel = activeCount > 0
    ? (activeCount === 1 ? peopleShared.t('accessReview.1ActiveApprovalDelegationAs', { asOfDate: options.asOfDate }) : peopleShared.t('accessReview.activeApprovalDelegationsAs', { activeCount, asOfDate: options.asOfDate }))
    : peopleShared.t('accessReview.noActiveApprovalDelegationsAs', { asOfDate: options.asOfDate });
  const staleLabel = inactiveCount > 0
    ? ` ${peopleShared.t('accessReview.expiredInactiveRecord', { inactiveCount })}`
    : '';
  return { activeCount, inactiveCount, summary: `${ruleLabel} · ${delLabel}${staleLabel}.` };
}

/**
 * C-53: One auditor CSV combining C-35's member access review with the workspace two-person rule
 * and approval delegations (active outgoing, active incoming, and any expired or inactive records).
 */
export function auditorAccessReviewCsvRows(
  rows: readonly AccessReviewRow[],
  options: AuditorAccessReviewOptions,
): string[][] {
  const baseRows = accessReviewCsvRows(rows);
  const byUid = new Map(rows.map(row => [row.uid, row]));
  const labelFor = (uid: string) => {
    const found = byUid.get(uid);
    return found?.email ? `${found.email} (${uid})` : uid;
  };
  const delegates = options.approvalDelegates ?? [];
  const twoPersonOn = options.twoPersonRule === true;
  const soleApprover = countEffectiveApprovers(rows, delegates, byUid, options.asOfDate) <= 1;

  return rows.map((row, idx) => {
    const outgoingActive: string[] = [];
    const incomingActive: string[] = [];
    const inactive: string[] = [];

    for (const d of delegates) {
      const reason = delegationInactiveReason(d, byUid, options.asOfDate);
      if (d.from === row.uid) {
        if (reason === null) outgoingActive.push(`${labelFor(d.to)} until ${d.until}`);
        else inactive.push(`to ${labelFor(d.to)} until ${d.until} (${reason})`);
      }
      if (d.to === row.uid) {
        if (reason === null) incomingActive.push(`${labelFor(d.from)} until ${d.until}`);
        else if (d.from !== row.uid) inactive.push(`from ${labelFor(d.from)} until ${d.until} (${reason})`);
      }
    }

    const nativeApprover = row.role === 'owner' || row.role === 'accountant';
    const delegatedApprover = !nativeApprover && !row.roleOnly && row.role !== 'viewer' && incomingActive.length > 0;
    let twoPersonCell = 'Off';
    if (twoPersonOn) {
      if (nativeApprover) {
        twoPersonCell = soleApprover
          ? peopleShared.t('accessReview.soleApproverMayApproveOthers')
          : peopleShared.t('accessReview.mayApproveOthersNeverOwn');
      } else if (delegatedApprover) {
        twoPersonCell = soleApprover
          ? peopleShared.t('accessReview.soleDelegatedApproverMayApprove')
          : peopleShared.t('accessReview.delegatedApproverOthersInvoicesBills');
      } else {
        twoPersonCell = peopleShared.t('accessReview.cannotApprove');
      }
    }

    return [
      ...baseRows[idx],
      twoPersonCell,
      outgoingActive.join('; '),
      incomingActive.join('; '),
      inactive.join('; '),
    ];
  });
}

/**
 * The window event the authenticator panel sends after an authenticator is added or removed, so an
 * open access review (and its CSV) never reports the reader's previous account status.
 */
export const TWO_STEP_CHANGED = 'ledgerflow:two-step-changed';

/** The one sentence the screen and the CSV share about what the two-step column can and cannot say. */
export function twoStepLimitNote(requireTwoStep: boolean): string {
  return requireTwoStep
    ? peopleShared.t('accessReview.workspaceRequiresTwoStepLogin')
    : peopleShared.t('accessReview.noWorkspaceRuleRequiresTwo');
}

/** S-21: monthly (30-day) access-review cadence tracking and RFC 5545 calendar reminder export. */
export const ACCESS_REVIEW_CADENCE_DAYS = 30;
const ACCESS_REVIEW_STORAGE_PREFIX = 'lf_access_review:';

export interface AccessReviewReminderState {
  status: 'never' | 'due' | 'ok';
  lastReviewedAt: string | null;
  daysSinceReview: number | null;
  nextDueDate: string;
  summary: string;
}

export function accessReviewReminderState(
  lastReviewedAt: string | Date | null | undefined,
  now: Date = new Date(),
  intervalDays: number = ACCESS_REVIEW_CADENCE_DAYS,
): AccessReviewReminderState {
  const cadence = Number.isFinite(intervalDays) && intervalDays > 0 ? Math.floor(intervalDays) : ACCESS_REVIEW_CADENCE_DAYS;
  const parsed = lastReviewedAt instanceof Date
    ? lastReviewedAt
    : typeof lastReviewedAt === 'string' && lastReviewedAt.trim()
      ? new Date(lastReviewedAt)
      : null;
  const validLast = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;

  if (!validLast) {
    return {
      status: 'never',
      lastReviewedAt: null,
      daysSinceReview: null,
      nextDueDate: localDay(now),
      summary: peopleShared.t('accessReview.noMonthlyAccessReviewHas'),
    };
  }

  const diffDays = Math.max(0, Math.floor((now.getTime() - validLast.getTime()) / 86_400_000));
  const nextDue = new Date(validLast.getTime() + cadence * 86_400_000);
  const nextDueDate = localDay(nextDue);
  const isoLast = validLast.toISOString();

  if (diffDays >= cadence) {
    return {
      status: 'due',
      lastReviewedAt: isoLast,
      daysSinceReview: diffDays,
      nextDueDate: localDay(now),
      summary: peopleShared.t('accessReview.monthlyAccessReviewDueLast', { diffDays, localDay: localDay(validLast) }),
    };
  }

  const daysRemaining = cadence - diffDays;
  return {
    status: 'ok',
    lastReviewedAt: isoLast,
    daysSinceReview: diffDays,
    nextDueDate,
    summary: peopleShared.t('accessReview.lastReviewedDAgoNext', { localDay: localDay(validLast), diffDays, nextDueDate, daysRemaining }),
  };
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function accessReviewCalendarIcs(workspaceName: string, nextDueDate: string): string {
  const compactDate = /^\d{4}-\d{2}-\d{2}$/.test(nextDueDate)
    ? nextDueDate.replace(/-/g, '')
    : localDay(new Date()).replace(/-/g, '');
  const label = escapeIcsText((workspaceName || BRAND.name).trim() || BRAND.name);
  const dtStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${BRAND.name}//Access Review Reminder//EN`,
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:ledgerflow-access-review-${compactDate}@${BRAND.domain}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;VALUE=DATE:${compactDate}`,
    'RRULE:FREQ=MONTHLY',
    `SUMMARY:Monthly Access Review — ${label}`,
    `DESCRIPTION:${escapeIcsText(`Review workspace members, roles, last sign-in activity, and two-step login status in Settings -> Security -> Access review for ${workspaceName || 'this workspace'}.`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return lines.join('\r\n');
}

export function readLastAccessReviewAt(workspaceId: string): string | null {
  if (!workspaceId || typeof window === 'undefined' || !window.localStorage) return null;
  try {
    return window.localStorage.getItem(`${ACCESS_REVIEW_STORAGE_PREFIX}${workspaceId}`);
  } catch {
    return null;
  }
}

export function recordAccessReviewCompleted(workspaceId: string, now: Date = new Date()): string {
  const iso = now.toISOString();
  if (workspaceId && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(`${ACCESS_REVIEW_STORAGE_PREFIX}${workspaceId}`, iso);
    } catch {
      // Ignore private-mode storage errors while still returning the timestamp for state updates.
    }
  }
  return iso;
}
