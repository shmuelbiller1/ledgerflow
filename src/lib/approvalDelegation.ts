/**
 * Approving in someone's place (BG-07): an owner or accountant who will be away names one person
 * in the workspace to approve invoices over the limit for them until a date (that day included).
 * The person approves as if they were an approver; every decision still records who made it. Saved
 * on the workspace by the server (`approvalDelegates`, src/server/services/approvalDelegateService.ts).
 */
import { workspaceRole } from './periodLock';
import { addDaysYMD } from './fiscalCalendar';
import { formatTzDate } from './calendarDate';
import { tradeShared } from '../locales/areas/trade-shared';

export interface ApprovalDelegate { from: string; to: string; until: string }

export const MAX_DELEGATION_DAYS = 92;

/**
 * Today in the workspace's own time zone: the day a delegation's `until` is written in
 * (approvalDelegateService saves it so). Every server check uses this one day; the UTC date was a day off
 * around midnight in Auckland and Los Angeles (AI #2's note, 2 Dec).
 */
export function workspaceToday(workspace: { timezone?: unknown } | null | undefined, nowIso: string): string {
  return formatTzDate(new Date(nowIso), typeof workspace?.timezone === 'string' && workspace.timezone ? workspace.timezone : 'UTC');
}

/** Whether this person approves today, for someone away. Grants are live only while the delegator remains an approver. */
export function approvesInPlace(
  workspace: { uid?: unknown; members?: unknown; roles?: unknown; approvalDelegates?: unknown } | null | undefined,
  uid: string | null | undefined,
  today: string,
): ApprovalDelegate | undefined {
  if (!uid || !Array.isArray(workspace?.approvalDelegates)) return undefined;
  const currentMembers = new Set<string>(Array.isArray(workspace.members)
    ? workspace.members.filter((member): member is string => typeof member === 'string')
    : []);
  if (typeof workspace.uid === 'string') currentMembers.add(workspace.uid);
  if (workspace.roles && typeof workspace.roles === 'object' && !Array.isArray(workspace.roles)) {
    Object.keys(workspace.roles).forEach(member => currentMembers.add(member));
  }

  for (const candidate of workspace.approvalDelegates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const delegate = candidate as Partial<ApprovalDelegate>;
    if (delegate.to !== uid || typeof delegate.from !== 'string' || typeof delegate.until !== 'string' || delegate.until < today) continue;
    if (!currentMembers.has(delegate.from)) continue;
    const delegatorRole = workspaceRole(workspace, delegate.from);
    if (delegatorRole === 'owner' || delegatorRole === 'accountant') return delegate as ApprovalDelegate;
  }
  return undefined;
}

/** What a delegation needs; null when it is fine. */
export function delegationProblem(workspace: { uid?: string; members?: unknown; roles?: unknown }, from: string, input: { to?: unknown; until?: unknown }, today: string): string | null {
  const role = workspaceRole(workspace, from);
  if (role !== 'owner' && role !== 'accountant') return tradeShared.t('approvalDelegation.onlyOwnersAccountantsApproveSo');
  if (typeof input.to !== 'string' || !input.to) return tradeShared.t('approvalDelegation.chooseWhoApprovesYourPlace');
  if (input.to === from) return tradeShared.t('approvalDelegation.chooseSomeoneElse');
  const people = [...(Array.isArray(workspace.members) ? workspace.members.map(String) : []), ...(workspace.uid ? [workspace.uid] : [])];
  if (!people.includes(input.to)) return tradeShared.t('approvalDelegation.personNotWorkspace');
  if (workspaceRole(workspace, input.to) === 'viewer') return tradeShared.t('approvalDelegation.viewerCannotApproveChooseBookkeeper');
  if (typeof input.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.until) || input.until < today) return tradeShared.t('approvalDelegation.chooseLastDayTodayLater');
  if (input.until > addDaysYMD(today, MAX_DELEGATION_DAYS)) return tradeShared.t('approvalDelegation.daysMost', { maxDelegationDays: MAX_DELEGATION_DAYS });
  return null;
}
