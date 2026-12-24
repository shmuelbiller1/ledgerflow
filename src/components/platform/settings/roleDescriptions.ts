import type { WorkspaceRole } from '../../../hooks/useCurrentRole';
import { settingsAccessWords } from '../../../locales/areas/settings-access';

/** What each role may do, for the team settings screen. Kept apart so it is not part of the app's first download. */
export const ROLE_DESCRIPTIONS: Record<WorkspaceRole, { title: string; summary: string; permissions: string[] }> = {
  owner: {
    get title() { return settingsAccessWords.t('roleDescriptions.workspaceOwner'); },
    get summary() { return settingsAccessWords.t('roleDescriptions.fullAccessAllFinancialData'); },
    get permissions() { return [settingsAccessWords.t('roleDescriptions.everythingAccountantRole'), settingsAccessWords.t('roleDescriptions.manageTeamMembersRoles'), settingsAccessWords.t('roleDescriptions.billingSubscriptionControls'), settingsAccessWords.t('securitySettings.deleteWorkspace2')]; }
  },
  accountant: {
    get title() { return settingsAccessWords.t('roleDescriptions.accountant'); },
    get summary() { return settingsAccessWords.t('roleDescriptions.fullLedgerManagementPeriodLocks'); },
    get permissions() { return [settingsAccessWords.t('roleDescriptions.everythingBookkeeperRole'), settingsAccessWords.t('roleDescriptions.closePeriodsLockDates'), settingsAccessWords.t('roleDescriptions.manageChartAccounts'), settingsAccessWords.t('roleDescriptions.runForensicConsolidatedReports')]; }
  },
  bookkeeper: {
    get title() { return settingsAccessWords.t('roleDescriptions.bookkeeper'); },
    get summary() { return settingsAccessWords.t('roleDescriptions.dailyTransactionLoggingInvoicesBills'); },
    get permissions() { return [settingsAccessWords.t('roleDescriptions.createEditTransactionsInvoicesBills'), settingsAccessWords.t('roleDescriptions.recordPaymentsMatchReceipts'), settingsAccessWords.t('roleDescriptions.manageVendorsCustomers'), settingsAccessWords.t('roleDescriptions.cannotLockPeriodsManageUsers')]; }
  },
  viewer: {
    get title() { return settingsAccessWords.t('teamSettings.viewer'); },
    get summary() { return settingsAccessWords.t('roleDescriptions.readOnlyAccessViewFinancial'); },
    get permissions() { return [settingsAccessWords.t('roleDescriptions.viewGeneralLedgerBalanceSheet'), settingsAccessWords.t('roleDescriptions.exportReports'), settingsAccessWords.t('roleDescriptions.readOnlyAccessAcrossAll'), settingsAccessWords.t('roleDescriptions.cannotEditDataChangeSettings')]; }
  }
};
