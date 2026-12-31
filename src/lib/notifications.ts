import { workspaceRole } from './periodLock';

import { BRAND_NAME } from '../config/brand';
import { appShared } from '../locales/areas/app-shared';
type Role = 'owner' | 'accountant' | 'bookkeeper' | 'viewer';
const BOOKS: Role[] = ['owner', 'accountant', 'bookkeeper'];
const ADMINS: Role[] = ['owner', 'accountant'];
const EVERYONE: Role[] = ['owner', 'accountant', 'bookkeeper', 'viewer'];
const OWNER: Role[] = ['owner'];

export const NOTIFICATION_TYPES = {
  'invoice.sent': { get label() { return appShared.t('notifications.invoiceWasEmailedCustomer'); }, roles: BOOKS, tab: 'sales' },
  'invoice.viewed': { get label() { return appShared.t('notifications.customerOpenedInvoiceFirstTime'); }, roles: BOOKS, tab: 'sales' },
  'estimate.signed': { get label() { return appShared.t('notifications.customerSignedEstimateOnline'); }, roles: BOOKS, tab: 'estimates' },
  'estimate.signing_links_reset': { get label() { return appShared.t('notifications.estimateSigningLinksWereReset'); }, roles: OWNER, tab: 'estimates' },
  'approval.requested': { get label() { return appShared.t('notifications.invoiceWaitsApproval'); }, roles: ADMINS, tab: 'sales' },
  'approval.delegated': { get label() { return appShared.t('notifications.someoneAskedYouApproveInvoices'); }, roles: BOOKS, tab: 'sales' },
  'approval.decided': { get label() { return appShared.t('notifications.invoiceWasApprovedSentBack'); }, roles: BOOKS, tab: 'sales' },
  'invoice.overdue': { get label() { return appShared.t('notifications.invoiceBecameOverdue'); }, roles: BOOKS, tab: 'sales' },
  'invoice.draft_ready': { get label() { return appShared.t('notifications.recurringInvoiceReadyReviewSend'); }, roles: BOOKS, tab: 'sales' },
  'invoice.paper_copy': { get label() { return appShared.t('notifications.reminderDueCustomerWhoGets'); }, roles: BOOKS, tab: 'sales' },
  'estimate.draft_ready': { get label() { return appShared.t('notifications.recurringEstimateReadyReviewSend'); }, roles: BOOKS, tab: 'estimates' },
  'bill.draft_ready': { get label() { return appShared.t('notifications.recurringBillReadyReview'); }, roles: BOOKS, tab: 'purchases' },
  'recurring.failed': { get label() { return appShared.t('notifications.recurringInvoiceBillEstimateEntry'); }, roles: BOOKS, tab: 'recurring' },
  'payment.received': { get label() { return appShared.t('notifications.customerPaymentWasReceived'); }, roles: BOOKS, tab: 'payments' },
  'payment.failed': { get label() { return appShared.t('notifications.customersOnlinePaymentDidNot'); }, roles: BOOKS, tab: 'sales' },
  'subscription.payment_failed': { get label() { return appShared.t('notifications.planCouldNotBeCharged', { product: BRAND_NAME }); }, roles: OWNER, tab: 'settings' },
  'plan.payment_volume': { get label() { return appShared.t('notifications.onlinePaymentsMonthPassedPlans'); }, roles: OWNER, tab: 'settings' },
  'subscription.second_refunded': { get label() { return appShared.t('notifications.secondPlanPaymentWasRefunded', { product: BRAND_NAME }); }, roles: OWNER, tab: 'settings' },
  'email.bounced': { get label() { return appShared.t('notifications.emailCustomerBouncedWasMarked'); }, roles: BOOKS, tab: 'sales' },
  'email.not_sent': { get label() { return appShared.t('notifications.approvedEmailWasNotSent'); }, roles: BOOKS, tab: 'sales' },
  'bank.disconnected': { get label() { return appShared.t('notifications.bankConnectionNeedsBeReconnected'); }, roles: BOOKS, tab: 'banking' },
  'member.invited': { get label() { return appShared.t('notifications.someoneWasInvitedWorkspace'); }, roles: OWNER, tab: 'settings' },
  'member.joined': { get label() { return appShared.t('notifications.someoneJoinedWorkspace'); }, roles: ADMINS, tab: 'settings' },
  'member.role_changed': { get label() { return appShared.t('notifications.yourRoleWorkspaceChanged'); }, roles: EVERYONE, tab: 'settings' },
  'query.asked': { get label() { return appShared.t('notifications.someoneAskedQuestionAboutEntry'); }, roles: ADMINS, tab: 'client-queries' },
  'query.answered': { get label() { return appShared.t('notifications.questionAboutEntryWasAnswered'); }, roles: BOOKS, tab: 'client-queries' },
  'task.assigned': { get label() { return appShared.t('notifications.someoneGaveYouTask'); }, roles: EVERYONE, tab: 'tasks' },
  'task.done': { get label() { return appShared.t('notifications.taskYouGaveWasDone'); }, roles: BOOKS, tab: 'tasks' },
  'mention.query': { get label() { return appShared.t('notifications.someoneMentionedYouQuestionAbout'); }, roles: EVERYONE, tab: 'client-queries' },
  'time.decided': { get label() { return appShared.t('notifications.timeYouSubmittedWasApproved'); }, roles: EVERYONE, tab: 'time' },
  'record.changed': { get label() { return appShared.t('notifications.recordYouWatchChanged'); }, roles: EVERYONE, tab: 'tasks' },
  'mention.task': { get label() { return appShared.t('notifications.someoneMentionedYouTask'); }, roles: EVERYONE, tab: 'tasks' },
  'health.problem': { get label() { return appShared.t('notifications.nightlyCheckFoundNewProblem'); }, roles: ADMINS, tab: 'data-health' },
  'reconciliation.discrepancy': { get label() { return appShared.t('notifications.reconciledBankAccountNoLonger'); }, roles: ADMINS, tab: 'reconciliation' },
  'transaction.unusual': { get label() { return appShared.t('notifications.entryFarBiggerThanIts'); }, roles: ADMINS, tab: 'transactions' },
  'close.reminder': { get label() { return appShared.t('notifications.reminderCloseLastMonth'); }, roles: ADMINS, tab: 'month-end-close' },
  'budget.exceeded': { get label() { return appShared.t('notifications.budgetWasOverspent'); }, roles: ADMINS, tab: 'budgets' },
  'cash.low': { get label() { return appShared.t('notifications.cashFellBelowAmountSet'); }, roles: ADMINS, tab: 'dashboard' },
  'asset.reminder': { get label() { return appShared.t('notifications.fixedAssetsWarrantyEndsIts'); }, roles: BOOKS, tab: 'assets' },
  'draft.ready': { get label() { return appShared.t('notifications.connectedAppPreparedSomethingYou'); }, roles: BOOKS, tab: 'sandbox-review' },
  'payroll.approval_requested': { get label() { return appShared.t('notifications.payRunWaitsYourApproval'); }, roles: OWNER, tab: 'payroll' },
  'security.new_sign_in': { get label() { return appShared.t('notifications.yourAccountSignedFromNew'); }, roles: EVERYONE, tab: 'settings' },
  'security.failed_login_burst': { get label() { return appShared.t('notifications.repeatedFailedSignAttemptsAccount'); }, roles: EVERYONE, tab: 'settings' },
  'security.two_step_removed': { get label() { return appShared.t('notifications.twoStepLoginWasRemoved'); }, roles: EVERYONE, tab: 'settings' },
  'security.bank_details_changed': { get label() { return appShared.t('notifications.suppliersBankDetailsWereChanged'); }, roles: OWNER, tab: 'purchases' },
  'security.api_key_created': { get label() { return appShared.t('notifications.newApiKeyWasCreated'); }, roles: OWNER, tab: 'settings' },
  'security.owner_added': { get label() { return appShared.t('notifications.someoneWasMadeOwner'); }, roles: OWNER, tab: 'settings' },
  'security.two_step_off': { get label() { return appShared.t('notifications.twoStepLoginStoppedBeing'); }, roles: OWNER, tab: 'settings' },
  'security.large_export': { get label() { return appShared.t('notifications.largeExportEveryRecordMore'); }, roles: OWNER, tab: 'settings' },
  'payroll.decided': { get label() { return appShared.t('notifications.payRunYouPreparedWas'); }, roles: ADMINS, tab: 'payroll' },
  'workflow.ready': { get label() { return appShared.t('notifications.scheduledWorkflowFoundItemsReview'); }, roles: BOOKS, tab: 'sandbox-review' },
} as const;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export const NOTIFICATION_TYPE_KEYS = Object.keys(NOTIFICATION_TYPES) as NotificationType[];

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

export function workspaceMemberIds(workspace: WorkspaceMembership): string[] {
  const ids = new Set<string>();
  if (typeof workspace.uid === 'string' && workspace.uid) ids.add(workspace.uid);
  if (Array.isArray(workspace.members)) {
    workspace.members.forEach(m => typeof m === 'string' && m && ids.add(m));
  } else if (workspace.roles && typeof workspace.roles === 'object') {
    // A roles map is a fallback membership source only when no members array exists. This
    // matches isWorkspaceMemberData: stale role keys cannot resurrect a removed member.
    Object.entries(workspace.roles).forEach(([m, role]) => role && ids.add(m));
  }
  if (workspace.admins && typeof workspace.admins === 'object') {
    Object.entries(workspace.admins).forEach(([m, on]) => on === true && ids.add(m));
  }
  return [...ids];
}

export function typesForRole(role: string): NotificationType[] {
  return NOTIFICATION_TYPE_KEYS.filter(t => (NOTIFICATION_TYPES[t].roles as readonly string[]).includes(role));
}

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
