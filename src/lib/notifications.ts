/**
 * In-app notifications (S-01 S-03 S-04 S-06 S-12 S-14) and each person's choice of which ones they
 * get (S-19). The server creates one row per person in the `notifications` table
 * (src/server/services/notificationService.ts); the bell in the header shows the signed-in
 * person's rows and marks them read (NotificationDrawer.tsx).
 */
import { workspaceRole } from './periodLock';

import { BRAND_NAME } from '../config/brand';
type Role = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';
const BOOKS: Role[] = ['owner', 'accountant', 'bookkeeper'];
const ADMINS: Role[] = ['owner', 'accountant'];
const EVERYONE: Role[] = ['owner', 'accountant', 'bookkeeper', 'viewer'];
const OWNER: Role[] = ['owner'];

export const NOTIFICATION_TYPES = {
  'invoice.sent': { label: 'An invoice was emailed to a customer', roles: BOOKS, tab: 'sales' },
  'invoice.viewed': { label: 'A customer opened an invoice for the first time', roles: BOOKS, tab: 'sales' },
  'estimate.signed': { label: 'A customer signed an estimate online', roles: BOOKS, tab: 'estimates' },
  'estimate.signing_links_reset': { label: 'Estimate signing links were reset for security', roles: OWNER, tab: 'estimates' },
  'approval.requested': { label: 'An invoice waits for approval', roles: ADMINS, tab: 'sales' },
  'approval.delegated': { label: 'Someone asked you to approve invoices in their place', roles: BOOKS, tab: 'sales' },
  'approval.decided': { label: 'An invoice was approved or sent back', roles: BOOKS, tab: 'sales' },
  'invoice.overdue': { label: 'An invoice became overdue', roles: BOOKS, tab: 'sales' },
  'invoice.draft_ready': { label: 'A recurring invoice is ready to review and send', roles: BOOKS, tab: 'sales' },
  'invoice.paper_copy': { label: 'A reminder is due for a customer who gets paper copies', roles: BOOKS, tab: 'sales' },
  'estimate.draft_ready': { label: 'A recurring estimate is ready to review and send', roles: BOOKS, tab: 'estimates' },
  'bill.draft_ready': { label: 'A recurring bill is ready to review', roles: BOOKS, tab: 'purchases' },
  'recurring.failed': { label: 'A recurring invoice, bill, estimate or entry could not be created', roles: BOOKS, tab: 'recurring' },
  'payment.received': { label: 'A customer payment was received', roles: BOOKS, tab: 'payments' },
  'payment.failed': { label: "A customer's online payment did not go through", roles: BOOKS, tab: 'sales' },
  'subscription.payment_failed': { label: `The ${BRAND_NAME} plan could not be charged`, roles: OWNER, tab: 'settings' },
  'subscription.second_refunded': { label: `A second ${BRAND_NAME} plan payment was refunded`, roles: OWNER, tab: 'settings' },
  'email.bounced': { label: 'An email to a customer bounced or was marked as spam', roles: BOOKS, tab: 'sales' },
  'bank.disconnected': { label: 'A bank connection needs to be reconnected', roles: BOOKS, tab: 'banking' },
  'member.invited': { label: 'Someone was invited to the workspace', roles: OWNER, tab: 'settings' },
  'member.joined': { label: 'Someone joined the workspace', roles: ADMINS, tab: 'settings' },
  'member.role_changed': { label: 'Your role in a workspace changed', roles: EVERYONE, tab: 'settings' },
  'query.asked': { label: 'Someone asked a question about an entry', roles: ADMINS, tab: 'client-queries' },
  'query.answered': { label: 'A question about an entry was answered', roles: BOOKS, tab: 'client-queries' },
  'task.assigned': { label: 'Someone gave you a task', roles: EVERYONE, tab: 'tasks' },
  'task.done': { label: 'A task you gave was done', roles: BOOKS, tab: 'tasks' },
  'mention.query': { label: 'Someone mentioned you in a question about an entry', roles: EVERYONE, tab: 'client-queries' },
  'time.decided': { label: 'Time you submitted was approved or sent back', roles: EVERYONE, tab: 'time' },
  'record.changed': { label: 'A record you watch changed', roles: EVERYONE, tab: 'tasks' },
  'mention.task': { label: 'Someone mentioned you in a task', roles: EVERYONE, tab: 'tasks' },
  'health.problem': { label: 'The nightly check found a new problem in the books', roles: ADMINS, tab: 'data-health' },
  'reconciliation.discrepancy': { label: 'A reconciled bank account no longer matches its statement', roles: ADMINS, tab: 'reconciliation' },
  'transaction.unusual': { label: 'An entry far bigger than its account usually sees', roles: ADMINS, tab: 'transactions' },
  'close.reminder': { label: 'A reminder to close last month', roles: ADMINS, tab: 'month-end-close' },
  'budget.exceeded': { label: 'A budget was overspent', roles: ADMINS, tab: 'budgets' },
  'cash.low': { label: 'Cash fell below the amount set in Settings → Alerts', roles: ADMINS, tab: 'dashboard' },
  'asset.reminder': { label: "A fixed asset's warranty ends or its insurance renews soon", roles: BOOKS, tab: 'assets' },
  'draft.ready': { label: 'A connected app prepared something for you to check', roles: BOOKS, tab: 'sandbox-review' },
  'payroll.approval_requested': { label: 'A pay run waits for your approval', roles: OWNER, tab: 'payroll' },
  'security.new_sign_in': { label: 'Your account signed in from a new network (IP address)', roles: EVERYONE, tab: 'settings' },
  'security.failed_login_burst': { label: 'Repeated failed sign-in attempts on an account', roles: EVERYONE, tab: 'settings' },
  'security.two_step_removed': { label: 'Two-step login was removed from an account', roles: EVERYONE, tab: 'settings' },
  // SEC-12: owners hear about changes that widen access or take data out (securityAlertService.ts)
  'security.bank_details_changed': { label: "A supplier's bank details were changed", roles: OWNER, tab: 'purchases' },
  'security.api_key_created': { label: 'A new API key was created', roles: OWNER, tab: 'settings' },
  'security.owner_added': { label: 'Someone was made an owner', roles: OWNER, tab: 'settings' },
  'security.two_step_off': { label: 'Two-step login stopped being required', roles: OWNER, tab: 'settings' },
  'security.large_export': { label: 'A large export (every record, or more than 1,000 rows) was downloaded', roles: OWNER, tab: 'settings' },
  'payroll.decided': { label: 'A pay run you prepared was approved or sent back', roles: ADMINS, tab: 'payroll' },
} as const;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export const NOTIFICATION_TYPE_KEYS = Object.keys(NOTIFICATION_TYPES) as NotificationType[];

/** A person's choices: `false` turns a type off; anything else (or missing) means on. */
export type NotificationPrefs = Partial<Record<NotificationType, boolean>>;

export function wantsNotification(prefs: NotificationPrefs | null | undefined, type: NotificationType): boolean {
  return prefs?.[type] !== false;
}

interface WorkspaceMembership {
  uid?: unknown;
  members?: unknown;
  roles?: unknown;
  admins?: unknown;
}

/** Everyone in the workspace: the owner, the member list and everyone with a role. */
export function workspaceMemberIds(workspace: WorkspaceMembership): string[] {
  const ids = new Set<string>();
  if (typeof workspace.uid === 'string' && workspace.uid) ids.add(workspace.uid);
  if (Array.isArray(workspace.members)) workspace.members.forEach(m => typeof m === 'string' && m && ids.add(m));
  if (workspace.roles && typeof workspace.roles === 'object') Object.keys(workspace.roles).forEach(m => ids.add(m));
  if (workspace.admins && typeof workspace.admins === 'object') {
    Object.entries(workspace.admins).forEach(([m, on]) => on === true && ids.add(m));
  }
  return [...ids];
}

/** Types a person with this role can receive (for the choices screen). */
export function typesForRole(role: string): NotificationType[] {
  return NOTIFICATION_TYPE_KEYS.filter(t => (NOTIFICATION_TYPES[t].roles as readonly string[]).includes(role));
}

/**
 * Who gets a notification: members whose role receives this type, except the person who did it,
 * and except those who turned the type off.
 */
export function notificationRecipients(
  workspace: WorkspaceMembership,
  type: NotificationType,
  prefsByUid: Map<string, NotificationPrefs | null | undefined>,
  actorUid?: string,
): string[] {
  const roles = NOTIFICATION_TYPES[type].roles as readonly string[];
  return workspaceMemberIds(workspace).filter(uid =>
    uid !== actorUid
    && roles.includes(workspaceRole(workspace, uid))
    && wantsNotification(prefsByUid.get(uid), type));
}
