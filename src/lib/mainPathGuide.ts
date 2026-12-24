/**
 * The main path, step by step (DA-06): for each step of the main path (docs/ROADMAP.md "The main
 * path"), what Help says: before you start, what you do, what LedgerFlow changes, what you see
 * afterwards, what it affects further on, what can fail, whether it can be undone, what belongs to
 * this workspace only, what happens by itself, and what still needs a person. The claims follow
 * docs/CAPABILITIES.md; where they would say more, the table is right. Shown in Help & Guide → Main path.
 */
import type { PinnedPage } from './pinnedPages';

import { BRAND_NAME } from '../config/brand';
import { appHelpWords } from '../locales/areas/app-help';
export interface MainPathStep {
  id: string;
  title: string;
  /** where the step is done */
  page: PinnedPage;
  before: string;
  doIt: string;
  changes: string;
  afterwards: string;
  affects: string;
  canFail: string;
  undo: string;
  workspaceOnly: string;
  byItself: string;
  needsPerson: string;
}

export const MAIN_PATH_FIELDS: Array<{ key: keyof Omit<MainPathStep, 'id' | 'title' | 'page'>; label: string }> = [
  { key: 'before', get label() { return appHelpWords.t('mainPathGuide.beforeYouStart'); } },
  { key: 'doIt', get label() { return appHelpWords.t('mainPathGuide.whatYouDo'); } },
  { key: 'changes', get label() { return appHelpWords.t('mainPathGuide.whatChanges', { product: BRAND_NAME }); } },
  { key: 'afterwards', get label() { return appHelpWords.t('mainPathGuide.whatYouSeeAfterwards'); } },
  { key: 'affects', get label() { return appHelpWords.t('mainPathGuide.whatAffectsFurther'); } },
  { key: 'canFail', get label() { return appHelpWords.t('mainPathGuide.whatCanFail'); } },
  { key: 'undo', get label() { return appHelpWords.t('mainPathGuide.canBeUndone'); } },
  { key: 'workspaceOnly', get label() { return appHelpWords.t('mainPathGuide.whatBelongsWorkspaceOnly'); } },
  { key: 'byItself', get label() { return appHelpWords.t('mainPathGuide.whatHappensItself'); } },
  { key: 'needsPerson', get label() { return appHelpWords.t('mainPathGuide.whatStillNeedsPerson'); } },
];

export const MAIN_PATH: MainPathStep[] = [
  {
    id: 'books', get title() { return appHelpWords.t('mainPathGuide.1CreateOpenBooks'); }, page: { tab: 'dashboard' },
    get before() { return appHelpWords.t('mainPathGuide.knowBusinesssCurrencyFirstDay'); },
    get doIt() { return appHelpWords.t('mainPathGuide.openWorkspaceNameTopSidebar'); },
    get changes() { return appHelpWords.t('mainPathGuide.newWorkspaceSeparateSetBooks'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.overviewWorkspaceSidebarShowsIts'); },
    get affects() { return appHelpWords.t('mainPathGuide.everythingYouEnterFromNow'); },
    get canFail() { return appHelpWords.t('mainPathGuide.workspaceYouNotMemberDoes'); },
    get undo() { return appHelpWords.t('mainPathGuide.workspaceCanBeDeletedIts'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.everythingAccountsContactsEntriesLabels'); },
    get byItself() { return appHelpWords.t('mainPathGuide.workspaceYouOpenRememberedAs'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.choosingCurrencyYearStartInviting'); },
  },
  {
    id: 'accounts', get title() { return appHelpWords.t('mainPathGuide.2SetUpImportAccounts'); }, page: { tab: 'ledger' },
    get before() { return appHelpWords.t('mainPathGuide.haveYourChartAccountsEach'); },
    get doIt() { return appHelpWords.t('mainPathGuide.addAccountsLedgerJournalImport'); },
    get changes() { return appHelpWords.t('mainPathGuide.accountsAddedImportedBatchMarked'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.accountsChartTheirOpeningBalances'); },
    get affects() { return appHelpWords.t('mainPathGuide.everyReportWhichAccountsDocuments'); },
    get canFail() { return appHelpWords.t('mainPathGuide.spreadsheetRowProblemStopsImport'); },
    get undo() { return appHelpWords.t('mainPathGuide.importUndoneOneStepWhile'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.chartAccountsItsOpeningBalances'); },
    get byItself() { return appHelpWords.t('mainPathGuide.accountsRecognisedTheirTypeCash'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.checkingOpeningBalancesAgreeOld'); },
  },
  {
    id: 'contacts', get title() { return appHelpWords.t('mainPathGuide.3AddCustomersVendorsItems'); }, page: { tab: 'settings', sub: 'import' },
    get before() { return appHelpWords.t('mainPathGuide.listCustomersVendorsItemsYou'); },
    get doIt() { return appHelpWords.t('mainPathGuide.addThemAsYouGo'); },
    get changes() { return appHelpWords.t('mainPathGuide.recordsSavedItemsCanCarry'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.themListsOfferedWhenYou'); },
    get affects() { return appHelpWords.t('mainPathGuide.invoicesBillsPaymentsAgingStock'); },
    get canFail() { return appHelpWords.t('mainPathGuide.duplicateNameMissingRequiredColumn'); },
    get undo() { return appHelpWords.t('mainPathGuide.importUndoneWhileItsRecords'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.contactsItems'); },
    get byItself() { return appHelpWords.t('mainPathGuide.hebrewEnglishColumnNamesBoth'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.mergingDuplicatesDifferOnlySpelling'); },
  },
  {
    id: 'bank', get title() { return appHelpWords.t('mainPathGuide.4ConnectImportBank'); }, page: { tab: 'banking' },
    get before() { return appHelpWords.t('mainPathGuide.yourBankLoginConnectionStatement'); },
    get doIt() { return appHelpWords.t('mainPathGuide.bankConnectionsConnectBankChoose'); },
    get changes() { return appHelpWords.t('mainPathGuide.statementLinesStoredBankAccount'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.linesWaitingReconcile'); },
    get affects() { return appHelpWords.t('mainPathGuide.reconciliationEntriesYouMakeFrom'); },
    get canFail() { return appHelpWords.t('mainPathGuide.bankConnectionNeedsBankFeed'); },
    get undo() { return appHelpWords.t('mainPathGuide.importedLinesKeptEntryMade'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.bankLinesConnection'); },
    get byItself() { return appHelpWords.t('mainPathGuide.connectedBankSyncsNewLines'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.checkingFirstImportsDatesCurrency'); },
  },
  {
    id: 'money', get title() { return appHelpWords.t('mainPathGuide.5EnterMoneyMoneyOut'); }, page: { tab: 'sales' },
    get before() { return appHelpWords.t('mainPathGuide.customerVendorDateLines'); },
    get doIt() { return appHelpWords.t('mainPathGuide.makeInvoiceSalesBillPurchases'); },
    get changes() { return appHelpWords.t('mainPathGuide.savedNotDraftDocumentPosts'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.documentItsStatusEntryTransactions'); },
    get affects() { return appHelpWords.t('mainPathGuide.receivablesPayablesReportsAgingStock'); },
    get canFail() { return appHelpWords.t('mainPathGuide.entryDoesNotBalanceDate'); },
    get undo() { return appHelpWords.t('mainPathGuide.savedDocumentCorrectedVoidedOld'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.documentsEntries'); },
    get byItself() { return appHelpWords.t('mainPathGuide.numberingTaxPerLineCost'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.approvingInvoicesWhereWorkspaceAsks'); },
  },
  {
    id: 'classify', get title() { return appHelpWords.t('mainPathGuide.6ClassifyActivityAddLabels'); }, page: { tab: 'inbox' },
    get before() { return appHelpWords.t('mainPathGuide.bankLinesEntriesWithoutAccount'); },
    get doIt() { return appHelpWords.t('mainPathGuide.workThroughReviewChooseAccount'); },
    get changes() { return appHelpWords.t('mainPathGuide.lineGetsItsAccountLabels'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.fewerItemsReviewReportsLabel'); },
    get affects() { return appHelpWords.t('mainPathGuide.reportsAccountLabel'); },
    get canFail() { return appHelpWords.t('mainPathGuide.labelWorkspaceRequiresAccountWarned'); },
    get undo() { return appHelpWords.t('mainPathGuide.accountLabelCanBeChanged'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.labelsRulesWhatWasLearned'); },
    get byItself() { return appHelpWords.t('mainPathGuide.bankRulesLearnedPatternsSuggest'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.confirmingSuggestionsDecidingWhichLabels'); },
  },
  {
    id: 'payments', get title() { return appHelpWords.t('mainPathGuide.7RecordPayments'); }, page: { tab: 'payments' },
    get before() { return appHelpWords.t('mainPathGuide.paymentInvoicesBillsPays'); },
    get doIt() { return appHelpWords.t('mainPathGuide.receivePayPaymentsChooseWhat'); },
    get changes() { return appHelpWords.t('mainPathGuide.paymentPostsDocumentsAmountDue'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.documentPartlyFullyPaidPayment'); },
    get affects() { return appHelpWords.t('mainPathGuide.agingCustomerVendorBalanceCash'); },
    get canFail() { return appHelpWords.t('mainPathGuide.payingMoreThanDueAllocating'); },
    get undo() { return appHelpWords.t('mainPathGuide.paymentCanBeVoidedDocuments'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.paymentsTheirAllocations'); },
    get byItself() { return appHelpWords.t('mainPathGuide.depositReceivedEarlierCanBe'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.decidingWhatPaymentPaysWhen'); },
  },
  {
    id: 'reconcile', get title() { return appHelpWords.t('mainPathGuide.8Reconcile'); }, page: { tab: 'reconciliation' },
    get before() { return appHelpWords.t('mainPathGuide.bankStatementImportedBankLines'); },
    get doIt() { return appHelpWords.t('mainPathGuide.underReviewSelectBankLine'); },
    get changes() { return appHelpWords.t('mainPathGuide.savedMatchLinksBankLine'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.bankLineMovesFromReview'); },
    get affects() { return appHelpWords.t('mainPathGuide.matchingLineDoesNotConfirm'); },
    get canFail() { return appHelpWords.t('mainPathGuide.ifYouCannotFindCorresponding'); },
    get undo() { return appHelpWords.t('mainPathGuide.underMatchedChooseUndoMatch'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.bankLinesEntriesMatchesThese'); },
    get byItself() { return appHelpWords.t('mainPathGuide.suggestionsHelpYouFindCandidates'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.checkUncertainPairsAgainstStatement'); },
  },
  {
    id: 'reports', get title() { return appHelpWords.t('mainPathGuide.9ReadReports'); }, page: { tab: 'reports', sub: 'pnl' },
    get before() { return appHelpWords.t('mainPathGuide.periodYouWant'); },
    get doIt() { return appHelpWords.t('mainPathGuide.openReportsChooseProfitLoss'); },
    get changes() { return appHelpWords.t('mainPathGuide.nothingReportsOnlyRead'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.coreStatementsUseFullHistory'); },
    get affects() { return appHelpWords.t('mainPathGuide.nothingChangesExportsClosePackage'); },
    get canFail() { return appHelpWords.t('mainPathGuide.ifOnlyPartDataLoaded'); },
    get undo() { return appHelpWords.t('mainPathGuide.nothingUndo'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.figuresWorkspaceSeveralCompaniesSide'); },
    get byItself() { return appHelpWords.t('mainPathGuide.draftsVoidedEntriesLeftOut'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.readingThemFigureNotAdvice'); },
  },
  {
    id: 'close', get title() { return appHelpWords.t('mainPathGuide.10ClosePeriod'); }, page: { tab: 'month-end-close' },
    get before() { return appHelpWords.t('mainPathGuide.monthsBankAccountsReconciledIts'); },
    get doIt() { return appHelpWords.t('mainPathGuide.monthEndCloseGoThrough'); },
    get changes() { return appHelpWords.t('mainPathGuide.postingClosedMonthRefusedSnapshot'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.monthShownAsClosedClose'); },
    get affects() { return appHelpWords.t('mainPathGuide.correctionsMonthGoCurrentOne'); },
    get canFail() { return appHelpWords.t('mainPathGuide.closingRefusedWhileDraftsDated'); },
    get undo() { return appHelpWords.t('mainPathGuide.ownerAccountantCanReopenReopening'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.closedMonthsTheirSnapshots'); },
    get byItself() { return appHelpWords.t('mainPathGuide.reminderCloseLastMonthIf'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.decidingMonthDone'); },
  },
  {
    id: 'backup', get title() { return appHelpWords.t('mainPathGuide.11BackUpRestore'); }, page: { tab: 'settings', sub: 'export' },
    get before() { return appHelpWords.t('mainPathGuide.ownerRights'); },
    get doIt() { return appHelpWords.t('mainPathGuide.settingsBackupExportDownloadBackup'); },
    get changes() { return appHelpWords.t('mainPathGuide.backupChangesNothingRestoreReplaces'); },
    get afterwards() { return appHelpWords.t('mainPathGuide.backupFileAfterRestoreBooks'); },
    get affects() { return appHelpWords.t('mainPathGuide.restoreAffectsEveryScreenReport'); },
    get canFail() { return appHelpWords.t('mainPathGuide.backupMadeBeforeMonthWas'); },
    get undo() { return appHelpWords.t('mainPathGuide.takeBackupJustBeforeRestoring'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.backupHoldsWorkspaceOnly'); },
    get byItself() { return appHelpWords.t('mainPathGuide.backupCheckedWhenReadBack'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.keepingBackupsSomewhereSafe'); },
  },
  {
    id: 'explain', get title() { return appHelpWords.t('mainPathGuide.12SeeWhereNumberComes'); }, page: { tab: 'reports', sub: 'balance-sheet' },
    get before() { return appHelpWords.t('mainPathGuide.reportOpen'); },
    get doIt() { return appHelpWords.t('mainPathGuide.clickAccountFigureProfitLoss'); },
    changes: 'Nothing.',
    get afterwards() { return appHelpWords.t('mainPathGuide.everyLineBehindFigureFrom'); },
    affects: 'Nothing.',
    get canFail() { return appHelpWords.t('mainPathGuide.ifFullHistoryCannotBe'); },
    get undo() { return appHelpWords.t('mainPathGuide.nothingUndo'); },
    get workspaceOnly() { return appHelpWords.t('mainPathGuide.linesWorkspace'); },
    get byItself() { return appHelpWords.t('mainPathGuide.totalCheckedAgainstFigureClicked'); },
    get needsPerson() { return appHelpWords.t('mainPathGuide.decidingWhatDoAboutFigure'); },
  },
];
