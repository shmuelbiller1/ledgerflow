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
      ImportDuplicateChoices ImportCountsSummary MigrationTrialBalanceProof MoveBooksSteps LabelImportExport BackupExportSettings WorkspaceExportDialog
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

/**
 * The words a helper returns for a screen (`src/lib`, `src/services`, `src/stores`, `src/config`). A helper is used by
 * screens of many folders, so its words are grouped by what they are about, in areas small enough that opening one
 * screen does not download another's.
 */
const HELPERS: [RegExp, string][] = [
  [/^config\/(screenShortcuts|shortcuts)/, 'shortcuts'],
  [/^config\/partySides/, 'party-words'],
  [/^lib\/algorithms\//, 'insight-words'],
  [/MatchingEngine|StrategicExpert|strategicEngine|TruthEngine|algorithm|ownerAdvisor/i, 'insight-words'],
  [/^lib\/(tax|rules)\//, 'tax-words'],
  [/taxCodes|taxRecompute|registrationThreshold|usQuarterJourney|israel|1099|vendorTax|customerTax|nexus/i, 'tax-words'],
  [/import|migration|Archive|workspaceExports|iif|xero|sage|odoo|zoho|parser|Csv|nacha|bankLine|bankFeed|bankRules|oneSided|reconcil|statementScope|rulesEngine|receipt/i, 'import-words'],
  [/stock|inventor|warehouse|landed|kit|bundle|serial|lot|cycle|consign|reorder|barcode|units|shipping|deliver|slowMoving|location|asset|depreciat/i, 'stock-words'],
  [/payroll|pto|hourly|employee|time|expense|gsa|mileage/i, 'people-words'],
  [/close|period|audit|integrity|ledgerHealth|forensic|dataCheck|dataQuality|booksSafety|journal|posting|recurring|prepaid|loan|fxReval|pettyCash|cashMovement|openingBalance|accountMerge|accountGroups|accountRegister|autoReversal/i, 'books-words'],
  [/invoice|bill|credit|estimate|quote|purchase|sales|customer|vendor|price|proposal|milestone|dunning|blanket|subscription|email|document|branding|discount|party|contact|approval|retention|aging|undo/i, 'trade-words'],
  [/report|statement|dashboard|pivot|chart|budget|ratio|benchmark|lender|accountantExport|group|expected|needsAttention|figure|goldenYear/i, 'report-words'],
  [/label|dimension|split|allocation|project|stage|task|tag|customField|editable|inline|recordDetail|recordWrite|comment|clientQuer|textShape|savedView|listSaved|recent/i, 'record-words'],
  [/./, 'app-help'],
];

export function areaFor(file: string): string {
  if (STARTUP.has(file)) return 'startup';
  const helper = /^src\/((?:lib|services|stores|config|modules)\/.*)\.tsx?$/.exec(file)?.[1];
  if (helper) return HELPERS.find(([match]) => match.test(helper))![1];
  const folder = path.posix.dirname(file).replace(/^src\//, '');
  const name = path.posix.basename(file).replace(/\.tsx?$/, '');
  const split = SPLITS[folder]?.find(([match]) => match.test(name));
  if (split) return split[1];
  return FOLDERS[folder] ?? path.posix.basename(folder);
}
