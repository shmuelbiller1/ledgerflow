/**
 * Which area of the text table a screen's words live in (`npm run i18n:convert <folder> --plain`). An area is what a
 * reader downloads to open a group of screens, so the big folders are split by the screens opened together, the few
 * words the first paint needs are their own small area, and the public pages never carry a staff screen's words.
 */
import path from 'node:path';

const STARTUP = new Set([
  'src/App.tsx', 'src/main.tsx', 'src/components/support/TestEnvironmentBanner.tsx', 'src/components/FallbackBoundary.tsx',
  'src/components/legal/CookieConsent.tsx', 'src/components/ui/LazyOverlayBoundary.tsx', 'src/hooks/useDialog.ts',
  'src/hooks/useLedgerData.ts', 'src/components/legal/PolicyAcceptanceScreen.tsx', 'src/core/auth/InitializationScreen.tsx',
  'src/core/auth/recoveryCode.ts',
]);

const named = (names: string) => new RegExp(`^(${names.trim().split(/\s+/).join('|')})$`);

const SPLITS: Record<string, [RegExp, string][]> = {
  'components/platform': [
    [/^(ApiHub|useApiHub)/, 'api-hub'],
    [named('AlgorithmHelp ToolSandbox ToolsCatalog NumericAlgorithmInput'), 'tools'],
    [named('Settings LedgerBackupReminder ConnectionBanner'), 'settings'],
    [/./, 'admin'],
  ],
  'components/platform/settings': [
    [named(`ImportSettings XeroDocumentsImport ImportIifTransactions ImportIifPanel PriceListImportView ContactImportQualityReview
      ImportDuplicateChoices ImportCountsSummary MigrationTrialBalanceProof LabelImportExport BackupExportSettings WorkspaceExportDialog
      YearEndArchiveExport SaftLedgerExport IifListExport WorkspaceArchiveExport AccountArchive`), 'settings-import'],
    [named(`SecuritySettings TeamSettings AccessReviewPanel ActiveSessionsSection PasskeySettings RecoveryCodesPanel RequireTwoStepPanel
      TwoPersonRulePanel ApprovalDelegatePanel roleDescriptions ConnectedAppsPanel AuditEvidencePackPanel RetentionSettingsPanel
      DeveloperSettings UsagePanel AISettings BillingSettings ReadCounterPanel`), 'settings-access'],
    [named(`RulesSettingsView RulesSettings RememberedChoices AllocationRulesSettings RequiredLabelRules BlueprintSettings DimensionsSettings
      LabelTreeControls LabelRoles GroupsSettings CustomFieldsSettings TagsSettings StagesSettings WorkspaceDimensionName ScheduleSettings`), 'settings-rules'],
    [/./, 'settings'],
  ],
  'components/ledger': [
    [named(`MonthEndCloseView ClosingBalanceCheck CloseComparisonPanel CloseJourneyPanel CloseStepsEditor GroupCloseStatus PeriodClosingPanel
      WorkpapersPanel TimeMachine`), 'close'],
    [named(`BalanceSheetReport BalanceSheetView BalanceSheetAccountRows CashFlowView ProfitAndLossView StatementColumns StatementFormatControls
      TrialBalanceView BudgetComparisonNotice OwnerLens PivotSheetView PivotSheet PivotExportButtons StatementChangeReview`), 'statements'],
    [named(`ReconciliationView ReconciliationWizard Reconciliation useReconciliationModel BankFeedImport StatementImporter BankLineActionDialog
      CreateFromBankLine`), 'reconcile'],
    [/./, 'ledger'],
  ],
  'components/common': [
    [named(`PartyModal OpeningDocumentsDialog PartyProfilePanel SpreadDialog PartyDetailView MergePartyDialog UnappliedPayments PartyLinkPanel
      RecordDetailsDrawer PartyRowActions PartyOpeningBalance RecordDetailsForm PartyDetailButton`), 'contacts'],
    [/./, 'common'],
  ],
  'components/finance': [
    [named('TaxManager TaxReserveWidget'), 'taxes'],
    [/./, 'finance'],
  ],
  'components/sales': [
    [named('CustomerPortalPage PublicInvoicePage PublicEstimatePage'), 'public-pages'],
    [named(`EstimatesView EstimateDepositDialog EstimateLinesEditor EstimateSignLink MilestoneSchedule OrderDeliveryDialog OrderInvoiceDialog`), 'estimates'],
    [/./, 'sales'],
  ],
  'components/reporting': [
    [named('ReportPicker'), 'report-picker'],
    [/./, 'reporting'],
  ],
  'components': [[/./, 'dashboard']],
};

const FOLDERS: Record<string, string> = {
  'core/auth': 'sign-in', 'components/auth': 'sign-in', 'core/layout': 'layout', core: 'layout', 'components/public': 'public-pages',
  hooks: 'actions', 'hooks/transactionActions': 'actions', extensions: 'modules', 'extensions/loans': 'modules', 'extensions/verticalAccounting': 'modules',
  'components/onboarding': 'onboarding-screens', 'components/system': 'system', 'components/admin': 'admin',
};

export function areaFor(file: string): string {
  if (STARTUP.has(file)) return 'startup';
  const folder = path.posix.dirname(file).replace(/^src\//, '');
  const name = path.posix.basename(file).replace(/\.tsx?$/, '');
  const split = SPLITS[folder]?.find(([match]) => match.test(name));
  if (split) return split[1];
  return FOLDERS[folder] ?? path.posix.basename(folder);
}
