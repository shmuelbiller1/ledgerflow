import { helpArticlesRows, helpArticlesWords } from '../locales/both/help-articles';
import { localized, type Language } from '../locales/config';
import { BRAND_NAME } from '../config/brand';
import illustratedGuides from './help/illustratedGuides.json';
export interface ScreenHelpDoc {
  slug: string;
  screenIds: readonly string[];
  docPath: string;
  titleEn: string;
  titleHe: string;
  summaryEn: string;
  summaryHe: string;
  keyTasksEn: readonly string[];
  keyTasksHe: readonly string[];
  /** Screenshot of a synthetic workspace, for this screen only (not every screen in its area). */
  illustration?: { screenId: string; altEn: string; altHe: string };
}

export interface HowToArticle {
  id: string;
  screenId: string;
  target: { tab: string; sub?: string };
  category: string;
  titleEn: string;
  titleHe: string;
  summaryEn: string;
  summaryHe: string;
  stepsEn: readonly string[];
  stepsHe: readonly string[];
  titleEs?: string;
  summaryEs?: string;
  stepsEs?: readonly string[];
  limitNoteEn?: string;
  limitNoteHe?: string;
  limitNoteEs?: string;
}

/**
 * G-1: Bilingual EN/HE help guide metadata corresponding 1-to-1 with `docs/help/<slug>.md`,
 * linked directly from each main screen's contextual `? Help` dialog and searchable in Help & Guide.
 */
export const SCREEN_HELP_DOCS: readonly ScreenHelpDoc[] = [
  ...Object.entries(illustratedGuides).map(([slug, { screenIds, en, he }]): ScreenHelpDoc => ({
    slug,
    screenIds,
    docPath: `docs/help/${slug}.md`,
    titleEn: en.title, titleHe: he.title,
    summaryEn: en.purpose, summaryHe: he.purpose,
    keyTasksEn: en.tasks, keyTasksHe: he.tasks,
    // The first ID is the pictured screen; additional IDs share the area guide, not its illustration.
    illustration: { screenId: screenIds[0], altEn: en.alt, altHe: he.alt },
  })),
  {
    slug: 'crm',
    screenIds: ['crm'],
    docPath: 'docs/help/crm.md',
    titleEn: helpArticlesRows['helpCenterArticles.crmTitle'].en,
    titleHe: helpArticlesRows['helpCenterArticles.crmTitle'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.crmSummary'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.crmSummary'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.crmKeyTasks1'].en, helpArticlesRows['helpCenterArticles.crmKeyTasks2'].en, helpArticlesRows['helpCenterArticles.crmKeyTasks3'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.crmKeyTasks1'].he, helpArticlesRows['helpCenterArticles.crmKeyTasks2'].he, helpArticlesRows['helpCenterArticles.crmKeyTasks3'].he],
  },
  {
    slug: 'transactions',
    screenIds: [
      'transactions', 'journal-entries', 'general-ledger', 'register', 'ledger', 'recurring',
      'query-builder', 'time-machine',
    ],
    docPath: 'docs/help/transactions.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.keyTasksEn.1'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.2'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.3'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.keyTasksEn.1'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.2'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.3'].he],
  },
  {
    slug: 'reports',
    screenIds: [
      'reports',
      // Reports without their own manual use this page: it explains the area, and
      // each report's own `? Help` has its two-to-four sentence description (A-219)
    'customer-cohorts',
    'asset-register',
    'one-sided-transfers',
    'budget-actual',
    'group-summary',
    'ask-books',
    'cash-flow',
    'party-linked-trial-balance',
    'import-acceptance',
    'sales-trends',
    'purchase-trends',
    'sales-payment-summary',
    'deferred-revenue-waterfall',
    'exchange-rates-used',
    'open-advances',
    'financial-ratios',
    'vendor-withholding',
    'customer-tax-certificates',
    'vendor-tax-records',
    'discount-mismatch',
    'registration-threshold-watch',
    'ec-sales-list',
    'intrastat',
    'use-tax-review',
    'purchases-from-abroad',
    'expense-policy-check',
    'cycle-count',
    'vendor-scorecard',
    'vendor-price-history',
    'three-way-match',
    'customer-lifetime-value',
    'subscription-plans',
    'compare',
    'my-pages',
    'label-value',
    'gross-profit-by-customer',
    'inactive-items',
    'account-balances-as-of',
    'payment-period-by-invoice-date',
    'customer-period-summary',
    'supplier-period-summary',
    'customer-balance-summary',
    'vendor-balance-summary',
    'contact-balance-summary',
    'transactions-by-customer',
    'transactions-by-vendor',
    'transactions-by-reference',
    'sales-by-item',
    'inventory-valuation',
    'goods-not-billed',
    'bank-clearance',
    'depreciation-ledger',
    'item-register',
    'stock-aging',
    'slow-moving-stock',
    'profitability-by',
    'work-in-progress',
    'held-back',
    'commissions',
    'backorders',
    'form-856',
    'uniform-structure',
    'inventory-details',
    'stock-sources-uses',
    'expiring-lots',
    'stock-transfers',
    'kit-assembly',
    'standard-cost-variance',
    'stock-value-by-location-lot',
    'journal-sheet',
    'expense-by-category',
    'income-by-source',
    'top-expenses-income',
    'monthly-averages',
    'by-label',
    'balance-sheet-by-label',
    'tag-breakdown',
    'ar-aging',
    'ap-aging',
    
    'statement',
    
    'accountant-export-pack',
    'year-end-pack',
    'rule-pack-coverage',
    'customer-credit-limits',
    'aged-receivables-by-rep',
    'gross-margin-by-item-group',
    'top-customers-vendors',
    'inventory-turnover',
    'expense-by-employee',
    'time-by-project',
    'bank-holidays',
    'israeli-bank-codes',
    'gsa-per-diem',
    'milestone-billing',
    'reorder-suggestions',
    'dunning-letters',
    'expense-receipt-checklist',
    'duplicate-contact-review',
    'purchase-price-variance',
    'sales-by-territory',
    'record-retention-review',
    'duplicate-bill-review',
    'document-number-gaps',
    'cash-forecast-13-week',
    'vendor-1099-readiness',
    'golden-tax-fixtures',
    'us-quarter-journey',
    'il-month-journey',
    'record-notes',
    'serial-lot-lookup',
    'landed-cost-preview',
    'delivery-notes',
    'customer-quotes',
    'sales-tax-holidays',
    'quote-versions',
    'blanket-orders',
    'mileage-rates',
    'israel-self-employment-ni',
    'israel-advance-tax',
    'banking-validation',
    'us-nexus-watch',
    'tax-code-suggestions',
    'entity-filings',
    'israeli-document-types',
    'us-1099-preview',
    'us-filing-calendar',
    'tax-returns-by-registration',
    'sales-tax-by-place',
    'rule-outcomes',
    'il-allocation-numbers',
    'data-quality-checks',
    'sample-year-benchmark',
    'vendor-quotes-compare',
    'customer-item-codes',
    'shipping-methods',
    'bill-retention',
    'aged-inventory-by-lot',
    'work-orders',
    'il-annual-party-summary',
    
    ],
    docPath: 'docs/help/reports.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn2'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn2'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn2'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn2'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.keyTasksEn.12'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.22'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.32'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.keyTasksEn.12'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.22'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.32'].he],
  },
  {
    slug: 'planning',
    screenIds: [
      'planning', 'budgets', 'projects', 'forecaster',
    ],
    docPath: 'docs/help/planning.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn3'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn3'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn3'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn3'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.keyTasksEn.13'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.23'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.33'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.keyTasksEn.13'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.23'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.33'].he],
  },
  {
    slug: 'forensics',
    screenIds: [
      'forensics', 'audit-trail', 'data-health', 'month-end-close', 'consolidation', 'audit',
      'fiscal-periods', 'intercompany', 'client-queries', 'accountant-queue',
    ],
    docPath: 'docs/help/forensics.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn4'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn4'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn4'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn4'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.keyTasksEn.14'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.24'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.34'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.keyTasksEn.14'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.24'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.34'].he],
  },
  {
    slug: 'tasks-and-time',
    screenIds: [
      'tasks', 'time', 'payroll',
    ],
    docPath: 'docs/help/tasks-and-time.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn5'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn5'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn5'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn5'].he,
    keyTasksEn: [helpArticlesRows['helpCenterArticles.keyTasksEn.15'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.25'].en, helpArticlesRows['helpCenterArticles.keyTasksEn.35'].en],
    keyTasksHe: [helpArticlesRows['helpCenterArticles.keyTasksEn.15'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.25'].he, helpArticlesRows['helpCenterArticles.keyTasksEn.35'].he],
  },
  {
    slug: 'inventory-and-assets',
    screenIds: ['inventory', 'assets'],
    docPath: 'docs/help/inventory-and-assets.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn6'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn6'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn6'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn6'].he,
    keyTasksEn: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.16'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.26'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.36'].en,
    ],
    keyTasksHe: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.16'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.26'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.36'].he,
    ],
  },
  {
    slug: 'taxes',
    screenIds: ['taxes', 'tax-liability'],
    docPath: 'docs/help/taxes.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn7'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn7'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn7'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn7'].he,
    keyTasksEn: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.17'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.27'].en,
      helpArticlesWords.t('helpCenterArticles.taxWorksheets', { product: BRAND_NAME }, 'en'),
    ],
    keyTasksHe: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.17'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.27'].he,
      helpArticlesRows['helpCenterArticles.taxWorksheets'].he,
    ],
  },
  {
    slug: 'cash-and-credit',
    screenIds: ['payments', 'credit-notes', 'loans', 'petty-cash'],
    docPath: 'docs/help/cash-and-credit.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn8'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn8'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn8'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn8'].he,
    keyTasksEn: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.18'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.28'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.37'].en,
    ],
    keyTasksHe: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.18'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.28'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.37'].he,
    ],
  },
  {
    slug: 'system-and-data',
    screenIds: ['copilot', 'ask', 'sandbox-review', 'magic', 'architecture', 'vault', 'system-command-center', 'intelligence', 'charts', 'pricing', 'forensics_1', 'forensics_2'],
    docPath: 'docs/help/system-and-data.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn9'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn9'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn9'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn9'].he,
    keyTasksEn: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.19'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.29'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.38'].en,
    ],
    keyTasksHe: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.19'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.29'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.38'].he,
    ],
  },
  {
    slug: 'email-inbox',
    screenIds: ['email-inbox'],
    docPath: 'docs/help/email-inbox.md',
    titleEn: helpArticlesRows['helpCenterArticles.titleEn10'].en,
    titleHe: helpArticlesRows['helpCenterArticles.titleEn10'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.summaryEn10'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.summaryEn10'].he,
    keyTasksEn: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.39'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.40'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.41'].en,
      helpArticlesRows['helpCenterArticles.keyTasksEn.42'].en,
    ],
    keyTasksHe: [
      helpArticlesRows['helpCenterArticles.keyTasksEn.39'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.40'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.41'].he,
      helpArticlesRows['helpCenterArticles.keyTasksEn.42'].he,
    ],
  },
];

/**
 * G-10: 20 concise, accurate bilingual (English + Hebrew) how-to articles linked from screens
 * and searchable in Help & Guide (G-11). Claims follow docs/CAPABILITIES.md strictly.
 */
export const HOW_TO_ARTICLES: readonly HowToArticle[] = [
  {
    id: 'howto-01-setup-books',
    screenId: 'dashboard',
    target: { tab: 'dashboard' },
    category: 'Onboarding',
    titleEn: helpArticlesRows['helpCenterArticles.howto-01-setup-books.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-01-setup-books.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-01-setup-books.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-01-setup-books.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-01-setup-books.stepsEn.3'].he],
  },
  {
    id: 'howto-02-opening-balances',
    screenId: 'transactions',
    target: { tab: 'transactions' },
    category: 'Onboarding',
    titleEn: helpArticlesRows['helpCenterArticles.howto-02-opening-balances.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-02-opening-balances.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-02-opening-balances.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-02-opening-balances.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-02-opening-balances.stepsEn.3'].he],
  },
  {
    id: 'howto-03-first-invoice',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: helpArticlesRows['helpCenterArticles.howto-03-first-invoice.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-03-first-invoice.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-03-first-invoice.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-03-first-invoice.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-03-first-invoice.stepsEn.3'].he],
  },
  {
    id: 'howto-04-receive-payment',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: helpArticlesRows['helpCenterArticles.howto-04-receive-payment.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-04-receive-payment.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-04-receive-payment.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-04-receive-payment.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-04-receive-payment.stepsEn.3'].he],
  },
  {
    id: 'howto-05-quotes-to-orders',
    screenId: 'sales',
    target: { tab: 'reports', sub: 'customer-quotes' },
    category: 'Sales',
    titleEn: helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-05-quotes-to-orders.stepsEn.3'].he],
  },
  {
    id: 'howto-06-customer-portal',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: helpArticlesRows['helpCenterArticles.howto-06-customer-portal.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-06-customer-portal.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-06-customer-portal.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-06-customer-portal.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-06-customer-portal.stepsEn.3'].he],
  },
  {
    id: 'howto-07-vendor-bills',
    screenId: 'purchases',
    target: { tab: 'purchases' },
    category: 'Purchases',
    titleEn: helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-07-vendor-bills.stepsEn.3'].he],
  },
  {
    id: 'howto-08-payment-run-withholding',
    screenId: 'purchases',
    target: { tab: 'reports', sub: 'vendor-withholding' },
    category: 'Purchases',
    titleEn: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.stepsEn.3'].he],
    limitNoteEn: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.limitNoteEn'].en,
    limitNoteHe: helpArticlesRows['helpCenterArticles.howto-08-payment-run-withholding.limitNoteEn'].he,
  },
  {
    id: 'howto-09-import-csv-ofx',
    screenId: 'banking',
    target: { tab: 'banking' },
    category: 'Banking',
    titleEn: helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-09-import-csv-ofx.stepsEn.3'].he],
  },
  {
    id: 'howto-10-reconcile-statement',
    screenId: 'reconciliation',
    target: { tab: 'reconciliation' },
    category: 'Banking',
    titleEn: helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-10-reconcile-statement.stepsEn.3'].he],
  },
  {
    id: 'howto-11-labels-dimensions',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'by-label' },
    category: 'Reports',
    titleEn: helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-11-labels-dimensions.stepsEn.3'].he],
  },
  {
    id: 'howto-12-pnl-balance-sheet-cash-accrual',
    screenId: 'reports',
    target: { tab: 'reports' },
    category: 'Reports',
    titleEn: helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-12-pnl-balance-sheet-cash-accrual.stepsEn.3'].he],
  },
  {
    id: 'howto-13-israel-month-vat',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'il-month-journey' },
    category: 'Tax Calculation',
    titleEn: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.stepsEn.3'].he],
    limitNoteEn: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.limitNoteEn'].en,
    limitNoteHe: helpArticlesRows['helpCenterArticles.howto-13-israel-month-vat.limitNoteEn'].he,
  },
  {
    id: 'howto-14-us-quarter-sales-tax-1099',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'us-quarter-journey' },
    category: 'Tax Calculation',
    titleEn: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.stepsEn.3'].he],
    limitNoteEn: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.limitNoteEn'].en,
    limitNoteHe: helpArticlesRows['helpCenterArticles.howto-14-us-quarter-sales-tax-1099.limitNoteEn'].he,
  },
  {
    id: 'howto-15-month-end-close-reopen',
    screenId: 'month-end-close',
    target: { tab: 'month-end-close' },
    category: 'Controls',
    titleEn: helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-15-month-end-close-reopen.stepsEn.3'].he],
  },
  {
    id: 'howto-16-backup-restore',
    screenId: 'settings',
    target: { tab: 'settings', sub: 'export' },
    category: 'Controls',
    titleEn: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-16-backup-restore.stepsEn.3'].he],
    limitNoteEn: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.limitNoteEn'].en,
    limitNoteHe: helpArticlesRows['helpCenterArticles.howto-16-backup-restore.limitNoteEn'].he,
  },
  {
    id: 'howto-17-group-consolidation',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'group-summary' },
    category: 'Reports',
    titleEn: helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-17-group-consolidation.stepsEn.3'].he],
  },
  {
    id: 'howto-18-inline-edit-shortcuts-pins',
    screenId: 'settings',
    target: { tab: 'settings', sub: 'shortcuts' },
    category: 'Productivity',
    titleEn: helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-18-inline-edit-shortcuts-pins.stepsEn.3'].he],
  },
  {
    id: 'howto-19-print-light-report-packs',
    screenId: 'reports',
    target: { tab: 'reports' },
    category: 'Reports',
    titleEn: helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-19-print-light-report-packs.stepsEn.3'].he],
  },
  {
    id: 'howto-20-demo-books-and-reset',
    screenId: 'help',
    target: { tab: 'help' },
    category: 'Onboarding',
    titleEn: helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.summaryEn'].he,
    stepsEn: [helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.1'].en, helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.2'].en, helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.3'].en],
    stepsHe: [helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.1'].he, helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.2'].he, helpArticlesRows['helpCenterArticles.howto-20-demo-books-and-reset.stepsEn.3'].he],
  },
  {
    id: 'howto-21-flo-can-cannot',
    screenId: 'copilot',
    target: { tab: 'copilot' },
    category: 'Assistant',
    titleEn: helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.summaryEn'].he,
    stepsEn: [
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.1'].en,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.2'].en,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.3'].en,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.4'].en,
    ],
    stepsHe: [
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.1'].he,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.2'].he,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.3'].he,
      helpArticlesRows['helpCenterArticles.howto-21-flo-can-cannot.stepsEn.4'].he,
      ],
    },
    {
    id: 'howto-22-approving-bills',
    screenId: 'purchases',
    target: { tab: 'purchases' },
    category: 'Purchases',
    titleEn: helpArticlesRows['helpCenterArticles.howto-22-approving-bills.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-22-approving-bills.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-22-approving-bills.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-22-approving-bills.summaryEn'].he,
    stepsEn: [
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.1'].en,
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.2'].en,
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.3'].en,
    ],
    stepsHe: [
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.1'].he,
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.2'].he,
      helpArticlesRows['helpCenterArticles.howto-22-approving-bills.stepsEn.3'].he,
    ],
  },
  {
    id: 'howto-23-connect-assistant',
    screenId: 'copilot',
    target: { tab: 'settings', sub: 'connect-ai' },
    category: 'Assistant',
    titleEn: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.titleEn'].en,
    titleHe: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.titleEn'].he,
    summaryEn: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.summaryEn'].en,
    summaryHe: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.summaryEn'].he,
    stepsEn: [
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.1'].en,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.2'].en,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.3'].en,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.4'].en,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.5'].en,
    ],
    stepsHe: [
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.1'].he,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.2'].he,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.3'].he,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.4'].he,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.5'].he,
    ],
    titleEs: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.titleEn'].es,
    summaryEs: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.summaryEn'].es,
    stepsEs: [
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.1'].es,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.2'].es,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.3'].es,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.4'].es,
      helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.stepsEn.5'].es,
    ],
    limitNoteEn: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.limitNoteEn'].en,
    limitNoteHe: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.limitNoteEn'].he,
    limitNoteEs: helpArticlesRows['helpCenterArticles.howto-23-connect-assistant.limitNoteEn'].es,
  },
];

export function normalizeHelpQuery(query: string): string {
  return query.trim().toLocaleLowerCase();
}

export function findScreenHelpDoc(activeTab: string): ScreenHelpDoc {
  return (
    SCREEN_HELP_DOCS.find(doc => doc.screenIds.includes(activeTab)) ||
    SCREEN_HELP_DOCS[0]
  );
}

export function articlesForScreen(activeTab: string): HowToArticle[] {
  return HOW_TO_ARTICLES.filter(article => article.screenId === activeTab || (article.target.tab === 'reports' && article.target.sub === activeTab));
}

/**
 * Q-1: the Hebrew name of each how-to category, shown on the article card when the library is in
 * Hebrew. `q1-help-pages-links-and-translations.test.tsx` fails when an article uses a category
 * missing here, so a new category cannot reach the Hebrew library in English.
 */
export const HOW_TO_CATEGORY_HE: Readonly<Record<string, string>> = {
  Onboarding: helpArticlesRows['category.Onboarding'].he,
  Sales: helpArticlesRows['category.Sales'].he,
  Purchases: helpArticlesRows['category.Purchases'].he,
  Banking: helpArticlesRows['category.Banking'].he,
  Reports: helpArticlesRows['category.Reports'].he,
  'Tax Calculation': helpArticlesRows['category.TaxCalculation'].he,
  Controls: helpArticlesRows['category.Controls'].he,
  Productivity: helpArticlesRows['category.Productivity'].he,
  Assistant: helpArticlesRows['category.Assistant'].he,
};

const HOW_TO_CATEGORY_KEYS: Readonly<Record<string, string>> = {
  Onboarding: 'category.Onboarding', Sales: 'category.Sales', Purchases: 'category.Purchases', Banking: 'category.Banking',
  Reports: 'category.Reports', 'Tax Calculation': 'category.TaxCalculation', Controls: 'category.Controls',
  Productivity: 'category.Productivity', Assistant: 'category.Assistant',
};

export function howToCategoryLabel(category: string, language: Language): string {
  const key = HOW_TO_CATEGORY_KEYS[category];
  if (!key) return category;
  const row = helpArticlesRows[key as keyof typeof helpArticlesRows];
  return localized({ en: category, he: row?.he || category, es: row?.es || category }, language);
}

/** G-11: Bilingual search across all EN/HE how-to articles AND screen help docs. */
export function searchHowToArticles(
  query: string,
  category = 'All',
): HowToArticle[] {
  const normalized = normalizeHelpQuery(query);
  return HOW_TO_ARTICLES.filter(article => {
    if (category !== 'All' && article.category !== category) return false;
    if (!normalized) return true;
    const haystack = [
      article.titleEn,
      article.titleHe,
      article.titleEs || '',
      article.summaryEn,
      article.summaryHe,
      article.summaryEs || '',
      article.category,
      article.screenId,
      article.limitNoteEn || '',
      article.limitNoteHe || '',
      article.limitNoteEs || '',
      ...article.stepsEn,
      ...article.stepsHe,
      ...(article.stepsEs || []),
    ]
      .join(' ')
      .toLocaleLowerCase();
    return haystack.includes(normalized);
  });
}
