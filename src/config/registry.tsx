import { menuRows } from '../locales/both/menu';
import { navigationFor } from './businessNavigation';
/*
 * REGISTRY MAP - HOW TO MODIFY:
 * ---------------------------------
 * - VIEW_COMPONENTS: Register new main components here (lazy loaded).
 * - APP_TABS: Register left sidebar navigation tabs.
 * - NAV_GROUPS: Categorize sidebar tabs into dropdowns.
 * - SYSTEM_COMMANDS: Add new commands for the CMD+K palette.
 * - DASHBOARD_KPI_REGISTRY: Add new top-level dashboard metrics.
 * - ANALYTICAL_LENSES_REGISTRY: Add tools for the Intelligence Center.
 * - *_TABS_REGISTRY: Inner navigation tabs for specific views (Reports, Settings, etc).
 */


import { withScreenHelp } from './screenHelp';
import heOnlinePayments from '../locales/he/online-payments.json' with { type: 'json' };
import { SYSTEM_GLOSSARY as sharedSystemGlossary } from './systemGlossary';
import { discoverPluginModules, extractPluginRouteIds } from './pluginDiscovery';
import type { ElementType } from 'react';
import { screenLazy } from '../lib/screenLazy';
import type { LucideIcon } from 'lucide-react';
import {
  FileArchive, CalendarClock,
  BarChart3, Activity, FileText, Database, Layers, 
  ArrowDownRight, ArrowUpRight, Users, RefreshCw, 
  ShieldCheck, Terminal as TerminalIcon, Settings, Building, Cpu as CpuIcon,
  Target, Briefcase, Hourglass, Sparkles, 
  TrendingUp, TrendingDown, DollarSign, Calendar, Sliders, SlidersHorizontal,
  Home, CreditCard, Clock, FileSignature, Zap, ShoppingCart, Headphones, Search, Package, CalendarDays, Globe, Truck, Handshake, ClipboardCheck, GitMerge, Scale, Barcode, RotateCcw, Coins, Wallet, Filter, MailWarning, Blocks, PackageCheck, ArrowLeftRight
, Receipt, Tag , PieChart, Inbox, BookOpen, FileSpreadsheet, Upload, Mail, Palette, Hash, MessageCircleQuestion, BellRing, FolderTree, MessageSquareText, Split, BadgePercent, UserCheck, ListChecks, MapPin, LayoutGrid } from 'lucide-react';
import { shellWords } from '../locales/areas/shell-words';

/** Starts an import when a component is first rendered, keeps the loader, and waits for the screen's words. */
function lazy(factory: () => Promise<{ default: ElementType }>) {
  const Component = screenLazy(factory as Parameters<typeof screenLazy>[0]) as ReturnType<typeof screenLazy> & { preload?: () => Promise<unknown> };
  Component.preload = factory;
  return Component;
}

// Plugin Discovery Engine (Upgraded to dynamic code-splitting and bundle optimization - Point 5)
// Vite replaces the call at build time; outside Vite (unit tests) there are simply no plugins.
const pluginModules = discoverPluginModules();
const dynamicTabs: AppTabDefinition[] = [];
const dynamicComponents: Record<string, ElementType> = {};
for (const path of Object.keys(pluginModules)) {
  const [fileName] = extractPluginRouteIds([path]);
  if (fileName) {
    const formattedName = fileName.replace(/([A-Z])/g, ' $1').trim();

    // Wrap component lazily using React.lazy code-splitting
    dynamicComponents[fileName] = lazy(() =>
      pluginModules[path]().then((mod) => ({ default: mod.default })),
    );

    dynamicTabs.push({
      ...navigationFor(fileName),
      id: fileName,
      label: { en: formattedName, he: formattedName },
      icon: Layers,
      groupId: 'plugins',
      get help() { return shellWords.t('registry.screenProvidesInstalledExtensionUse'); }
    });
  }
}

// 1. Definition of all View Components
export const VIEW_COMPONENTS: Record<string, ElementType> = {
  'inventory': lazy(() => import('../components/inventory/Inventory')),
  'practice': lazy(() => import('../components/dashboard/PracticeView')),
  'accept-invite': lazy(() => import('../components/auth/AcceptInviteView')),
  ...dynamicComponents,
  'dashboard': lazy(() => import('../components/Dashboard')),
  'architecture': lazy(() => import('../components/system/ArchitectureViewer')),
  'intelligence': lazy(() => import('../components/intelligence/IntelligenceCenter')),
  'copilot': lazy(() => import('../components/intelligence/Copilot')),
  'audit': lazy(() => import('../components/forensics/ForensicAudit')),
  'transactions': lazy(() => import('../components/ledger/TransactionGrid')),
  'register': lazy(() => import('../components/finance/AccountRegisterView')),
  'general-ledger': lazy(() => import('../components/ledger/GeneralLedgerView')),
  'statement': lazy(() => import('../components/reporting/StatementView')),
  'payments': lazy(() => import('../components/finance/PaymentsView')),
  'tax-liability': lazy(() => import('../components/reporting/TaxLiabilityView')),
  'estimates': lazy(() => import('../components/sales/EstimatesView')),
  'crm': lazy(() => import('../areas/crm/ui/CrmView')),
  'projects': lazy(() => import('../components/projects/Projects')),
  'reports': lazy(() => import('../components/reporting/Reports')),
  'ledger': lazy(() => import('../components/ledger/TwoLensesLedger')),
  'sales': lazy(() => import('../components/sales/Sales')),
  'purchases': lazy(() => import('../components/purchases/Purchases')),
  'purchase-orders': lazy(() => import('../components/purchases/PurchaseOrdersView')),
  'loans': lazy(() => import('../components/finance/LoansView')),
  'petty-cash': lazy(() => import('../components/finance/PettyCashView')),
  'payroll': lazy(() => import('../components/hr/PayrollView')),
  'assets': lazy(() => import('../areas/assets/ui/FixedAssetsView')),
  'settings': lazy(() => import('../components/platform/Settings')),
  'api-hub': lazy(() => import('../components/platform/ApiHub')),
  'reconciliation': lazy(() => import('../components/ledger/Reconciliation')),
  'banking': lazy(() => import('../components/banking/Banking')),
  'forecaster': lazy(() => import('../components/planning/CashFlowPredictor')),
  'budgets': lazy(() => import('../components/planning/BudgetManager')),
  'time-machine': lazy(() => import('../components/ledger/TimeMachine')),
  'inbox': lazy(() => import('../components/ledger/InboxView')),
  'email-inbox': lazy(() => import('../areas/email/ui/EmailInboxView')),
  'month-end-close': lazy(() => import('../components/ledger/MonthEndCloseView')),
  'fiscal-periods': lazy(() => import('../components/finance/FiscalPeriodManager')),
  'ask': lazy(() => import('../components/ledger/AskLoop')),
  'sandbox-review': lazy(() => import('../components/ledger/SandboxReviewView')),
  'magic': lazy(() => import('../components/ledger/MagicEntry')),
  'vault': lazy(() => import('../components/forensics/Vault')),
      'audit-trail': lazy(() => import('../components/forensics/WhoDidWhat')),
  'client-queries': lazy(() => import('../components/ledger/ClientQueriesView')),
  'accountant-queue': lazy(() => import('../components/ledger/AccountantQueueView')),
  'tasks': lazy(() => import('../areas/work/ui/TasksView')),
  'time': lazy(() => import('../components/collaboration/TimeView')),
  'recurring': lazy(() => import('../components/ledger/RecurringTransactionsView')),
  'system-command-center': lazy(() => import('../components/platform/SystemCommandCenter')),
  'consolidation': lazy(() => import('../components/finance/Consolidation')),
  'credit-notes': lazy(() => import('../components/finance/CreditNotesView')),
  'intercompany': lazy(() => import('../components/finance/IntercompanyManager')),
  'taxes': lazy(() => import('../components/finance/TaxManager')),
  'support': lazy(() => import('../components/support/SupportView')),
  'help': lazy(() => import('../components/support/HelpGuideView')),
  'glossary': lazy(() => import('../components/support/GlossaryView')),
  'data-health': lazy(() => import('../components/system/DataHealthView')),
  'charts': lazy(() => import('../components/finance/FinancialChartsDashboard')),
  'query-builder': lazy(() => import('../components/ledger/QueryView')),
  'pricing': lazy(() => import('../components/commercial/PricingPage').then(m => ({ default: m.PricingPage }))),
};

export interface AppTabDefinition {
  help: string;
  /** A-201: the same description in Hebrew, attached by `withScreenHelp()` */
  helpHe?: string;
  id: string;
  label: Record<string, string>;
  icon: LucideIcon;
  groupId?: string;
  requiresOwner?: boolean;
  isAdvanced: boolean;
  /** Presentation recommendations, never an access policy. */
  businessTypes: string[];
  /** Demo screen on made-up data: only with the developer switch on (FOR_YOU 11). */
  developerOnly?: boolean;
}

export { isTabVisible } from './tabVisibility';

export const APP_TABS: AppTabDefinition[] = withScreenHelp<Omit<AppTabDefinition, 'help'>>([
  { id: 'dashboard', label: menuRows['registry.dashboard.label'], icon: Home, groupId: 'dashboard' },
  { id: 'inbox', label: menuRows['registry.inbox.label'], icon: Inbox, groupId: 'dashboard' },
  { id: 'email-inbox', label: menuRows['registry.email-inbox.label'], icon: Mail, groupId: 'dashboard' },
  { id: 'practice', label: menuRows['registry.practice.label'], icon: Briefcase, groupId: 'dashboard' },
  { id: 'copilot', label: menuRows['registry.copilot.label'], icon: Sparkles, groupId: 'dashboard' },

  { id: 'transactions', label: menuRows['registry.transactions.label'], icon: Layers, groupId: 'transactions' },
  { id: 'credit-notes', label: menuRows['registry.credit-notes.label'], icon: RotateCcw, groupId: 'transactions' },
  { id: 'assets', label: menuRows['registry.assets.label'], icon: Building, groupId: 'transactions' },
  { id: 'register', label: menuRows['registry.register.label'], icon: BookOpen, groupId: 'transactions' },
  { id: 'ledger', label: menuRows['registry.ledger.label'], icon: Database, groupId: 'transactions' },
  { id: 'intercompany', label: menuRows['registry.intercompany.label'], icon: ArrowLeftRight, groupId: 'transactions' },
  { id: 'recurring', label: menuRows['registry.recurring.label'], icon: RefreshCw, groupId: 'transactions' },
  { id: 'query-builder', label: menuRows['registry.query-builder.label'], icon: Filter, groupId: 'transactions' },
  { id: 'banking', label: menuRows['registry.banking.label'], icon: Building, groupId: 'transactions' },
  { id: 'audit-trail', label: menuRows['registry.audit-trail.label'], icon: Search, groupId: 'transactions' },
  { id: 'client-queries', label: menuRows['registry.client-queries.label'], icon: MessageCircleQuestion, groupId: 'transactions' },
  { id: 'tasks', label: menuRows['registry.tasks.label'], icon: ListChecks, groupId: 'transactions' },

  { id: 'reconciliation', label: menuRows['registry.reconciliation.label'], icon: RefreshCw, groupId: 'reconcile' },
  { id: 'month-end-close', label: menuRows['registry.month-end-close.label'], icon: ClipboardCheck, groupId: 'reconcile' },
  { id: 'fiscal-periods', label: menuRows['registry.fiscal-periods.label'], icon: CalendarDays, groupId: 'reconcile' },

  { id: 'sales', label: menuRows['registry.sales.label'], icon: ArrowUpRight, groupId: 'money_in' },
  { id: 'estimates', label: menuRows['registry.estimates.label'], icon: FileSignature, groupId: 'money_in' },
  { id: 'crm', label: menuRows['registry.crm.label'], icon: Users, groupId: 'money_in' },
  { id: 'payments', label: menuRows['registry.payments.label'], icon: DollarSign, groupId: 'money_in' },
  { id: 'time', label: menuRows['registry.time.label'], icon: Clock, groupId: 'money_in' },
  
  { id: 'purchases', label: menuRows['registry.purchases.label'], icon: ArrowDownRight, groupId: 'money_out' },
  { id: 'purchase-orders', label: menuRows['registry.purchase-orders.label'], icon: ShoppingCart, groupId: 'money_out' },
  // BB-07: in the menu when their module is on (Settings → Modules)
  { id: 'inventory', label: menuRows['registry.inventory.label'], icon: Package, groupId: 'money_out' },
  { id: 'loans', label: menuRows['registry.loans.label'], icon: Coins, groupId: 'money_out' },
  { id: 'petty-cash', label: menuRows['registry.petty-cash.label'], icon: Wallet, groupId: 'money_out' },
  { id: 'payroll', label: menuRows['registry.payroll.label'], icon: Users, groupId: 'money_out' },

  { id: 'reports', label: menuRows['registry.reports.label'], icon: FileText, groupId: 'reports' },
  { id: 'charts', label: menuRows['registry.charts.label'], icon: PieChart, groupId: 'reports' },
  { id: 'forecaster', label: menuRows['registry.forecaster.label'], icon: TrendingUp, groupId: 'reports' },
  { id: 'budgets', label: menuRows['registry.budgets.label'], icon: Target, groupId: 'reports' },
  { id: 'projects', label: menuRows['registry.projects.label'], icon: Briefcase, groupId: 'reports' },
  { id: 'intelligence', label: menuRows['registry.intelligence.label'], icon: BarChart3, groupId: 'reports' },

  { id: 'settings', label: menuRows['registry.settings.label'], icon: Settings, groupId: 'settings' },
  { id: 'data-health', label: menuRows['registry.data-health.label'], icon: ShieldCheck, groupId: 'settings' },
  { id: 'support', label: menuRows['registry.support.label'], icon: Headphones, groupId: 'settings' },
  { id: 'help', label: menuRows['registry.help.label'], icon: BookOpen, groupId: 'settings' },
  { id: 'glossary', label: menuRows['registry.glossary.label'], icon: BookOpen, groupId: 'settings' },
  { id: 'vault', label: menuRows['registry.vault.label'], icon: ShieldCheck, groupId: 'settings' },
  { id: 'pricing', label: menuRows['registry.pricing.label'], icon: Zap, groupId: 'settings' },
  { id: 'api-hub', label: menuRows['registry.api-hub.label'], icon: TerminalIcon, groupId: 'settings' },
  { id: 'system-command-center', label: menuRows['registry.system-command-center.label'], icon: Building, groupId: 'settings', requiresOwner: true }
].map(tab => ({ ...tab, ...navigationFor(tab.id) })), 'main');

export const NAV_GROUPS: Record<string, Record<string, string>> = {
  dashboard: menuRows['registry.dashboard'],
  transactions: menuRows['registry.transactions'],
  reconcile: menuRows['registry.reconcile'],
  money_in: menuRows['registry.money_in'],
  money_out: menuRows['registry.money_out'],
  reports: menuRows['registry.reports'],
  settings: menuRows['registry.settings']
};

export const getVisibleTabs = (lang: string, isOwner: boolean, hiddenTabs?: string[]) => {
  const groups: Record<string, { id: string; label: string; icon: LucideIcon }[]> = Object.keys(NAV_GROUPS).reduce((acc, key) => {
    acc[key] = [];
    return acc;
  }, {} as Record<string, { id: string; label: string; icon: LucideIcon }[]>);

  const dynamicGroups: Record<string, { id: string; label: string; icon: LucideIcon }[]> = {};

  APP_TABS.forEach(tab => {
    if (tab.requiresOwner && !isOwner) return;
    if (hiddenTabs && hiddenTabs.includes(tab.id)) return;
    if (tab.groupId === 'hidden') return;
    
    if (groups[tab.groupId || '']) {
      groups[tab.groupId || ''].push({
        id: tab.id,
        label: tab.label[lang] || tab.label['en'],
        icon: tab.icon
      });
    } else {
      if (!dynamicGroups[tab.groupId || '']) dynamicGroups[tab.groupId || ''] = [];
      dynamicGroups[tab.groupId || ''].push({
        id: tab.id,
        label: tab.label[lang] || tab.label['en'],
        icon: tab.icon
      });
    }
  });

  return Object.keys(groups)
    .filter(groupId => groups[groupId].length > 0)
    .map(groupId => ({
      id: groupId,
      label: NAV_GROUPS[groupId] ? (NAV_GROUPS[groupId][lang] || NAV_GROUPS[groupId]['en']) : groupId,
      items: groups[groupId]
    }))
    .concat(
      Object.keys(dynamicGroups).map(groupId => ({
        id: groupId,
        label: groupId,
        items: dynamicGroups[groupId]
      }))
    );
};

export const SYSTEM_GLOSSARY = sharedSystemGlossary;

export interface CommandDefinition {
  id: string;
  label: { en: string; he: string };
  category: string;
  actionId: string;
  payload?: Record<string, unknown>;
}

export const SYSTEM_COMMANDS: CommandDefinition[] = [
  { id: 'export-data', label: menuRows['registry.export-data.label'], category: 'Data', actionId: 'export' },
  { id: 'reconcile', label: menuRows['registry.reconcile.label'], category: 'Operations', actionId: 'start-reconciliation' },
  { id: 'generate-report', label: menuRows['registry.generate-report.label'], category: 'Insights', actionId: 'reports' },
  { id: 'calibrate', label: menuRows['registry.calibrate.label'], category: 'System', actionId: 'open-converter' },
  { id: 'quick-entry', label: menuRows['registry.quick-entry.label'], category: 'Operations', actionId: 'quick-entry' },
  { id: 'switch-tab-ledger', label: menuRows['registry.switch-tab-ledger.label'], category: 'Navigation', actionId: 'switch-tab', payload: { tab: 'ledger' } },
  { id: 'switch-tab-reports', label: menuRows['registry.switch-tab-reports.label'], category: 'Navigation', actionId: 'switch-tab', payload: { tab: 'reports' } },
  { id: 'health-check', label: menuRows['registry.health-check.label'], category: 'System', actionId: 'open-health-check' },
  { id: 'fiscal-periods', label: menuRows['registry.fiscal-periods.label2'], category: 'System', actionId: 'switch-tab', payload: { tab: 'fiscal-periods' } },
  { id: 'run-audit', label: menuRows['registry.run-audit.label'], category: 'System', actionId: 'open-health-check' },
  { id: 'system-center', label: menuRows['registry.system-center.label'], category: 'System', actionId: 'open-command-center' },
  { id: 'settings-currency', label: menuRows['registry.settings-currency.label'], category: 'Settings', actionId: 'switch-tab', payload: { tab: 'settings', subTab: 'localization' } },
  { id: 'settings-taxes', label: menuRows['registry.settings-taxes.label'], category: 'Settings', actionId: 'switch-tab', payload: { tab: 'settings', subTab: 'taxes' } },
  { id: 'settings-team', label: menuRows['registry.settings-team.label'], category: 'Settings', actionId: 'switch-tab', payload: { tab: 'settings', subTab: 'team' } },
  { id: 'settings-profile', label: menuRows['registry.settings-profile.label'], category: 'Settings', actionId: 'switch-tab', payload: { tab: 'settings', subTab: 'profile' } },
  { id: 'keyboard-shortcuts', label: menuRows['registry.keyboard-shortcuts.label'], category: 'Help', actionId: 'open-shortcuts' }
];

interface DashboardKpiStats {
  revenue: string; revenueTrend: number;
  expenses: string; expensesTrend: number;
  netCash: string; netCashTrend: number;
  runway: number;
}

export interface DashboardKpiDefinition {
  id: string;
  title: Record<string, string>;
  icon: LucideIcon;
  color: 'emerald' | 'rose' | 'azure' | 'amber';
  actionId: string;
  actionPayload?: Record<string, unknown>;
  valueExtractor: (stats: DashboardKpiStats) => string;
  trendExtractor: (stats: DashboardKpiStats) => number;
}

export const DASHBOARD_KPI_REGISTRY: DashboardKpiDefinition[] = [
  {
    id: 'revenue',
    title: menuRows['registry.revenue.title'],
    icon: TrendingUp,
    color: 'emerald',
    actionId: 'drill-down',
    actionPayload: { type: 'income' },
    valueExtractor: (stats) => stats.revenue,
    trendExtractor: (stats) => stats.revenueTrend
  },
  {
    id: 'expenses',
    title: menuRows['registry.expenses.title'],
    icon: TrendingDown,
    color: 'rose',
    actionId: 'drill-down',
    actionPayload: { type: 'expense' },
    valueExtractor: (stats) => stats.expenses,
    trendExtractor: (stats) => stats.expensesTrend
  },
  {
    id: 'netCash',
    title: menuRows['registry.netCash.title'],
    icon: DollarSign,
    color: 'azure',
    actionId: 'drill-down',
    valueExtractor: (stats) => stats.netCash,
    trendExtractor: (stats) => stats.netCashTrend
  },
  {
    id: 'runway',
    title: menuRows['registry.runway.title'],
    icon: Calendar,
    color: 'amber',
    actionId: 'switch-tab',
    actionPayload: { tab: 'forecaster' },
    valueExtractor: (stats) => shellWords.t('registry.mo', { runway: stats.runway }),
    trendExtractor: () => 0
  }
];

export const REPORT_COMPONENTS: Record<string, ElementType> = {
  'CustomerCohortsReportView': lazy(() => import('../components/reporting/CustomerCohortsReportView')),
  'AssetRegisterReportView': lazy(() => import('../components/reporting/AssetRegisterReportView')),
  'OneSidedTransfersReportView': lazy(() => import('../components/reporting/OneSidedTransfersReportView')),
  'BudgetActualReportView': lazy(() => import('../components/reporting/BudgetActualReportView')),
  'TrialBalanceView': lazy(() => import('../components/ledger/TrialBalanceView')),
  'PNLView': lazy(() => import('../components/ledger/ProfitAndLossView')),
  'BalanceSheetReportView': lazy(() => import('../components/ledger/BalanceSheetView')),
  'GroupSummaryReportView': lazy(() => import('../components/reporting/GroupSummaryReportView')),
  'AskBooksView': lazy(() => import('../components/reporting/AskBooksView')),
  'LabelProfitReportView': lazy(() => import('../components/reporting/LabelProfitReportView')),
  'LabelBalanceSheetReportView': lazy(() => import('../components/reporting/LabelBalanceSheetReportView')),
  'GoodsNotBilledReportView': lazy(() => import('../components/reporting/GoodsNotBilledReportView')),
  'CommissionReportView': lazy(() => import('../components/reporting/CommissionReportView')),
  'BackordersReportView': lazy(() => import('../components/reporting/BackordersReportView')),
  'Form856ReportView': lazy(() => import('../components/reporting/Form856ReportView')),
  'UniformStructureReportView': lazy(() => import('../components/reporting/UniformStructureReportView')),
  'StockAgingReportView': lazy(() => import('../components/reporting/StockAgingReportView')),
  'SlowMovingStockView': lazy(() => import('../components/reporting/SlowMovingStockView')),
  'ProfitabilityByView': lazy(() => import('../components/reporting/ProfitabilityByView')),
  'HeldBackView': lazy(() => import('../areas/sales/ui/HeldBackView')),
  'WorkInProgressView': lazy(() => import('../areas/work/ui/WorkInProgressView')),
  'ItemRegisterReportView': lazy(() => import('../components/reporting/ItemRegisterReportView')),
  'DepreciationLedgerReportView': lazy(() => import('../components/reporting/DepreciationLedgerReportView')),
  'BankClearanceReportView': lazy(() => import('../components/reporting/BankClearanceReportView')),
  'InventoryDetailsReportView': lazy(() => import('../components/reporting/InventoryDetailsReportView')),
  'StockSourcesUsesReportView': lazy(() => import('../components/reporting/StockSourcesUsesReportView')),
  'CashFlowView': lazy(() => import('../components/ledger/CashFlowView')),
  'ARAgingReportView': lazy(() => import('../components/reporting/ARAgingReportView')),
  'APAgingReportView': lazy(() => import('../components/reporting/APAgingReportView')),
  'GeneralLedgerView': lazy(() => import('../components/ledger/GeneralLedgerView')),
  'StatementView': lazy(() => import('../components/reporting/StatementView')),
  'TaxLiabilityView': lazy(() => import('../components/reporting/TaxLiabilityView')),
  'AccountantExportPackView': lazy(() => import('../components/reporting/AccountantExportPackView')),
  'YearEndPackView': lazy(() => import('../components/reporting/YearEndPackView')),
  'ExpenseByCategoryReportView': lazy(() => import('../components/reporting/ExpenseByCategoryReportView')),
  'IncomeBySourceReportView': lazy(() => import('../components/reporting/IncomeBySourceReportView')),
  'TopExpensesIncomeReportView': lazy(() => import('../components/reporting/TopExpensesIncomeReportView')),
  'AverageMonthlyReportView': lazy(() => import('../components/reporting/AverageMonthlyReportView')),
  'TagBreakdownReportView': lazy(() => import('../components/reporting/TagBreakdownReportView')),
  'PartyLinkedTrialBalanceView': lazy(() => import('../components/reporting/PartyLinkedTrialBalanceView')),
  'ImportAcceptanceView': lazy(() => import('../components/reporting/ImportAcceptanceView')),
  'SalesTrendsView': lazy(() => import('../components/reporting/DocumentTrendsView').then(module => ({default:module.SalesTrendsView}))),
  'PurchaseTrendsView': lazy(() => import('../components/reporting/DocumentTrendsView').then(module => ({default:module.PurchaseTrendsView}))),
  'PaymentMethodSummaryView': lazy(() => import('../components/reporting/PaymentMethodSummaryView')),
  'SpreadWaterfallView': lazy(() => import('../components/reporting/SpreadWaterfallView')),
  'ExchangeRateHistoryView': lazy(() => import('../components/reporting/ExchangeRateHistoryView')),
  'OpenAdvancesView': lazy(() => import('../components/reporting/OpenAdvancesView')),
  'FinancialRatiosReportView': lazy(() => import('../components/reporting/FinancialRatiosReportView')),
  'VendorWithholdingView': lazy(() => import('../components/reporting/VendorWithholdingView')),
  'CustomerTaxCertificatesView': lazy(() => import('../components/reporting/CustomerTaxCertificatesView')),
  'VendorTaxRecordsView': lazy(() => import('../components/reporting/VendorTaxRecordsView')),
  'DiscountMismatchView': lazy(() => import('../components/reporting/DiscountMismatchView')),
  'RegistrationThresholdWatchReportView': lazy(() => import('../components/reporting/RegistrationThresholdWatchReportView')),
  'EcSalesListReportView': lazy(() => import('../components/reporting/EcSalesListReportView')),
  'IntrastatReportView': lazy(() => import('../components/reporting/IntrastatReportView')),
  'UseTaxReportView': lazy(() => import('../components/reporting/UseTaxReportView')),
  'ImportServicesReportView': lazy(() => import('../components/reporting/ImportServicesReportView')),
  'ExpensePolicyReportView': lazy(() => import('../components/reporting/ExpensePolicyReportView')),
  'CycleCountReportView': lazy(() => import('../components/reporting/CycleCountReportView')),
  'VendorScorecardReportView': lazy(() => import('../components/reporting/VendorScorecardReportView')),
  'VendorPriceHistoryReportView': lazy(() => import('../components/reporting/VendorPriceHistoryReportView')),
  'SubscriptionPlansReportView': lazy(() => import('../components/reporting/SubscriptionPlansReportView')),
  'CustomerLifetimeValueReportView': lazy(() => import('../components/reporting/CustomerLifetimeValueReportView')),
  'RulePackCoverageReportView': lazy(() => import('../components/reporting/RulePackCoverageReportView')),
  'CustomerCreditLimitReportView': lazy(() => import('../components/reporting/CustomerCreditLimitReportView')),
  'AgedReceivablesByRepReportView': lazy(() => import('../components/reporting/AgedReceivablesByRepReportView')),
  'GrossMarginByItemGroupReportView': lazy(() => import('../components/reporting/GrossMarginByItemGroupReportView')),
  'TopPartiesReportView': lazy(() => import('../components/reporting/TopPartiesReportView')),
  'InventoryTurnoverReportView': lazy(() => import('../components/reporting/InventoryTurnoverReportView')),
  'ExpenseByEmployeeReportView': lazy(() => import('../components/reporting/ExpenseByEmployeeReportView')),
  'TimeByProjectReportView': lazy(() => import('../areas/work/ui/TimeByProjectReportView')),
  'BankHolidaysReportView': lazy(() => import('../components/reporting/BankHolidaysReportView')),
  'IsraeliBankCodesReportView': lazy(() => import('../components/reporting/IsraeliBankCodesReportView')),
  'GsaPerDiemReportView': lazy(() => import('../components/reporting/GsaPerDiemReportView')),
  'ThreeWayMatchReviewView': lazy(() => import('../components/reporting/ThreeWayMatchReviewView')),
  'ExpenseReceiptChecklistReportView': lazy(() => import('../components/reporting/ExpenseReceiptChecklistReportView')),
  'MilestoneBillingReportView': lazy(() => import('../areas/work/ui/MilestoneBillingReportView')),
  'ReorderSuggestionsReportView': lazy(() => import('../components/reporting/ReorderSuggestionsReportView')),
  'DunningLettersReportView': lazy(() => import('../components/reporting/DunningLettersReportView')),
  'PriceListImportView': lazy(() => import('../components/platform/settings/PriceListImportView')),
  'DuplicateContactReviewReportView': lazy(() => import('../components/reporting/DuplicateContactReviewReportView')),
  'PurchasePriceVarianceReportView': lazy(() => import('../components/reporting/PurchasePriceVarianceReportView')),
  'SalesByTerritoryReportView': lazy(() => import('../components/reporting/SalesByTerritoryReportView')),
  'RetentionReviewReportView': lazy(() => import('../components/reporting/RetentionReviewReportView')),
  'DuplicateBillsReviewView': lazy(() => import('../components/reporting/DuplicateBillsReviewView')),
  'DocumentNumberGapsReportView': lazy(() => import('../components/reporting/DocumentNumberGapsReportView')),
  'CashForecast13WeekView': lazy(() => import('../components/reporting/CashForecast13WeekView')),
  'Vendor1099ReadinessReportView': lazy(() => import('../components/reporting/Vendor1099ReadinessReportView')),
  'GoldenTaxFixturesReportView': lazy(() => import('../components/reporting/GoldenTaxFixturesReportView')),
  'UsQuarterJourneyReportView': lazy(() => import('../components/reporting/UsQuarterJourneyReportView')),
  'VendorQuotesCompareView': lazy(() => import('../components/reporting/VendorQuotesCompareView')),
  'CustomerItemCodesView': lazy(() => import('../components/reporting/CustomerItemCodesView')),
  'ShippingMethodsView': lazy(() => import('../components/reporting/ShippingMethodsView')),
  'BillRetentionReportView': lazy(() => import('../components/reporting/BillRetentionReportView')),
  'AgedInventoryByLotReportView': lazy(() => import('../components/reporting/AgedInventoryByLotReportView')),
  'WorkOrdersView': lazy(() => import('../components/reporting/WorkOrdersView')),
  'IsraeliAnnualPartySummaryView': lazy(() => import('../components/reporting/IsraeliAnnualPartySummaryView')),
  'IsraelMonthJourneyReportView': lazy(() => import('../components/reporting/IsraelMonthJourneyReportView')),
  'RecordNotesReportView': lazy(() => import('../components/reporting/RecordNotesReportView')),
  'SerialLotLookupReportView': lazy(() => import('../components/reporting/SerialLotLookupReportView')),
  'LandedCostPreviewReportView': lazy(() => import('../components/reporting/LandedCostPreviewReportView')),
  'DeliveryNotesReportView': lazy(() => import('../components/reporting/DeliveryNotesReportView')),
  'CustomerQuotesReportView': lazy(() => import('../components/reporting/CustomerQuotesReportView')),
  'SalesTaxHolidaysReportView': lazy(() => import('../components/reporting/SalesTaxHolidaysReportView')),
  'QuoteVersionsReportView': lazy(() => import('../components/reporting/QuoteVersionsReportView')),
  'BlanketOrdersReportView': lazy(() => import('../components/reporting/BlanketOrdersReportView')),
  'CustomerGrossProfitView': lazy(() => import('../components/reporting/CustomerGrossProfitView')),
  'CompareReportView': lazy(() => import('../components/reporting/CompareReportView')),
  'OwnPagesView': lazy(() => import('../components/reporting/OwnPagesView')),
  'LabelValuePageView': lazy(() => import('../components/reporting/LabelValuePageView')),
  'InactiveItemsReportView': lazy(() => import('../components/reporting/InactiveItemsReportView')),
  'AccountBalancesAsOfView': lazy(() => import('../components/reporting/EverydayReportViews').then(module => ({default:module.AccountBalancesAsOfView}))),
  'PaymentPeriodByInvoiceDateView': lazy(() => import('../components/reporting/EverydayReportViews').then(module => ({default:module.PaymentPeriodByInvoiceDateView}))),
  'CustomerPeriodSummaryView': lazy(() => import('../components/reporting/PartyPeriodSummaryView').then(module => ({default:module.CustomerPeriodSummaryView}))),
  'SupplierPeriodSummaryView': lazy(() => import('../components/reporting/PartyPeriodSummaryView').then(module => ({default:module.SupplierPeriodSummaryView}))),
  'CustomerBalanceSummaryView': lazy(() => import('../components/reporting/CustomerBalanceSummaryView')),
  'VendorBalanceSummaryView': lazy(() => import('../components/reporting/VendorBalanceSummaryView')),
  'ContactBalanceSummaryView': lazy(() => import('../components/reporting/ContactBalanceSummaryView')),
  'TransactionsByCustomerView': lazy(() => import('../components/reporting/TransactionsByCustomerView')),
  'TransactionsByVendorView': lazy(() => import('../components/reporting/TransactionsByVendorView')),
  'TransactionsByReferenceView': lazy(() => import('../components/reporting/TransactionsByReferenceView')),
  'SalesByItemReportView': lazy(() => import('../components/reporting/SalesByItemReportView')),
  'InventoryValuationReportView': lazy(() => import('../components/reporting/InventoryValuationReportView')),
  'JournalSheetReportView': lazy(() => import('../components/reporting/JournalSheetReportView')),
  'MileageRatesReportView': lazy(() => import('../components/reporting/MileageRatesReportView')),
  'IlSelfEmploymentNiReportView': lazy(() => import('../components/reporting/IlSelfEmploymentNiReportView')),
  'IsraelAdvanceTaxReportView': lazy(() => import('../components/reporting/IsraelAdvanceTaxReportView')),
  'IsraelVatReportView': lazy(() => import('../components/reporting/IsraelVatReportView')),
  'BankingValidationReportView': lazy(() => import('../components/reporting/BankingValidationReportView')),
  'KitAssemblyReportView': lazy(() => import('../components/reporting/KitAssemblyReportView')),
  'StandardCostReportView': lazy(() => import('../components/reporting/StandardCostReportView')),
  'StockValueByLocationLotReportView': lazy(() => import('../components/reporting/StockValueByLocationLotReportView')),
  'UsNexusWatchReportView': lazy(() => import('../components/reporting/UsNexusWatchReportView')),
  'TaxCodeSuggestionsReportView': lazy(() => import('../components/reporting/TaxCodeSuggestionsReportView')),
  'EntityFilingsCalendarView': lazy(() => import('../components/reporting/EntityFilingsCalendarView')),
  'IsraeliDocumentTypesView': lazy(() => import('../components/reporting/IsraeliDocumentTypesView')),
  'Us1099PreviewReportView': lazy(() => import('../components/reporting/Us1099PreviewReportView')),
  'UsFilingCalendarReportView': lazy(() => import('../components/reporting/UsFilingCalendarReportView')),
  'ExpiringLotsReportView': lazy(() => import('../components/reporting/ExpiringLotsReportView')),
  'StockTransfersReportView': lazy(() => import('../components/reporting/StockTransfersReportView')),
  'DataQualityReportView': lazy(() => import('../components/reporting/DataQualityReportView')),
  'SampleYearBenchmarkReportView': lazy(() => import('../components/reporting/SampleYearBenchmarkReportView')),
  'AccountantQueueView': lazy(() => import('../components/ledger/AccountantQueueView')),
  'TaxReturnsByRegistrationView': lazy(() => import('../components/reporting/TaxReturnsByRegistrationView')),
  'SalesTaxByPlaceReportView': lazy(() => import('../components/reporting/SalesTaxByPlaceReportView')),
  'RuleOutcomeViewerReportView': lazy(() => import('../components/reporting/RuleOutcomeViewerReportView')),
  'IlAllocationNumbersReportView': lazy(() => import('../components/reporting/IlAllocationNumbersReportView')),
};

export const ANALYTICAL_LENSES_REGISTRY = withScreenHelp([
  { id: 'forensics_1', label: menuRows['registry.forensics_1.label'], componentName: 'ToolSandbox' },
  { id: 'forensics_2', label: menuRows['registry.forensics_2.label'], componentName: 'ToolSandbox' }
], 'lenses');

export const LENS_COMPONENTS: Record<string, ElementType> = {
  'ToolSandbox': lazy(() => import('../components/platform/ToolsCatalog'))
};
export const REPORT_TABS_REGISTRY = withScreenHelp([
  { id: 'customer-cohorts', label: menuRows['registry.customer-cohorts.label'], componentName: 'CustomerCohortsReportView', icon: Users },
  { id: 'asset-register', label: menuRows['registry.asset-register.label'], componentName: 'AssetRegisterReportView', icon: Building },
  { id: 'one-sided-transfers', label: menuRows['registry.one-sided-transfers.label'], componentName: 'OneSidedTransfersReportView', icon: ArrowLeftRight },
  { id: 'budget-actual', label: menuRows['registry.budget-actual.label'], componentName: 'BudgetActualReportView', icon: Target },
  { id: 'pnl', label: menuRows['registry.pnl.label'], componentName: 'PNLView', icon: Activity },
  { id: 'balance-sheet', label: menuRows['registry.balance-sheet.label'], componentName: 'BalanceSheetReportView', icon: Layers },
  { id: 'group-summary', label: menuRows['registry.group-summary.label'], componentName: 'GroupSummaryReportView', icon: FolderTree },
  { id: 'ask-books', label: menuRows['registry.ask-books.label'], componentName: 'AskBooksView', icon: MessageSquareText },
  { id: 'cash-flow', label: menuRows['registry.cash-flow.label'], componentName: 'CashFlowView', icon: RefreshCw },
  { id: 'trial-balance', label: menuRows['registry.trial-balance.label'], componentName: 'TrialBalanceView', icon: BookOpen },
  { id: 'party-linked-trial-balance', label: menuRows['registry.party-linked-trial-balance.label'], componentName: 'PartyLinkedTrialBalanceView', icon: BookOpen },
  { id: 'import-acceptance', label: menuRows['registry.import-acceptance.label'], componentName: 'ImportAcceptanceView', icon: BookOpen },
  { id: 'sales-trends', label: menuRows['registry.sales-trends.label'], componentName: 'SalesTrendsView', icon: TrendingUp },
  { id: 'purchase-trends', label: menuRows['registry.purchase-trends.label'], componentName: 'PurchaseTrendsView', icon: ShoppingCart },
  { id: 'sales-payment-summary', label: menuRows['registry.sales-payment-summary.label'], componentName: 'PaymentMethodSummaryView', icon: CreditCard },
  { id: 'deferred-revenue-waterfall', label: menuRows['registry.deferred-revenue-waterfall.label'], componentName: 'SpreadWaterfallView', icon: Calendar },
  { id: 'exchange-rates-used', label: menuRows['registry.exchange-rates-used.label'], componentName: 'ExchangeRateHistoryView', icon: TrendingUp },
  { id: 'open-advances', label: menuRows['registry.open-advances.label'], componentName: 'OpenAdvancesView', icon: Calendar },
  { id: 'financial-ratios', label: menuRows['registry.financial-ratios.label'], componentName: 'FinancialRatiosReportView', icon: Activity },
  { id: 'vendor-withholding', label: menuRows['registry.vendor-withholding.label'], componentName: 'VendorWithholdingView', icon: TrendingUp },
  { id: 'customer-tax-certificates', label: menuRows['registry.customer-tax-certificates.label'], componentName: 'CustomerTaxCertificatesView', icon: Receipt },
  { id: 'vendor-tax-records', label: menuRows['registry.vendor-tax-records.label'], componentName: 'VendorTaxRecordsView', icon: Receipt },
  { id: 'discount-mismatch', label: menuRows['registry.discount-mismatch.label'], componentName: 'DiscountMismatchView', icon: TrendingUp },
  { id: 'registration-threshold-watch', label: menuRows['registry.registration-threshold-watch.label'], componentName: 'RegistrationThresholdWatchReportView', icon: Scale },
  { id: 'ec-sales-list', label: menuRows['registry.ec-sales-list.label'], componentName: 'EcSalesListReportView', icon: Scale },
  { id: 'intrastat', label: menuRows['registry.intrastat.label'], componentName: 'IntrastatReportView', icon: Scale },
  { id: 'use-tax-review', label: menuRows['registry.use-tax-review.label'], componentName: 'UseTaxReportView', icon: Coins },
  { id: 'purchases-from-abroad', label: menuRows['registry.purchases-from-abroad.label'], componentName: 'ImportServicesReportView', icon: Globe },
  { id: 'expense-policy-check', label: menuRows['registry.expense-policy-check.label'], componentName: 'ExpensePolicyReportView', icon: Receipt },
  { id: 'cycle-count', label: menuRows['registry.cycle-count.label'], componentName: 'CycleCountReportView', icon: ClipboardCheck },
  { id: 'vendor-scorecard', label: menuRows['registry.vendor-scorecard.label'], componentName: 'VendorScorecardReportView', icon: TrendingUp },
  { id: 'vendor-price-history', label: menuRows['registry.vendor-price-history.label'], componentName: 'VendorPriceHistoryReportView', icon: TrendingUp },
  { id: 'three-way-match', label: menuRows['registry.three-way-match.label'], componentName: 'ThreeWayMatchReviewView', icon: ListChecks },
  { id: 'customer-lifetime-value', label: menuRows['registry.customer-lifetime-value.label'], componentName: 'CustomerLifetimeValueReportView', icon: Users },
  { id: 'subscription-plans', label: menuRows['registry.subscription-plans.label'], componentName: 'SubscriptionPlansReportView', icon: RefreshCw },
  { id: 'compare', label: menuRows['registry.compare.label'], componentName: 'CompareReportView', icon: LayoutGrid },
  { id: 'gross-profit-by-customer', label: menuRows['registry.gross-profit-by-customer.label'], componentName: 'CustomerGrossProfitView', icon: TrendingUp },
  { id: 'inactive-items', label: menuRows['registry.inactive-items.label'], componentName: 'InactiveItemsReportView', icon: Package },
  { id: 'account-balances-as-of', label: menuRows['registry.account-balances-as-of.label'], componentName: 'AccountBalancesAsOfView', icon: BookOpen },
  { id: 'payment-period-by-invoice-date', label: menuRows['registry.payment-period-by-invoice-date.label'], componentName: 'PaymentPeriodByInvoiceDateView', icon: Calendar },
  { id: 'customer-period-summary', label: menuRows['registry.customer-period-summary.label'], componentName: 'CustomerPeriodSummaryView', icon: Users },
  { id: 'supplier-period-summary', label: menuRows['registry.supplier-period-summary.label'], componentName: 'SupplierPeriodSummaryView', icon: Building },
  { id: 'customer-balance-summary', label: menuRows['registry.customer-balance-summary.label'], componentName: 'CustomerBalanceSummaryView', icon: Users },
  { id: 'vendor-balance-summary', label: menuRows['registry.vendor-balance-summary.label'], componentName: 'VendorBalanceSummaryView', icon: Building },
  { id: 'contact-balance-summary', label: menuRows['registry.contact-balance-summary.label'], componentName: 'ContactBalanceSummaryView', icon: Users },
  { id: 'transactions-by-customer', label: menuRows['registry.transactions-by-customer.label'], componentName: 'TransactionsByCustomerView', icon: FileText },
  { id: 'transactions-by-vendor', label: menuRows['registry.transactions-by-vendor.label'], componentName: 'TransactionsByVendorView', icon: FileSpreadsheet },
  { id: 'transactions-by-reference', label: menuRows['registry.transactions-by-reference.label'], componentName: 'TransactionsByReferenceView', icon: FileText },
  { id: 'sales-by-item', label: menuRows['registry.sales-by-item.label'], componentName: 'SalesByItemReportView', icon: Package },
  { id: 'inventory-valuation', label: menuRows['registry.inventory-valuation.label'], componentName: 'InventoryValuationReportView', icon: Package },
  { id: 'goods-not-billed', label: menuRows['registry.goods-not-billed.label'], componentName: 'GoodsNotBilledReportView', icon: Package },
  { id: 'bank-clearance', label: menuRows['registry.bank-clearance.label'], componentName: 'BankClearanceReportView', icon: BookOpen },
  { id: 'depreciation-ledger', label: menuRows['registry.depreciation-ledger.label'], componentName: 'DepreciationLedgerReportView', icon: Layers },
  { id: 'item-register', label: menuRows['registry.item-register.label'], componentName: 'ItemRegisterReportView', icon: Package },
  { id: 'stock-aging', label: menuRows['registry.stock-aging.label'], componentName: 'StockAgingReportView', icon: Package },
  { id: 'slow-moving-stock', label: menuRows['registry.slow-moving-stock.label'], componentName: 'SlowMovingStockView', icon: Package },
  { id: 'profitability-by', label: menuRows['registry.profitability-by.label'], componentName: 'ProfitabilityByView', icon: BarChart3 },
  { id: 'work-in-progress', label: menuRows['registry.work-in-progress.label'], componentName: 'WorkInProgressView', icon: Briefcase },
  { id: 'held-back', label: menuRows['registry.held-back.label'], componentName: 'HeldBackView', icon: Hourglass },
  { id: 'commissions', label: menuRows['registry.commissions.label'], componentName: 'CommissionReportView', icon: UserCheck },
  { id: 'backorders', label: menuRows['registry.backorders.label'], componentName: 'BackordersReportView', icon: Package },
  { id: 'form-856', label: menuRows['registry.form-856.label'], componentName: 'Form856ReportView', icon: Receipt },
  { id: 'uniform-structure', label: menuRows['registry.uniform-structure.label'], componentName: 'UniformStructureReportView', icon: FileText },
  { id: 'inventory-details', label: menuRows['registry.inventory-details.label'], componentName: 'InventoryDetailsReportView', icon: Package },
  { id: 'stock-sources-uses', label: menuRows['registry.stock-sources-uses.label'], componentName: 'StockSourcesUsesReportView', icon: Package },
  { id: 'expiring-lots', label: menuRows['registry.expiring-lots.label'], componentName: 'ExpiringLotsReportView', icon: Package },
  { id: 'stock-transfers', label: menuRows['registry.stock-transfers.label'], componentName: 'StockTransfersReportView', icon: ArrowLeftRight },
  { id: 'kit-assembly', label: menuRows['registry.kit-assembly.label'], componentName: 'KitAssemblyReportView', icon: Package },
  { id: 'standard-cost-variance', label: menuRows['registry.standard-cost-variance.label'], componentName: 'StandardCostReportView', icon: TrendingUp },
  { id: 'stock-value-by-location-lot', label: menuRows['registry.stock-value-by-location-lot.label'], componentName: 'StockValueByLocationLotReportView', icon: Package },
  { id: 'journal-sheet', label: menuRows['registry.journal-sheet.label'], componentName: 'JournalSheetReportView', icon: BookOpen },
  { id: 'expense-by-category', label: menuRows['registry.expense-by-category.label'], componentName: 'ExpenseByCategoryReportView', icon: PieChart },
  { id: 'income-by-source', label: menuRows['registry.income-by-source.label'], componentName: 'IncomeBySourceReportView', icon: TrendingUp },
  { id: 'top-expenses-income', label: menuRows['registry.top-expenses-income.label'], componentName: 'TopExpensesIncomeReportView', icon: BarChart3 },
  { id: 'monthly-averages', label: menuRows['registry.monthly-averages.label'], componentName: 'AverageMonthlyReportView', icon: Calendar },
  { id: 'by-label', label: menuRows['registry.by-label.label'], componentName: 'LabelProfitReportView', icon: Tag },
  { id: 'my-pages', label: menuRows['registry.my-pages.label'], componentName: 'OwnPagesView', icon: LayoutGrid },
  { id: 'label-value', label: menuRows['registry.label-value.label'], componentName: 'LabelValuePageView', icon: Tag },
  { id: 'balance-sheet-by-label', label: menuRows['registry.balance-sheet-by-label.label'], componentName: 'LabelBalanceSheetReportView', icon: Tag },
  { id: 'tag-breakdown', label: menuRows['registry.tag-breakdown.label'], componentName: 'TagBreakdownReportView', icon: Tag },
  { id: 'ar-aging', label: menuRows['registry.ar-aging.label'], componentName: 'ARAgingReportView', icon: Users },
  { id: 'ap-aging', label: menuRows['registry.ap-aging.label'], componentName: 'APAgingReportView', icon: Building },
  { id: 'general-ledger', label: menuRows['registry.general-ledger.label'], componentName: 'GeneralLedgerView', icon: BookOpen },
  { id: 'statement', label: menuRows['registry.statement.label'], componentName: 'StatementView', icon: FileText },
  { id: 'tax-liability', label: menuRows['registry.tax-liability.label'], componentName: 'TaxLiabilityView', icon: Receipt },
  { id: 'accountant-export-pack', label: menuRows['registry.accountant-export-pack.label'], componentName: 'AccountantExportPackView', icon: FileArchive },
  { id: 'year-end-pack', label: menuRows['registry.year-end-pack.label'], componentName: 'YearEndPackView', icon: FileArchive },
  { id: 'rule-pack-coverage', label: menuRows['registry.rule-pack-coverage.label'], componentName: 'RulePackCoverageReportView', icon: ShieldCheck },
  { id: 'customer-credit-limits', label: menuRows['registry.customer-credit-limits.label'], componentName: 'CustomerCreditLimitReportView', icon: Wallet },
  { id: 'aged-receivables-by-rep', label: menuRows['registry.aged-receivables-by-rep.label'], componentName: 'AgedReceivablesByRepReportView', icon: UserCheck },
  { id: 'gross-margin-by-item-group', label: menuRows['registry.gross-margin-by-item-group.label'], componentName: 'GrossMarginByItemGroupReportView', icon: PieChart },
  { id: 'top-customers-vendors', label: menuRows['registry.top-customers-vendors.label'], componentName: 'TopPartiesReportView', icon: TrendingUp },
  { id: 'inventory-turnover', label: menuRows['registry.inventory-turnover.label'], componentName: 'InventoryTurnoverReportView', icon: RefreshCw },
  { id: 'expense-by-employee', label: menuRows['registry.expense-by-employee.label'], componentName: 'ExpenseByEmployeeReportView', icon: Receipt },
  { id: 'time-by-project', label: menuRows['registry.time-by-project.label'], componentName: 'TimeByProjectReportView', icon: Clock },
  { id: 'bank-holidays', label: menuRows['registry.bank-holidays.label'], componentName: 'BankHolidaysReportView', icon: CalendarDays },
  { id: 'israeli-bank-codes', label: menuRows['registry.israeli-bank-codes.label'], componentName: 'IsraeliBankCodesReportView', icon: Wallet },
  { id: 'gsa-per-diem', label: menuRows['registry.gsa-per-diem.label'], componentName: 'GsaPerDiemReportView', icon: MapPin },
  { id: 'milestone-billing', label: menuRows['registry.milestone-billing.label'], componentName: 'MilestoneBillingReportView', icon: CalendarDays },
  { id: 'reorder-suggestions', label: menuRows['registry.reorder-suggestions.label'], componentName: 'ReorderSuggestionsReportView', icon: PackageCheck },
  { id: 'dunning-letters', label: menuRows['registry.dunning-letters.label'], componentName: 'DunningLettersReportView', icon: MailWarning },
  { id: 'expense-receipt-checklist', label: menuRows['registry.expense-receipt-checklist.label'], componentName: 'ExpenseReceiptChecklistReportView', icon: Receipt },
  { id: 'duplicate-contact-review', label: menuRows['registry.duplicate-contact-review.label'], componentName: 'DuplicateContactReviewReportView', icon: GitMerge },
  { id: 'purchase-price-variance', label: menuRows['registry.purchase-price-variance.label'], componentName: 'PurchasePriceVarianceReportView', icon: TrendingUp },
  { id: 'sales-by-territory', label: menuRows['registry.sales-by-territory.label'], componentName: 'SalesByTerritoryReportView', icon: Globe },
  { id: 'record-retention-review', label: menuRows['registry.record-retention-review.label'], componentName: 'RetentionReviewReportView', icon: Scale },
  { id: 'duplicate-bill-review', label: menuRows['registry.duplicate-bill-review.label'], componentName: 'DuplicateBillsReviewView', icon: GitMerge },
  { id: 'document-number-gaps', label: menuRows['registry.document-number-gaps.label'], componentName: 'DocumentNumberGapsReportView', icon: Hash },
  { id: 'cash-forecast-13-week', label: menuRows['registry.cash-forecast-13-week.label'], componentName: 'CashForecast13WeekView', icon: CalendarClock },
  { id: 'vendor-1099-readiness', label: menuRows['registry.vendor-1099-readiness.label'], componentName: 'Vendor1099ReadinessReportView', icon: UserCheck },
  { id: 'golden-tax-fixtures', label: menuRows['registry.golden-tax-fixtures.label'], componentName: 'GoldenTaxFixturesReportView', icon: ShieldCheck },
  { id: 'us-quarter-journey', label: menuRows['registry.us-quarter-journey.label'], componentName: 'UsQuarterJourneyReportView', icon: ListChecks },
  { id: 'il-month-journey', label: menuRows['registry.il-month-journey.label'], componentName: 'IsraelMonthJourneyReportView', icon: ClipboardCheck },
  { id: 'record-notes', label: menuRows['registry.record-notes.label'], componentName: 'RecordNotesReportView', icon: FileText },
  { id: 'serial-lot-lookup', label: menuRows['registry.serial-lot-lookup.label'], componentName: 'SerialLotLookupReportView', icon: Barcode },
  { id: 'landed-cost-preview', label: menuRows['registry.landed-cost-preview.label'], componentName: 'LandedCostPreviewReportView', icon: Package },
  { id: 'delivery-notes', label: menuRows['registry.delivery-notes.label'], componentName: 'DeliveryNotesReportView', icon: FileText },
  { id: 'customer-quotes', label: menuRows['registry.customer-quotes.label'], componentName: 'CustomerQuotesReportView', icon: FileText },
  { id: 'sales-tax-holidays', label: menuRows['registry.sales-tax-holidays.label'], componentName: 'SalesTaxHolidaysReportView', icon: CalendarDays },
  { id: 'quote-versions', label: menuRows['registry.quote-versions.label'], componentName: 'QuoteVersionsReportView', icon: FileSignature },
  { id: 'blanket-orders', label: menuRows['registry.blanket-orders.label'], componentName: 'BlanketOrdersReportView', icon: Handshake },
  { id: 'mileage-rates', label: menuRows['registry.mileage-rates.label'], componentName: 'MileageRatesReportView', icon: Truck },
  { id: 'israel-self-employment-ni', label: menuRows['registry.israel-self-employment-ni.label'], componentName: 'IlSelfEmploymentNiReportView', icon: Receipt },
  { id: 'israel-advance-tax', label: menuRows['registry.israel-advance-tax.label'], componentName: 'IsraelAdvanceTaxReportView', icon: Calendar },
  { id: 'israel-vat-report', label: menuRows['registry.israel-vat-report.label'], componentName: 'IsraelVatReportView', icon: Receipt },
  { id: 'banking-validation', label: menuRows['registry.banking-validation.label'], componentName: 'BankingValidationReportView', icon: ShieldCheck },
  { id: 'us-nexus-watch', label: menuRows['registry.us-nexus-watch.label'], componentName: 'UsNexusWatchReportView', icon: MapPin },
  { id: 'tax-code-suggestions', label: menuRows['registry.tax-code-suggestions.label'], componentName: 'TaxCodeSuggestionsReportView', icon: Tag },
  { id: 'entity-filings', label: menuRows['registry.entity-filings.label'], componentName: 'EntityFilingsCalendarView', icon: CalendarDays },
  { id: 'israeli-document-types', label: menuRows['registry.israeli-document-types.label'], componentName: 'IsraeliDocumentTypesView', icon: Receipt },
  { id: 'us-1099-preview', label: menuRows['registry.us-1099-preview.label'], componentName: 'Us1099PreviewReportView', icon: Users },
  { id: 'us-filing-calendar', label: menuRows['registry.us-filing-calendar.label'], componentName: 'UsFilingCalendarReportView', icon: Calendar },
  { id: 'data-quality-checks', label: menuRows['registry.data-quality-checks.label'], componentName: 'DataQualityReportView', icon: ShieldCheck },
  { id: 'sample-year-benchmark', label: menuRows['registry.sample-year-benchmark.label'], componentName: 'SampleYearBenchmarkReportView', icon: Activity },
  { id: 'vendor-quotes-compare', label: menuRows['registry.vendor-quotes-compare.label'], componentName: 'VendorQuotesCompareView', icon: Scale },
  { id: 'customer-item-codes', label: menuRows['registry.customer-item-codes.label'], componentName: 'CustomerItemCodesView', icon: Barcode },
  { id: 'shipping-methods', label: menuRows['registry.shipping-methods.label'], componentName: 'ShippingMethodsView', icon: Truck },
  { id: 'bill-retention', label: menuRows['registry.bill-retention.label'], componentName: 'BillRetentionReportView', icon: Scale },
  { id: 'aged-inventory-by-lot', label: menuRows['registry.aged-inventory-by-lot.label'], componentName: 'AgedInventoryByLotReportView', icon: Clock },
  { id: 'work-orders', label: menuRows['registry.work-orders.label'], componentName: 'WorkOrdersView', icon: Layers },
  { id: 'il-annual-party-summary', label: menuRows['registry.il-annual-party-summary.label'], componentName: 'IsraeliAnnualPartySummaryView', icon: FileSpreadsheet },
  { id: 'accountant-queue', label: menuRows['registry.accountant-queue.label'], componentName: 'AccountantQueueView', icon: ClipboardCheck },
  { id: 'tax-returns-by-registration', label: menuRows['registry.tax-returns-by-registration.label'], componentName: 'TaxReturnsByRegistrationView', icon: Receipt },
  { id: 'sales-tax-by-place', label: menuRows['registry.sales-tax-by-place.label'], componentName: 'SalesTaxByPlaceReportView', icon: MapPin },
  { id: 'rule-outcomes', label: menuRows['registry.rule-outcomes.label'], componentName: 'RuleOutcomeViewerReportView', icon: Scale },
  { id: 'il-allocation-numbers', label: menuRows['registry.il-allocation-numbers.label'], componentName: 'IlAllocationNumbersReportView', icon: FileSpreadsheet },
], 'reports');

export const SETTINGS_TABS_REGISTRY = withScreenHelp([
  { id: 'rules', label: menuRows['registry.rules.label'], componentName: 'RulesSettingsView', icon: SlidersHorizontal },
  { id: 'dimensions', label: menuRows['registry.dimensions.label'], componentName: 'DimensionsView', icon: Tag },
  { id: 'tax-profiles', label: menuRows['registry.tax-profiles.label'], componentName: 'TaxProfilesSettingsView', icon: Receipt },
  // C-56: the facts of the books and of label values, declared or verified with evidence (PLAN §10)
  { id: 'facts', label: menuRows['registry.facts.label'], componentName: 'FactsSettingsView', icon: ClipboardCheck },
  // C-99: an entity's profile — legal name, tax ids, registered address, logo — per entity (PLAN §10)
  { id: 'entity-profiles', label: menuRows['registry.entity-profiles.label'], componentName: 'EntityProfileSettingsView', icon: BookOpen },
  { id: 'appearance', label: menuRows['registry.appearance.label'], componentName: 'AppearanceSettingsView', icon: Sliders },
  { id: 'team', label: menuRows['registry.team.label'], componentName: 'TeamView', icon: Users },
  { id: 'billing', label: menuRows['registry.billing.label'], componentName: 'BillingView', icon: CreditCard },
  { id: 'templates', label: menuRows['registry.templates.label'], componentName: 'TemplatesView', icon: FileText },
  { id: 'security', label: menuRows['registry.security.label'], componentName: 'SecurityView', icon: ShieldCheck },
  { id: 'connect-ai', label: menuRows['registry.connect-ai.label'], componentName: 'ConnectAiSettingsView', icon: Sparkles },
  { id: 'rule', label: menuRows['registry.rule.label'], componentName: 'AISettingsView', icon: CpuIcon },
  { id: 'developer', label: menuRows['registry.developer.label'], componentName: 'DeveloperView', icon: TerminalIcon },
  { id: 'import', label: menuRows['registry.import.label'], componentName: 'ImportDataView', icon: Upload },
  { id: 'emails', label: menuRows['registry.emails.label'], componentName: 'EmailSettingsView', icon: Mail },
  { id: 'branding', label: menuRows['registry.branding.label'], componentName: 'BrandingSettingsView', icon: Palette },
  { id: 'branding-profiles', label: menuRows['registry.branding-profiles.label'], componentName: 'BrandingProfilesSettingsView', icon: Palette },
  { id: 'numbering', label: menuRows['registry.numbering.label'], componentName: 'NumberingSettingsView', icon: Hash },
  { id: 'defaults', label: menuRows['registry.defaults.label'], componentName: 'DefaultsSettingsView', icon: Scale },
  { id: 'schedule', label: menuRows['registry.schedule.label'], componentName: 'ScheduleSettingsView', icon: CalendarClock },
  { id: 'incoming-events', label: menuRows['registry.incoming-events.label'], componentName: 'IncomingEventsSettingsView', icon: CalendarClock },
  { id: 'tags', label: menuRows['registry.tags.label'], componentName: 'TagsSettingsView', icon: Tag },
  { id: 'scheduled-reports', label: menuRows['registry.scheduled-reports.label'], componentName: 'ScheduledReportsSettingsView', icon: CalendarClock },
  { id: 'alerts', label: menuRows['registry.alerts.label'], componentName: 'AlertsSettingsView', icon: BellRing },
  { id: 'modules', label: menuRows['registry.modules.label'], componentName: 'ModulesSettingsView', icon: Blocks },
  { id: 'groups', label: menuRows['registry.groups.label'], componentName: 'GroupsSettingsView', icon: FolderTree },
  { id: 'split-rules', label: menuRows['registry.split-rules.label'], componentName: 'AllocationRulesSettingsView', icon: Split },
  { id: 'price-lists', label: menuRows['registry.price-lists.label'], componentName: 'PriceListsSettingsView', icon: BadgePercent },
  { id: 'price-list-import', label: menuRows['registry.price-list-import.label'], componentName: 'PriceListImportView', icon: Upload },
  { id: 'custom-fields', label: menuRows['registry.custom-fields.label'], componentName: 'CustomFieldsSettingsView', icon: ListChecks },
  { id: 'sales-reps', label: menuRows['registry.sales-reps.label'], componentName: 'SalesRepsSettingsView', icon: UserCheck },
  { id: 'stages', label: menuRows['registry.stages.label'], componentName: 'StagesSettingsView', icon: ListChecks },
  { id: 'currencies', label: menuRows['registry.currencies.label'], componentName: 'CurrenciesSettingsView', icon: Coins },
  { id: 'online-payments', label: { en: 'Get paid online', he: heOnlinePayments.title }, componentName: 'OnlinePaymentsSettingsView', icon: CreditCard },
  { id: 'export', label: menuRows['registry.export.label'], componentName: 'ExportView', icon: Database },
  { id: 'shortcuts', label: menuRows['registry.shortcuts.label'], componentName: 'ShortcutsView', icon: Zap }
], 'settings');

export const SETTINGS_COMPONENTS: Record<string, ElementType> = {
  'RulesSettingsView': lazy(() => import('../components/platform/settings/RulesSettings')),
  'DimensionsView': lazy(() => import('../components/platform/settings/DimensionsSettings')),
  'AppearanceSettingsView': lazy(() => import('../components/platform/settings/AppearanceSettings')),
  'TeamView': lazy(() => import('../components/platform/settings/TeamSettings')),
  'BillingView': lazy(() => import('../components/platform/settings/BillingSettings')),
  'TemplatesView': lazy(() => import('../components/platform/settings/BlueprintSettings')),
  'TaxProfilesSettingsView': lazy(() => import('../components/platform/settings/TaxProfilesSettings')),
  'FactsSettingsView': lazy(() => import('../components/platform/settings/FactsSettings')),
  'EntityProfileSettingsView': lazy(() => import('../components/platform/settings/EntityProfileSettings')),
  'SecurityView': lazy(() => import('../components/platform/settings/SecuritySettings')),
  'ConnectAiSettingsView': lazy(() => import('../areas/connect-ai/ui/ConnectAiSettings')),
  'AISettingsView': lazy(() => import('../components/platform/settings/AISettings')),
  'DeveloperView': lazy(() => import('../components/platform/settings/DeveloperSettings')),
  'ImportDataView': lazy(() => import('../components/platform/settings/ImportSettings')),
  'EmailSettingsView': lazy(() => import('../components/platform/settings/EmailSettings')),
  'BrandingSettingsView': lazy(() => import('../components/platform/settings/BrandingSettings')),
  'BrandingProfilesSettingsView': lazy(() => import('../components/platform/settings/BrandingProfilesSettings')),
  'NumberingSettingsView': lazy(() => import('../components/platform/settings/NumberingSettings')),
  'DefaultsSettingsView': lazy(() => import('../components/platform/settings/DefaultsSettings')),
  'ExportView': lazy(() => import('../components/platform/settings/BackupExportSettings')),
  'ScheduleSettingsView': lazy(() => import('../components/platform/settings/ScheduleSettings')),
  'IncomingEventsSettingsView': lazy(() => import('../components/platform/settings/IncomingEventsSettings')),
  'TagsSettingsView': lazy(() => import('../components/platform/settings/TagsSettings')),
  'ScheduledReportsSettingsView': lazy(() => import('../components/platform/settings/ScheduledReportsSettings')),
  'AlertsSettingsView': lazy(() => import('../components/platform/settings/AlertsSettings')),
  'ModulesSettingsView': lazy(() => import('../components/platform/settings/ModulesSettings')),
  'GroupsSettingsView': lazy(() => import('../components/platform/settings/GroupsSettings')),
  'AllocationRulesSettingsView': lazy(() => import('../components/platform/settings/AllocationRulesSettings')),
  'OnlinePaymentsSettingsView': lazy(() => import('../components/platform/settings/OnlinePaymentsSettings')),
  'PriceListsSettingsView': lazy(() => import('../components/platform/settings/PriceListsSettings')),
  'SalesRepsSettingsView': lazy(() => import('../components/platform/settings/SalesRepsSettings')),
  'StagesSettingsView': lazy(() => import('../components/platform/settings/StagesSettings')),
  'CurrenciesSettingsView': lazy(() => import('../components/platform/settings/CurrenciesSettings')),
  'ShortcutsView': lazy(() => import('../components/platform/settings/ShortcutSettings')),
  // both registered in REPORT_COMPONENTS too; Settings resolves through this map
  'PriceListImportView': lazy(() => import('../components/platform/settings/PriceListImportView')),
  'CustomFieldsSettingsView': lazy(() => import('../components/platform/settings/CustomFieldsSettings'))
};

/** A direct report link names the report in the URL: start that component's import with the registry, not after Reports mounts. */
if (typeof window !== 'undefined') {
  const requestedReport = new URLSearchParams(window.location.search).get('report');
  const requestedTab = requestedReport ? REPORT_TABS_REGISTRY.find(tab => tab.id === requestedReport) : undefined;
  const requestedComponent = requestedTab ? REPORT_COMPONENTS[requestedTab.componentName] as { preload?: () => Promise<unknown> } : undefined;
  void requestedComponent?.preload?.().catch(() => {});
}

export const INTELLIGENCE_TABS_REGISTRY = withScreenHelp([
  { id: 'intelligence', label: menuRows['registry.intelligence.label'], componentName: 'UnifiedIntelligenceCore' }
], 'intelligence');

/** All route screens, including routes outside the sidebar. */
export const SCREEN_TABS_REGISTRY = [
  ...APP_TABS,
  ...withScreenHelp([
    { id: 'architecture', label: menuRows['registry.architecture.label'] },
    { id: 'audit', label: menuRows['registry.audit.label'] },
    { id: 'time-machine', label: menuRows['registry.time-machine.label'] },
    { id: 'ask', label: menuRows['registry.ask.label'] },
    { id: 'sandbox-review', label: menuRows['registry.sandbox-review.label'] },
    { id: 'magic', label: menuRows['registry.magic.label'] },
    { id: 'taxes', label: menuRows['registry.taxes.label'] },
    { id: 'consolidation', label: menuRows['registry.consolidation.label'] },
    { id: 'accept-invite', label: menuRows['registry.accept-invite.label'] },
  ], 'extra'),
  ...REPORT_TABS_REGISTRY.filter(entry => VIEW_COMPONENTS[entry.id] && !APP_TABS.some(tab => tab.id === entry.id)),
  ...dynamicTabs
];
