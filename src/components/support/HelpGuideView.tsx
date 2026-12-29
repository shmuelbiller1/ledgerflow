import type { LucideIcon } from 'lucide-react';
import { startTour } from "../../lib/productTour";
import React, { useEffect, useState } from "react";
import type { UiLanguage } from "../../lib/i18n/uiLanguage";
import { directionOf } from "../../lib/i18n/uiLanguage";
import { localized } from "../../locales/config";
import { 
  BookOpen, 
  Search, 
  Layers, 
  RotateCcw, 
  DollarSign, 
  Building, 
  ShieldCheck, 
  TrendingUp, 
  Command, 
  ArrowRight,
  Sparkles,
  ChevronRight,
  LayoutGrid
} from "lucide-react";
import { motion } from "motion/react";
import { useUIStore } from "../../stores/useUIStore";
import HelpLanguagePicker from "./HelpLanguagePicker";
import ReleaseNotes from "./ReleaseNotes";
import AllScreensHelp from "./AllScreensHelp";
import MainPathGuide from "./MainPathGuide";
import GuestCountrySamplePicker from "./GuestCountrySamplePicker";
import FirstMonthOnboardingHub from "./FirstMonthOnboardingHub";
import FirstHourGuide from "../onboarding/FirstHourGuide";
import AccessibilityAndLanguagePanel from "./AccessibilityAndLanguagePanel";
import { HOW_TO_ARTICLES, SCREEN_HELP_DOCS, findScreenHelpDoc, howToCategoryLabel, searchHowToArticles } from "../../lib/helpCenterArticles";

import { BRAND_NAME } from '../../config/brand';
import { useScreenText } from '../../lib/i18n/screenText';
import { HELP_VIEW_TEXT } from '../../lib/i18n/screens/helpViewText';
import { supportWords } from '../../locales/areas/support';
interface SectionDoc {
  id: string;
  title: string;
  icon: LucideIcon;
  category: string;
  summary: string;
  steps: readonly string[];
  tips?: string[];
}

/** The sections are grouped and filtered by these words; the row is the name on the screen. */
const CATEGORY_ROWS = {
  All: 'helpGuideView.category.All', 'Core Concepts': 'helpGuideView.category.CoreConcepts',
  'Money In': 'helpGuideView.category.MoneyIn', 'Money Out': 'helpGuideView.category.MoneyOut',
  'Money In / Out': 'helpGuideView.category.MoneyInOut', Reconcile: 'helpGuideView.category.Reconcile',
  'Integrity & Security': 'helpGuideView.category.Integrity', Reports: 'helpGuideView.category.Reports',
  Productivity: 'helpGuideView.category.Productivity', Reference: 'helpGuideView.category.Reference',
} as const;
const categoryLabel = (category: string) => supportWords.t(CATEGORY_ROWS[category as keyof typeof CATEGORY_ROWS]);

const GUIDE_SECTIONS: SectionDoc[] = [
  {
    id: "getting-started",
    get title() { return supportWords.t('helpGuideView.gettingStartedSystemOverview'); },
    icon: Sparkles,
    category: "Core Concepts",
    get summary() { return supportWords.t('helpGuideView.doubleEntryBookkeepingYourBusiness', { product: BRAND_NAME }); },
    get steps() { return [
      supportWords.t('helpGuideView.navigateModulesUsingSidebarPress'),
      supportWords.t('helpGuideView.configureChartAccountsAccountRegister'),
      supportWords.t('helpGuideView.connectLiveBankAccountsVia')
    ]; },
    get tips() { return [
      supportWords.t('helpGuideView.allTransactionsStrictlyEnforceDouble'),
      supportWords.t('helpGuideView.amountsAlwaysAbsoluteDirectionDetermined')
    ]; }
  },
  {
    id: "sales-invoicing",
    get title() { return supportWords.t('helpGuideView.salesCustomerInvoices'); },
    icon: DollarSign,
    category: "Money In",
    get summary() { return supportWords.t('helpGuideView.createSendTrackReconcileSales'); },
    get steps() { return [
      supportWords.t('helpGuideView.goSalesChooseAddInvoice'),
      supportWords.t('helpGuideView.selectTypeCustomerNameSet'),
      supportWords.t('helpGuideView.addLineItemsDescriptionsQuantities'),
      supportWords.t('helpGuideView.toggleTaxInclusiveIfPrices'),
      supportWords.t('helpGuideView.clickPreviewPdfGenerateDownload')
    ]; },
    get tips() { return [
      supportWords.t('helpGuideView.draftInvoicesDoNotAffect'),
      supportWords.t('helpGuideView.overdueInvoicesCanBeWritten')
    ]; }
  },
  {
    id: "purchases-bills",
    get title() { return supportWords.t('helpGuideView.purchasesVendorBills'); },
    icon: Building,
    category: "Money Out",
    get summary() { return supportWords.t('helpGuideView.recordVendorBillsAllocateExpenses'); },
    get steps() { return [
      supportWords.t('helpGuideView.goPurchasesChooseRecordBill'),
      supportWords.t('helpGuideView.selectVendorAutoFillDefault'),
      supportWords.t('helpGuideView.addSplitLineItemsMulti'),
      supportWords.t('helpGuideView.attachReceiptsDragDropDocument'),
      supportWords.t('helpGuideView.submitBillUpdateAccountsPayable')
    ]; }
  },
  {
    id: "payments-allocation",
    get title() { return supportWords.t('helpGuideView.paymentReceiptsBillSettlements'); },
    icon: RotateCcw,
    category: "Money In / Out",
    get summary() { return supportWords.t('helpGuideView.processSingleMultiInvoiceSettlement'); },
    get steps() { return [
      supportWords.t('helpGuideView.fromSalesPurchasesClickReceive'),
      supportWords.t('helpGuideView.selectCustomerVendorAutomaticallyPopulate'),
      supportWords.t('helpGuideView.enterTotalSettlementAmount'),
      supportWords.t('helpGuideView.useApplyOldestFirstType'),
      supportWords.t('helpGuideView.confirmDepositPaymentCashAccount')
    ]; }
  },
  {
    id: "banking-reconciliation",
    get title() { return supportWords.t('helpGuideView.matchBankStatementLines'); },
    icon: Layers,
    category: "Reconcile",
    summary: findScreenHelpDoc('reconciliation').summaryEn,
    steps: findScreenHelpDoc('reconciliation').keyTasksEn,
  },
  {
    id: "period-close-reversals",
    get title() { return supportWords.t('helpGuideView.monthEndCloseReverseCorrect'); },
    icon: ShieldCheck,
    category: "Integrity & Security",
    get summary() { return supportWords.t('helpGuideView.lockFiscalPeriodsPreventRetroactive'); },
    get steps() { return [
      supportWords.t('helpGuideView.openMonthEndCloseComplete'),
      supportWords.t('helpGuideView.setLockDatePreventDirect'),
      supportWords.t('helpGuideView.ifLockedEntryRequiresAdjustment'),
      supportWords.t('helpGuideView.specifyOpenPeriodReversalDate'),
      supportWords.t('helpGuideView.submitBalancedReversalReplacementEntry')
    ]; }
  },
  {
    id: "reports-lenses",
    get title() { return supportWords.t('helpGuideView.financialStatementsIntelligenceLenses'); },
    icon: TrendingUp,
    category: "Reports",
    get summary() { return supportWords.t('helpGuideView.generateDeterministicBalanceSheetP'); },
    get steps() { return [
      supportWords.t('helpGuideView.navigateReportsViewRealTime'),
      supportWords.t('helpGuideView.filterPeriodDimensionProjectCash'),
      supportWords.t('helpGuideView.inspectRPAgingReports')
    ]; }
  },
  {
    id: "keyboard-shortcuts",
    get title() { return supportWords.t('helpGuideView.keyboardShortcutsPowerNavigation'); },
    icon: Command,
    category: "Productivity",
    get summary() { return supportWords.t('helpGuideView.speedUpYourDailyAccounting'); },
    get steps() { return [
      supportWords.t('helpGuideView.kCtrlKOpenCoordinate'),
      supportWords.t('helpGuideView.showEveryKeyboardShortcutAlso'),
      supportWords.t('helpGuideView.escCloseActiveModalDrilldown'),
      supportWords.t('helpGuideView.enterCtrlEnterSubmitSave')
    ]; }
  },
  {
    id: "views-directory",
    get title() { return supportWords.t('helpGuideView.allViewsModulesDirectory'); },
    icon: LayoutGrid,
    category: "Reference",
    get summary() { return supportWords.t('helpGuideView.completeReferenceIndexAll37'); },
    get steps() { return [
      supportWords.t('helpGuideView.creditNotesCreditNotesIssue'),
      supportWords.t('helpGuideView.estimatesQuotesEstimatesDraftQuotes'),
      supportWords.t('helpGuideView.statementViewStatementGenerateFormal'),
      supportWords.t('helpGuideView.generalLedgerGeneralLedgerDeep'),
      supportWords.t('helpGuideView.taxLiabilityTaxLiabilityReal'),
      supportWords.t('helpGuideView.projectsProjectsAssignRevenueCosts'),
      supportWords.t('helpGuideView.budgetsBudgetsEstablishDepartmentAccount'),
      supportWords.t('helpGuideView.consolidationConsolidationViewAcrossEntities'),
      supportWords.t('helpGuideView.timeMachineTimeMachineInspect'),
      supportWords.t('helpGuideView.vaultVaultOnePlaceInvoices'),
      supportWords.t('helpGuideView.forecasterForecasterMonteCarloCash'),
      supportWords.t('helpGuideView.askYourBooksCopilotNatural'),
      supportWords.t('helpGuideView.accountRegisterRegisterSingleAccount'),
      supportWords.t('helpGuideView.whoDidWhatAuditTrail'),
      supportWords.t('helpGuideView.technicalRecordButtonThatPage'),
      supportWords.t('helpGuideView.apiPlatformApiHubManage')
    ]; },
    get tips() { return [
      supportWords.t('helpGuideView.pressKCtrlKAnytime')
    ]; }
  }
];

export default function HelpGuideView() {
  const [mode, setMode] = useState<"workflows" | "screens" | "main-path" | "how-to" | "first-month" | "accessibility">("workflows");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [selectedSection, setSelectedSection] = useState(GUIDE_SECTIONS[0]);
  // Q-1: the library opens in the app language; the picker still switches it for this visit
  const [howToLang, setHowToLang] = useState<UiLanguage>(() => useUIStore.getState().language);
  const helpFocus = useUIStore(state => state.helpFocus);
  const clearHelpFocus = useUIStore(state => state.clearHelpFocus);
  // A help search result opens the help page on its own article, not at the top of the guide.
  useEffect(() => {
    if (!helpFocus) return;
    const focus = helpFocus;
    const timer = setTimeout(() => {
      setMode('how-to');
      setSearchQuery(focus.query);
      setHowToLang((useUIStore.getState().language === 'he' ? 'he' : useUIStore.getState().language === 'es' ? 'es' : 'en') as UiLanguage);
      const id = focus.articleId ? `help-article-${focus.articleId}` : '';
      if (id) document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
      clearHelpFocus();
    }, 0);
    return () => clearTimeout(timer);
  }, [helpFocus, clearHelpFocus]);
  const setActiveTab = useUIStore(state => state.setActiveTab);
  const helpText = useScreenText(HELP_VIEW_TEXT);
  const goToPage = useUIStore(state => state.goToPage);
  const matchingHowTo = searchHowToArticles(searchQuery);

  const categories = ["All", ...Array.from(new Set(GUIDE_SECTIONS.map(s => s.category)))];

  const filteredSections = GUIDE_SECTIONS.filter(section => {
    const matchesCategory = activeCategory === "All" || section.category === activeCategory;
    const matchesQuery = searchQuery.trim() === "" || 
      section.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      section.summary.toLowerCase().includes(searchQuery.toLowerCase()) ||
      section.steps.some(st => st.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesCategory && matchesQuery;
  });

  return (
    <div className="flex-1 h-full flex flex-col bg-[var(--surface)] text-[var(--text)] overflow-hidden">
      <div className="p-6 md:p-8 border-b border-[var(--line)] bg-[var(--surface)] shrink-0">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)]">
                <BookOpen aria-hidden="true" size={20} />
              </div>
              <div>
                <h1 className="text-2xl font-black tracking-tight">{helpText('helpView.title', 'Help')}</h1>
                <p className="text-xs text-[var(--muted)] font-medium">{helpText('helpView.subtitle', 'Standard operating procedures, workflows, and core architectural concepts')}</p>
                <p className="text-xs text-[var(--muted)] font-medium">{helpText('helpView.notWorking', 'Something not working?')} <a href="/status" target="_blank" rel="noopener noreferrer" className="link-affordance">{helpText('helpView.status', 'System status')}</a></p>
              </div>
            </div>
          </div>

          <div className="relative w-full md:w-80">
            <Search aria-hidden="true" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" size={16} />
            <input aria-label={helpText('helpView.searchLabel', 'Search guide and workflows')}
              type="text"
              placeholder={helpText('helpView.searchPlaceholder', 'Search guide & workflows (EN / עברית)...')}
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="input-field w-full pl-10 pr-4 py-2.5 bg-[var(--panel)] border border-[var(--line)] rounded-xl text-sm font-medium outline-none focus:border-[var(--focus)] transition-colors placeholder:text-[var(--faint)]"
            />
          </div>
        </div>

        <ReleaseNotes />
        <button type="button" className="btn-tonal mt-4" onClick={() => window.dispatchEvent(new Event('ledgerflow:feedback'))}>{helpText('helpView.feedback', 'Send feedback')}</button>
        <div className="max-w-7xl mx-auto flex flex-wrap gap-2 mt-4">
          <button type="button" aria-pressed={mode === 'workflows'} className="option-state btn-tonal" onClick={() => setMode('workflows')}>{helpText('helpView.tab.workflows', 'Workflows')}</button>
          <button type="button" aria-pressed={mode === 'how-to'} className="option-state btn-tonal" onClick={() => setMode('how-to')}>{helpText('helpView.tab.howTo', 'How-to ({count} EN/HE)', { count: HOW_TO_ARTICLES.length })}</button>
          <button type="button" aria-pressed={mode === 'first-month'} className="option-state btn-tonal" onClick={() => setMode('first-month')}>{helpText('helpView.tab.firstMonth', 'First month & demo')}</button>
          <button type="button" aria-pressed={mode === 'screens'} className="option-state btn-tonal" onClick={() => setMode('screens')}>{helpText('helpView.tab.screens', 'All screens')}</button>
          <button type="button" aria-pressed={mode === 'main-path'} className="option-state btn-tonal" onClick={() => setMode('main-path')}>{helpText('helpView.tab.mainPath', 'Main path')}</button>
          <button type="button" aria-pressed={mode === 'accessibility'} className="option-state btn-tonal" onClick={() => setMode('accessibility')}>{helpText('helpView.tab.a11y', 'Accessibility & language')}</button>
          <button type="button" className="btn-tonal" onClick={startTour}>{helpText('helpView.tour', 'Take the tour')}</button>
        </div>

        {mode === 'workflows' && (
        <div className="max-w-7xl mx-auto flex items-center gap-2 mt-6 overflow-x-auto pb-1 custom-scrollbar">
          {categories.map(cat => (
            <button
              key={cat}
              type="button"
              aria-pressed={activeCategory === cat}
              onClick={() => setActiveCategory(cat)}
              className="option-state btn-tonal min-h-11 rounded-lg px-3.5 text-xs whitespace-nowrap"
            >
              {categoryLabel(cat)}
            </button>
          ))}
        </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto flex flex-col md:flex-row max-w-7xl mx-auto w-full">
        {mode === 'main-path' ? <MainPathGuide /> : mode === 'screens' ? <AllScreensHelp /> : mode === 'first-month' ? (
          <div className="w-full p-6 space-y-6">
            <GuestCountrySamplePicker />
            <FirstMonthOnboardingHub />
            <FirstHourGuide />
          </div>
        ) : mode === 'accessibility' ? (
          <div className="w-full p-6">
            <AccessibilityAndLanguagePanel onOpenSupport={() => setActiveTab("support")} />
          </div>
        ) : mode === 'how-to' ? (
          <section aria-labelledby="howto-library-heading" className="w-full p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="howto-library-heading" className="text-lg font-bold text-[var(--text)]">
                  {helpText('helpView.library.title', '{count} Step-by-Step How-To Articles (English & עברית)', { count: HOW_TO_ARTICLES.length }, howToLang)}
                </h2>
                <p className="text-xs text-[var(--muted)]">
                  {helpText('helpView.library.count', '{shown} of {total} articles · {screens} bilingual screen manuals', { shown: matchingHowTo.length, total: HOW_TO_ARTICLES.length, screens: SCREEN_HELP_DOCS.length }, howToLang)}
                </p>
              </div>
              <HelpLanguagePicker language={howToLang} onChange={setHowToLang} />
            </div>
            <div dir={directionOf(howToLang)} className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {matchingHowTo.map(article => (
                <article key={article.id} id={`help-article-${article.id}`} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                      <span className="font-semibold">{howToCategoryLabel(article.category, howToLang)}</span>
                      <span className="font-mono">{article.screenId}</span>
                    </div>
                    <h3 className="font-bold text-sm text-[var(--text)]">{localized({ en: article.titleEn, he: article.titleHe, ...(article.titleEs ? { es: article.titleEs } : {}) }, howToLang)}</h3>
                    <p className="text-xs text-[var(--muted)]">{localized({ en: article.summaryEn, he: article.summaryHe, ...(article.summaryEs ? { es: article.summaryEs } : {}) }, howToLang)}</p>
                    <ol className="list-decimal pl-5 space-y-1 text-xs text-[var(--text)]">
                      {localized({ en: article.stepsEn, he: article.stepsHe, ...(article.stepsEs ? { es: article.stepsEs } : {}) }, howToLang).map(st => <li key={st}>{st}</li>)}
                    </ol>
                  </div>
                  <button
                    type="button"
                    onClick={() => goToPage({ tab: article.target.tab, ...(article.target.sub ? { sub: article.target.sub } : {}) })}
                    className="btn-tonal min-h-11 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <span>{helpText('helpView.library.open', 'Open screen', undefined, howToLang)}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </article>
              ))}
            </div>
          </section>
        ) : <>
        <div className="w-full md:w-80 border-r border-[var(--line)] overflow-y-auto p-4 space-y-2 shrink-0 custom-scrollbar">
          {filteredSections.map(section => {
            const Icon = section.icon;
            const isSelected = selectedSection.id === section.id;
            return (
              <button
                key={section.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedSection(section)}
                className="option-state btn-quiet w-full items-start justify-start gap-3 whitespace-normal rounded-xl p-3.5 text-start"
              >
                <div className={"p-2 rounded-lg shrink-0 " + (isSelected ? "bg-[var(--brass)] text-[var(--ink)]" : "bg-[var(--panel)] text-[var(--muted)]")}>
                  <Icon size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <span className="text-xs uppercase tracking-wider font-mono font-bold text-[var(--muted)]">{categoryLabel(section.category)}</span>
                    <ChevronRight aria-hidden="true" size={14} className={isSelected ? "text-[var(--brass-text)]" : "text-transparent"} />
                  </div>
                  <h2 className="text-sm font-bold truncate mt-0.5">{section.title}</h2>
                  <p className="text-xs text-[var(--muted)] line-clamp-1 mt-0.5">{section.summary}</p>
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-6 md:p-8 space-y-8 custom-scrollbar">
          <motion.div
            key={selectedSection.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15 }}
            className="space-y-6 max-w-3xl"
          >
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-[var(--brass-soft)] border border-[var(--brass-line)] flex items-center justify-center text-[var(--brass-text)]">
                <selectedSection.icon size={24} />
              </div>
              <div>
                <span className="text-xs font-mono font-bold uppercase tracking-widest text-[var(--brass-text)]">{categoryLabel(selectedSection.category)}</span>
                <h2 className="text-2xl font-black tracking-tight">{selectedSection.title}</h2>
              </div>
            </div>

            <p className="text-sm text-[var(--muted)] leading-relaxed bg-[var(--panel)] p-4 rounded-xl border border-[var(--line)]">
              {selectedSection.summary}
            </p>

            <div className="space-y-4">
              <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-[var(--muted)]">{helpText('helpView.steps', 'Step-by-Step Instructions')}</h3>
              <div className="space-y-3">
                {selectedSection.steps.map((step, idx) => (
                  <div key={step} className="flex items-start gap-3 p-3.5 bg-[var(--panel)] rounded-xl border border-[var(--line)]">
                    <span className="w-6 h-6 rounded-full bg-[var(--surface)] border border-[var(--line)] flex items-center justify-center text-xs font-mono font-bold shrink-0 text-[var(--brass-text)]">
                      {idx + 1}
                    </span>
                    <p className="text-sm font-medium leading-normal">{step}</p>
                  </div>
                ))}
              </div>
            </div>

            {selectedSection.tips && selectedSection.tips.length > 0 && (
              <div className="space-y-3 bg-[var(--brass-soft)] border border-[var(--brass-line)] p-4 rounded-xl">
                <div className="flex items-center gap-2 text-[var(--brass-text)] font-bold text-xs uppercase tracking-wider">
                  <Sparkles aria-hidden="true" size={14} />
                  <span>{helpText('helpView.tips', 'Good to know')}</span>
                </div>
                <ul className="space-y-1.5 pl-5 list-disc text-xs text-[var(--text)] leading-relaxed">
                  {selectedSection.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="pt-6 border-t border-[var(--line)] flex items-center justify-between">
              <button
                type="button"
                onClick={() => setActiveTab("support")}
                className="btn-quiet"
              >
                <span>{helpText('helpView.needHelp', 'Need more help? Open a Support Ticket')}</span>
                <ArrowRight aria-hidden="true" size={14} />
              </button>
            </div>
          </motion.div>
        </div>
        </>}
      </div>
    </div>
  );
}
