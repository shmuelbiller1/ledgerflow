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
  limitNoteEn?: string;
  limitNoteHe?: string;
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
    slug: 'transactions',
    screenIds: [
      'transactions', 'journal-entries', 'general-ledger', 'register', 'ledger', 'recurring',
      'query-builder', 'time-machine',
    ],
    docPath: 'docs/help/transactions.md',
    titleEn: 'Transactions & General Ledger',
    titleHe: 'תנועות יומן והספר הראשי',
    summaryEn: 'Inspect, filter, and record balanced double-entry journal transactions across accounts.',
    summaryHe: 'צפייה, סינון ורישום פקודות יומן כפולות ומאוזנות בכל חשבונות החברה.',
    keyTasksEn: ['Filter entries by date, account, status, or text.', 'Verify every posted entry balances debits and credits.', 'Reverse and correct locked-period entries safely.'],
    keyTasksHe: ['סינון פקודות לפי תאריך, חשבון, סטטוס או טקסט.', 'וידוא שכל פקודה מאושרת מאוזנת בין חובה לזכות.', 'ביצוע ביטול ותיקון לתנועות בתקופה נעולה.'],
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
    titleEn: 'Financial Statements & Reports',
    titleHe: 'דוחות כספיים וניתוחים',
    summaryEn: 'Run Profit & Loss, Balance Sheet, Trial Balance, Customer/Vendor Statements, Tax Calculation views, and Report Packs.',
    summaryHe: 'הפקת דוח רווח והפסד, מאזן, מאזן בוחן, כרטסות, דוחות מס לחישוב וחבילות דוחות להדפסה.',
    keyTasksEn: ['Compare months, quarters, or prior periods across accrual or cash basis.', 'Choose visible columns and export clean CSV/PDF packs.', 'Click any figure to drill down to underlying entries.'],
    keyTasksHe: ['השוואת תקופות על בסיס מצטבר או מזומן.', 'בחירת עמודות להצגה וייצוא לקובץ CSV או PDF.', 'לחיצה על כל סכום לצפייה בתנועות המרכיבות אותו.'],
  },
  {
    slug: 'planning',
    screenIds: [
      'planning', 'budgets', 'projects', 'forecaster',
    ],
    docPath: 'docs/help/planning.md',
    titleEn: 'Budgets, Projects & Forecasting',
    titleHe: 'תקציבים, פרויקטים ותחזית תזרים',
    summaryEn: 'Set account budgets, track project profitability, and review 13-week cash forecasts.',
    summaryHe: 'הגדרת תקציבים לחשבונות, מעקב רווחיות לפי פרויקט ובדיקת תחזית תזרים ל-13 שבועות.',
    keyTasksEn: ['Edit monthly or annual account budgets inline.', 'Compare actual posted figures against budget.', 'Track revenue, bills, and margin by project.'],
    keyTasksHe: ['עריכה ישירה של תקציב חודשי או שנתי לכל חשבון.', 'השוואת ביצוע בפועל מול תקציב.', 'מעקב הכנסות, הוצאות ורווחיות לפי פרויקט.'],
  },
  {
    slug: 'forensics',
    screenIds: [
      'forensics', 'audit-trail', 'data-health', 'month-end-close', 'consolidation', 'audit',
      'fiscal-periods', 'intercompany', 'client-queries', 'accountant-queue',
    ],
    docPath: 'docs/help/forensics.md',
    titleEn: 'Data Health, Period Close & Audit Trail',
    titleHe: 'תקינות נתונים, סגירת תקופה ונתיב ביקורת',
    summaryEn: 'Check ledger balance health, review the audit log (hash-chained, so an edit or gap shows when it is checked), prepare workpapers, and lock closed months.',
    summaryHe: 'בדיקת שלמות הספרים, צפייה ביומן הביקורת, ניהול ניירות עבודה ונעילת חודשים סגורים.',
    keyTasksEn: ['Inspect Data Health for duplicates, missing accounts, or imbalances.', 'Attach month-end workpapers and lock completed periods.', 'Review consolidated Group Summary across multiple books.'],
    keyTasksHe: ['בדיקת תקינות נתונים לאיתור כפילויות או חוסר איזון.', 'צירוף ניירות עבודה ונעילת תקופות חשבונאיות.', 'צפייה בדוח מאוחד לקבוצת חברות וייצואו ל-CSV.'],
  },
  {
    slug: 'tasks-and-time',
    screenIds: [
      'tasks', 'time', 'payroll',
    ],
    docPath: 'docs/help/tasks-and-time.md',
    titleEn: 'Tasks, Time Tracking, Help & Support',
    titleHe: 'משימות, שעות עבודה, עזרה ותמיכה',
    summaryEn: 'Track bookkeeping tasks and billable hours, search EN/HE how-to guides, and triage support feedback.',
    summaryHe: 'ניהול משימות ושעות לחיוב, חיפוש במדריכי עזרה בעברית ובאנגלית וניהול פניות משוב.',
    keyTasksEn: ['Track open close tasks and billable client hours.', 'Search the EN/HE step-by-step how-to guides.', 'Submit or triage workspace support tickets.'],
    keyTasksHe: ['מעקב משימות פתוחות ורישום שעות עבודה.', 'חיפוש מדריכי הפעלה צעדים-אחר-צעד בעברית ובאנגלית.', 'פתיחה וניהול סטטוס של קריאות משוב ותמיכה.'],
  },
  {
    slug: 'inventory-and-assets',
    screenIds: ['inventory', 'assets'],
    docPath: 'docs/help/inventory-and-assets.md',
    titleEn: 'Inventory & Fixed Assets',
    titleHe: 'מלאי ורכוש קבוע',
    summaryEn: 'Keep stock items and quantities straight on the Inventory screen, and keep a depreciation register for equipment on the Fixed Asset Register.',
    summaryHe: 'ניהול פריטי מלאי וכמויות במסך המלאי, וניהול פחת ציוד במרשם הרכוש הקבוע.',
    keyTasksEn: [
      'Review item quantities, costs and reorder points on Inventory; change quantities only through the stock workflow, never by typing a number.',
      'Add a fixed asset from a posted bill or by hand and inspect its depreciation history; a preview does not post depreciation.',
      'Use the stock and asset reports (valuation, aging, depreciation ledger) to check the register against the books.',
    ],
    keyTasksHe: [
      'בדיקת כמויות, עלויות ונקודות הזמנה חוזרת במסך המלאי; שינוי כמות מתבצע רק דרך תהליך המלאי ולא בהקלדה.',
      'הוספת רכוש קבוע מחשבונית ספק שהופקה או ידנית ובדיקת היסטוריית הפחת; תצוגה מקדימה אינה רושמת פחת.',
      'שימוש בדוחות המלאי והרכוש (שווי מלאי, התיישנות, יומן פחת) להשוואה מול הספרים.',
    ],
  },
  {
    slug: 'taxes',
    screenIds: ['taxes', 'tax-liability'],
    docPath: 'docs/help/taxes.md',
    titleEn: 'Tax Manager & Sales Tax Liability',
    titleHe: 'ניהול מס וחבות מס מכירות',
    summaryEn: 'Choose the tax rates your accountant gave you, see the tax a period charged and paid, and open the tax worksheets in Reports.',
    summaryHe: 'בחירת שיעורי המס שקיבלתם מרואה החשבון, צפייה במס שנגבה ושולם בתקופה ופתיחת דוחות המס באזור הדוחות.',
    keyTasksEn: [
      'Set a tax rate per jurisdiction in Settings → Tax profiles, with an effective date and an official source; rates are yours or your accountant\'s choice, not verified by the product.',
      'Check the Sales Tax Liability screen for tax collected, tax paid on purchases and the balance for the period before you file.',
      `Use Reports → tax worksheets (Israel VAT month, US quarter, 1099 preview, filing calendars) as calculations to review; nothing is filed from ${BRAND_NAME}.`,
    ],
    keyTasksHe: [
      'הגדרת שיעור מס לכל תחולה בהגדרות → פרופילי מס, עם תאריך תחילה ומקור רשמי; השיעור הוא בחירה שלכם או של רואה החשבון ואינו מאומת על ידי המערכת.',
      'בדיקת מסך חבות מס מכירות: מס שנגבה, מס תשומות ובתרת התקופה לפני הדיווח.',
      'שימוש בדוחות המס (חודש מע״מ בישראל, רבעון בארה״ב, תצוגת 1099, לוחות מועדים) כחישוב לבדיקה; המערכת אינה מדווחת לרשויות.',
    ],
  },
  {
    slug: 'cash-and-credit',
    screenIds: ['payments', 'credit-notes', 'loans', 'petty-cash'],
    docPath: 'docs/help/cash-and-credit.md',
    titleEn: 'Payments, Credits, Loans & Petty Cash',
    titleHe: 'תשלומים, זיכויים, הלוואות וקופה קטנה',
    summaryEn: 'Record money received and paid, apply credits, and keep loans and the petty cash box apart from ordinary trading activity.',
    summaryHe: 'רישום תקבולים ותשלומים, יישום זיכויים וניהול הלוואות וקופת מזומן קטנה בנפרד מפעילות עסקית רגילה.',
    keyTasksEn: [
      'Record a payment against one or more invoices or bills; money not applied to a document stays as an unapplied amount, not as income.',
      'Issue a credit note or vendor credit and apply it to the document it corrects; a draft credit changes no balance.',
      'Keep a loan with its own principal, interest and repayment schedule, and record petty cash spending through its own box so the cash count reconciles.',
    ],
    keyTasksHe: [
      'רישום תקבול או תשלום כנגד חשבוניות או חשבוניות ספק; סכום שלא יוחס למסמך נשאר ביתרה לא מיושמת ואינו הכנסה.',
      'הפקת חשבונית זיכוי או זיכוי ספק ויישומה על המסמך המתוקן; זיכוי בטיוטה אינו משנה יתרות.',
      'ניהול הלוואה עם קרן, ריבית ולוח פירעון משלה, ותיעוד הוצאות קופה קטנה בקופה נפרדת כדי שספירת המזומן תתאם.',
    ],
  },
  {
    slug: 'system-and-data',
    screenIds: ['copilot', 'ask', 'sandbox-review', 'magic', 'architecture', 'vault', 'system-command-center', 'intelligence', 'charts', 'pricing', 'forensics_1', 'forensics_2'],
    docPath: 'docs/help/system-and-data.md',
    titleEn: 'Copilot, Insights, Documents & System Screens',
    titleHe: 'עוזר AI, תובנות, מסמכים ומסכי מערכת',
    summaryEn: 'Ask questions about your own books, see visual analytics and anomaly checks, keep documents in the vault, and review the plan and system screens.',
    summaryHe: 'שאילת שאלות על הספרים שלכם, צפייה בניתוחים ויזואליים ובדיקות חריגות, שמירת מסמכים בכספת ובדיקת תוכנית המנוי ומסכי המערכת.',
    keyTasksEn: [
      'Ask the copilot or Ask Ledger a question and open the records behind every answer; generated text is advice, never a posted entry.',
      'Read the analytical lenses and charts beside the figures they come from, and treat an anomaly flag as something to look at, not proof of an error.',
      'Keep source documents in the vault beside the records they support, and check the architecture and admin screens to see what is configured.',
    ],
    keyTasksHe: [
      'שאלת שאלה לעוזר ה-AI או ל-Ask Ledger ופתיחת הרשומות שמאחורי כל תשובה; טקסט שנוצר הוא המלצה בלבד ואינו פקודת יומן.',
      'קריאת הניתוחים והגרפים לצד הנתונים שמהם נגזרו; התראת חריגות היא סימן לבדיקה ולא הוכחה לשגיאה.',
      'שמירת מסמכי מקור בכספת לצד הרשומות שהם תומכים בהן ובדיקת מסכי הארכיטקטורה והניהול להבנת התצורה.',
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
    titleEn: 'Set up your company details and chart template',
    titleHe: 'הגדרת פרטי העסק ובחירת תבנית חשבונות',
    summaryEn: 'Configure workspace currency, fiscal start month, and initial accounts in the first-run wizard.',
    summaryHe: 'הגדרת מטבע בסיס, חודש פתיחת שנת מס ואינדקס חשבונות ראשוני באשף ההקמה.',
    stepsEn: ['Confirm your business display name, base currency (ILS or USD), and fiscal year start month.', 'Select an industry chart template or review existing Cash, Receivables, Payables, and Equity accounts.', 'Enter opening balances or proceed directly to create your first invoice.'],
    stepsHe: ['אשרו את שם העסק, מטבע הבסיס (ש״ח או דולר) וחודש תחילת שנת המס.', 'בחרו תבנית חשבונות מתאימה או בדקו שחשבונות קופה, לקוחות, ספקים והון קיימים.', 'הזינו יתרות פתיחה או המשיכו ישירות להפקת החשבונית הראשונה.'],
  },
  {
    id: 'howto-02-opening-balances',
    screenId: 'transactions',
    target: { tab: 'transactions' },
    category: 'Onboarding',
    titleEn: 'Enter balanced opening balances safely',
    titleHe: 'רישום יתרות פתיחה מאוזנות',
    summaryEn: 'Post starting bank, customer, and supplier balances offset cleanly to Opening Balance Equity.',
    summaryHe: 'רישום יתרות פתיחה לבנקים, לקוחות וספקים מול חשבון הון יתרת פתיחה.',
    stepsEn: ['Gather closing balances from your prior accounting system as of your cutover date.', 'Enter positive asset balances and liability balances so debits equal credits.', 'Verify on the Trial Balance report that total debits equal total credits to the cent.'],
    stepsHe: ['הכינו את מאזן הבוחן מהמערכת הקודמת ליום המעבר.', 'הזינו יתרות נכסים והתחייבויות מול חשבון יתרת פתיחה מאוזן.', 'בדקו בדוח מאזן הבוחן שסך החובה שווה בדיוק לסך הזכות.'],
  },
  {
    id: 'howto-03-first-invoice',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: 'Create and send a customer invoice',
    titleHe: 'הפקה ושליחה של חשבונית ללקוח',
    summaryEn: 'Issue an itemized invoice mapped to revenue accounts and verify its receivable entry.',
    summaryHe: 'הפקת חשבונית מפורטת המשויכת לחשבון הכנסות ובדיקת רישומה בכרטסת הלקוח.',
    stepsEn: ['Open Sales, choose Invoices, then Add Invoice.', 'Pick or enter the customer, set invoice and due dates, and add descriptions, quantities, rates, and revenue accounts.', 'Click Send Invoice, then check Account Statement in Reports to confirm the open balance.'],
    stepsHe: ['פתחו את רשימת החשבוניות במסך המכירות ובחרו בהוספת חשבונית.', 'בחרו לקוח, הגדירו תאריך ותנאי תשלום והוסיפו שורות פירוט, כמות, מחיר וחשבון הכנסה.', 'לחצו על שליחת חשבונית ובדקו את היתרה הפתוחה בדוח מצב חשבון לקוח.'],
  },
  {
    id: 'howto-04-receive-payment',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: 'Record full or partial customer payments',
    titleHe: 'קליטת תקבול מלא או חלקי מלקוח',
    summaryEn: 'Allocate incoming bank transfers or checks across one or multiple open invoices.',
    summaryHe: 'שיוך העברה בנקאית או שיק לחשבונית פתוחה אחת או למספר חשבוניות.',
    stepsEn: ['In Sales → Invoices, choose Receive Payment on the unpaid invoice.', 'Select the customer, deposit cash account, payment date, reference, and amount received.', 'Allocate the exact amount per invoice (or apply oldest first) and post the payment.'],
    stepsHe: ['במסך המכירות, ברשימת החשבוניות, בחרו בקבלת תשלום בשורה של החשבונית שטרם שולמה.', 'בחרו לקוח, חשבון בנק להפקדה, תאריך, אסמכתא וסכום התקבול.', 'שייכו את הסכום לחשבוניות הפתוחות ואשרו את הרישום.'],
  },
  {
    id: 'howto-05-quotes-to-orders',
    screenId: 'sales',
    target: { tab: 'reports', sub: 'customer-quotes' },
    category: 'Sales',
    titleEn: 'Track quotes, deposits, and partial invoicing',
    titleHe: 'מעקב הצעות מחיר, מקדמות וחשבוניות חלקיות',
    summaryEn: 'Follow open quotes, collect customer deposits without double-charging on delivery, and copy follow-ups.',
    summaryHe: 'מעקב הצעות מחיר פתוחות, גביית מקדמות ללא חיוב כפול והעתקת תזכורות ללקוח.',
    stepsEn: ['Create an estimate in Sales and track open or expiring quotes in Reports -> Customer Quotes & Proposals.', 'Record an order deposit cleanly before partial progress invoices.', 'Copy plain follow-up text manually when following up with customers.'],
    stepsHe: ['צרו הצעת מחיר במכירות ועקבו אחר הצעות פתוחות או פגות תוקף בדוח הצעות מחיר.', 'רשמו מקדמה על הזמנה לפני הפקת חשבוניות חלקיות.', 'העתיקו טיוטת תזכורת ידנית לשליחה ללקוח במידת הצורך.'],
  },
  {
    id: 'howto-06-customer-portal',
    screenId: 'sales',
    target: { tab: 'sales' },
    category: 'Sales',
    titleEn: 'Share the read-only customer invoice portal',
    titleHe: 'שיתוף פורטל חשבוניות לקריאה ללקוח',
    summaryEn: 'Give a customer a tokenized link showing open, overdue, and paid invoices from the past year.',
    summaryHe: 'שליחת קישור מאובטח ללקוח לצפייה בחשבוניות פתוחות, בפיגור ומשולמות.',
    stepsEn: ['Open the customer record in Sales and generate or copy their portal link.', 'The portal displays total billed, still to pay, open estimates, and individual View and pay links.', 'Revoke or rotate the portal link anytime if contact details change.'],
    stepsHe: ['פתחו את כרטיס הלקוח במכירות והעתיקו את קישור הפורטל האישי.', 'הלקוח רואה את סך החוב הפתוח, הצעות מחיר פתוחות וקישור לכל חשבונית.', 'ניתן לבטל או להחליף את הקישור בכל עת.'],
  },
  {
    id: 'howto-07-vendor-bills',
    screenId: 'purchases',
    target: { tab: 'purchases' },
    category: 'Purchases',
    titleEn: 'Record supplier bills and attach documents',
    titleHe: 'רישום חשבונית ספק וצירוף מסמך מקור',
    summaryEn: 'Enter payable bills by expense account or label and attach the supplier invoice file.',
    summaryHe: 'קליטת חשבונית ספק לפי סעיפי הוצאה ותגיות וצירוף קובץ המקור.',
    stepsEn: ['Go to Purchases and choose Record Bill.', 'Choose the supplier, bill number, bill date, due date, and split lines across expense accounts.', 'Attach the supplier PDF or image receipt and save to post to Accounts Payable.'],
    stepsHe: ['עברו לרכש ולחצו על רישום חשבונית ספק חדשה.', 'בחרו ספק, מספר חשבונית, תאריכים ופירוט שורות ההוצאה.', 'צרפו קובץ PDF או תמונה ושמרו לרישום מול ספקים.'],
  },
  {
    id: 'howto-08-payment-run-withholding',
    screenId: 'purchases',
    target: { tab: 'reports', sub: 'vendor-withholding' },
    category: 'Purchases',
    titleEn: 'Pay vendor bills and review Israeli withholding',
    titleHe: 'תשלום לספקים ובדיקת ניכוי מס במקור (856)',
    summaryEn: 'Settle multiple open supplier bills in a payment run and audit recorded withholding certificates.',
    summaryHe: 'תשלום מרוכז של חשבוניות ספקים ובדיקת ניכוי מס במקור ותוקף אישורים.',
    stepsEn: ['Check vendor tax IDs and withholding certificate expiry dates in Reports -> Vendor tax records.', 'Run a vendor payment batch from Purchases and verify withheld amounts.', 'Review monthly totals in Vendor withholding and the human-review Form 856 worksheet.'],
    stepsHe: ['בדקו תוקף אישורי ניכוי מס במקור בדוח פרטי מס ספקים.', 'בצעו סבב תשלום לספקים ובדקו את סכום המס שנוכה.', 'בדקו סיכום חודשי וגיליון בקרה לטופס 856 בדוחות.'],
    limitNoteEn: 'Form 856 export is a human-review worksheet, not direct SHAAM electronic filing.',
    limitNoteHe: 'ייצוא 856 משמש גיליון בקרה אנושי ואינו הגשה מקוונת ישירה לרשות המסים.',
  },
  {
    id: 'howto-09-import-csv-ofx',
    screenId: 'banking',
    target: { tab: 'banking' },
    category: 'Banking',
    titleEn: 'Import CSV, OFX, or QFX bank statements safely',
    titleHe: 'ייבוא מבוקר של דפי בנק בפורמט CSV, OFX או QFX',
    summaryEn: 'Preview parsed bank lines, check source-to-server counts, and refuse malformed files before saving.',
    summaryHe: 'תצוגה מקדימה של שורות הבנק, השוואת כמות הרשומות וסירוב לקבצים פגומים לפני שמירה.',
    stepsEn: ['Open Banking -> Import Statement and select your bank account.', 'Upload a single-account CSV, OFX, or QFX download and inspect every staged date and amount.', 'Confirm import and verify that imported row counts match your source file.'],
    stepsHe: ['פתחו בנקאות -> ייבוא דף חשבון ובחרו את חשבון הבנק המתאים.', 'העלו קובץ CSV, OFX או QFX ובדקו את התאריכים והסכומים בתצוגה המקדימה.', 'אשרו את הייבוא וודאו שמספר השורות שנקלטו תואם לקובץ המקור.'],
  },
  {
    id: 'howto-10-reconcile-statement',
    screenId: 'reconciliation',
    target: { tab: 'reconciliation' },
    category: 'Banking',
    titleEn: 'Match a bank statement line to a ledger entry',
    titleHe: 'התאמת חשבון בנק: קישור שורה לתנועה בספרים',
    summaryEn: 'Check one suggested pair against the statement before accepting it.',
    summaryHe: 'בדקו את זוג התנועות המוצע מול דף הבנק לפני אישור ההתאמה.',
    stepsEn: ['Under To review, select a statement line for the right account.', 'Choose the ledger entry for the same movement. A suggested match is not a confirmed one.', 'Check the pair, choose Confirm match, then find it under Matched. If it was wrong, use Undo match.'],
    stepsHe: ['ברשימה לבדיקה בחרו שורה מדף הבנק של החשבון המתאים.', 'בחרו את התנועה המקבילה בספרים. הצעת התאמה אינה אישור התאמה.', 'בדקו את הזוג, אשרו את ההתאמה וחפשו אותה ברשימת השורות שהותאמו. אם נפלה טעות, בטלו את ההתאמה.'],
  },
  {
    id: 'howto-11-labels-dimensions',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'by-label' },
    category: 'Reports',
    titleEn: 'Tag lines with labels (property, project, location)',
    titleHe: 'שימוש בתגיות (נכס, פרויקט, סניף) ודוח רווחיות לתגית',
    summaryEn: 'Track income and expenses per property, department, or branch so totals tie back to P&L.',
    summaryHe: 'מעקב הכנסות והוצאות לפי מרכז רווח, נכס או סניף בהתאמה מלאה לרווח והפסד.',
    stepsEn: ['Configure label values in Settings -> Dimensions.', 'Assign labels on invoice, bill, or journal lines.', 'Open Reports -> Profit by Label to inspect per-label performance plus Unassigned lines.'],
    stepsHe: ['הגדירו ממדים וערכים תחת הגדרות -> ממדים ותגיות.', 'שייכו תגית בשורות חשבונית, הוצאה או פקודת יומן.', 'פתחו דוחות -> רווח לפי תגית להשוואה מלאה מול דוח רווח והפסד.'],
  },
  {
    id: 'howto-12-pnl-balance-sheet-cash-accrual',
    screenId: 'reports',
    target: { tab: 'reports' },
    category: 'Reports',
    titleEn: 'Compare P&L and Balance Sheet on accrual or cash basis',
    titleHe: 'השוואת רווח והפסד ומאזן על בסיס מצטבר או מזומן',
    summaryEn: 'Switch between monthly/quarterly columns, prior-period variance, and cash vs. accrual basis.',
    summaryHe: 'מעבר בין עמודות חודשיות או רבעוניות, השוואה לתקופה קודמת ובסיס מצטבר מול מזומן.',
    stepsEn: ['Open Reports and pick Profit & Loss or Balance Sheet.', 'Choose period bounds, toggle Compare or Monthly/Quarterly columns, or switch Basis to Cash.', 'Click any row balance to open DrillDownModal and inspect the exact posted lines.'],
    stepsHe: ['פתחו דוחות ובחרו רווח והפסד או מאזן.', 'הגדירו טווח תאריכים, השוואה לתקופה קודמת או בסיס דיווח (מצטבר / מזומן).', 'לחצו על כל סכום לצפייה בפירוט התנועות המרכיבות אותו.'],
  },
  {
    id: 'howto-13-israel-month-vat',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'il-month-journey' },
    category: 'Tax Calculation',
    titleEn: 'Review an Israeli VAT month and PCN874 draft',
    titleHe: 'בדיקת חודש מע״מ בישראל וטיוטת PCN874',
    summaryEn: 'Check allocation numbers, taxable/input VAT boxes, and historical draft outputs before accountant review.',
    summaryHe: 'בדיקת מספרי הקצאה, עסקאות ותשומות מע״מ וטיוטת PCN874 לבקרת רואה חשבון.',
    stepsEn: ['Configure your Israeli VAT registration in Settings -> Tax profiles.', 'Verify taxable sales, zero-rated exports/Eilat lines, fixed-asset inputs, and missing allocation numbers.', 'Inspect Reports -> Israel Month Journey and export calculation worksheets for your accountant.'],
    stepsHe: ['הגדירו מספר עוסק בפרופילי המס תחת הגדרות.', 'בדקו עסקאות חייבות, עסקאות בשיעור אפס, תשומות ציוד ומספרי הקצאה.', 'עברו על מסלול החודש הישראלי בדוחות וייצאו גיליון בדיקה לרואה החשבון.'],
    limitNoteEn: 'Calculation and draft review only — not direct electronic filing with the Israel Tax Authority.',
    limitNoteHe: 'חישוב וטיוטת בקרה בלבד — אינו מהווה שידור ישיר לרשות המסים.',
  },
  {
    id: 'howto-14-us-quarter-sales-tax-1099',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'us-quarter-journey' },
    category: 'Tax Calculation',
    titleEn: 'Review a US quarter: state sales tax and 1099 readiness',
    titleHe: 'בדיקת רבעון בארה״ב: מס מכירות מדינתי והיערכות ל-1099',
    summaryEn: 'Check state permits, taxable vs. exempt sales, W-9 completeness, and yearly 1099 thresholds.',
    summaryHe: 'בדיקת רישום מס לפי מדינה, עסקאות חייבות ופטורות, טופסי W-9 ותקרות דיווח 1099.',
    stepsEn: ['Add state permits and EIN details in Settings -> Tax profiles.', 'Review state return summaries and customer exemption certificates in Reports.', 'Open Vendor 1099 Readiness and US Quarter Journey before locking the quarter.'],
    stepsHe: ['הגדירו רישומי מס מדינתיים ו-EIN בהגדרות פרופילי מס.', 'בדקו סיכומי מס מכירות ותעודות פטור של לקוחות בדוחות.', 'פתחו דוח מוכנות 1099 ומסלול רבעון ארה״ב לפני סגירת הרבעון.'],
    limitNoteEn: 'Calculation preview only — confirm W-9s and state local rates before external filing.',
    limitNoteHe: 'תצוגת חישוב מקדימה בלבד — יש לאמת נתוני W-9 ושיעורי מס מקומיים לפני דיווח.',
  },
  {
    id: 'howto-15-month-end-close-reopen',
    screenId: 'month-end-close',
    target: { tab: 'month-end-close' },
    category: 'Controls',
    titleEn: 'Close a month with workpapers or reopen with audit reason',
    titleHe: 'סגירת חודש עם ניירות עבודה ופתיחה מחדש מתועדת',
    summaryEn: 'Attach account workpapers, compare prior periods, seal the lock date, and log any reopen reason.',
    summaryHe: 'צירוף ניירות עבודה לחשבונות, השוואה לתקופה קודמת, נעילת תאריך ותיעוד פתיחה מחדש.',
    stepsEn: ['Open Month-End Close, review variance flags against last month, and attach account workpapers.', 'Set the close date so backdated postings into sealed months are refused.', 'If an adjustment requires reopening, provide an explicit audit reason that stays in the Audit Trail.'],
    stepsHe: ['פתחו סגירת חודש, בדקו חריגות מול חודש קודם וצרפו ניירות עבודה.', 'הגדירו תאריך נעילה כך שרישום רטרואקטיבי ייחסם.', 'במידת הצורך בפתיחה מחדש, הזינו נימוק מלא המתועד ביומן הביקורת.'],
  },
  {
    id: 'howto-16-backup-restore',
    screenId: 'settings',
    target: { tab: 'settings', sub: 'export' },
    category: 'Controls',
    titleEn: 'Export and verify a full JSON backup before changes',
    titleHe: 'ייצוא ואימות גיבוי JSON מלא לפני שינויים',
    summaryEn: 'Download a SHA-256 checksummed snapshot of accounts, entries, invoices, and settings.',
    summaryHe: 'הורדת גיבוי של החשבונות, פקודות היומן וההגדרות עם סכום ביקורת SHA-256.',
    stepsEn: ['Go to Settings -> Backup & Export and click Export JSON Backup.', 'Keep the dated JSON backup before bulk imports or structural account edits.', 'To restore as a workspace owner, choose the full JSON or ZIP, review the workspace and file, then confirm replacement.'],
    stepsHe: ['עברו להגדרות -> גיבוי וייצוא ולחצו על ייצוא גיבוי JSON.', 'שמרו את הגיבוי המתוארך לפני ייבוא נתונים רחב או שינויי מבנה.', 'לשחזור כבעלי סביבת העבודה, בחרו גיבוי JSON או ZIP מלא, בדקו את סביבת העבודה ואת הקובץ ואשרו את החלפת הרשומות.'],
    limitNoteEn: 'A partial browser copy cannot be restored. Attached file contents are not included.',
    limitNoteHe: 'לא ניתן לשחזר עותק חלקי מהדפדפן. הגיבוי אינו כולל את תוכן הקבצים המצורפים.',
  },
  {
    id: 'howto-17-group-consolidation',
    screenId: 'reports',
    target: { tab: 'reports', sub: 'group-summary' },
    category: 'Reports',
    titleEn: 'Consolidate multiple books in Group Summary and export CSV',
    titleHe: 'איחוד מספר מערכות ספרים בדוח קבוצה וייצוא ל-CSV',
    summaryEn: 'View subsidiary books side by side, translate currencies, eliminate intercompany balances, and download CSV.',
    summaryHe: 'הצגת חברות הקבוצה זו לצד זו, תרגום מטבעות, ביטול יתרות פנימיות וייצוא ל-CSV.',
    stepsEn: ['Create a group of books in Settings -> Groups of books and set ownership percentages.', 'Open Reports -> Group Summary, enter or fill period FX rates if currencies differ, and inspect eliminations.', 'Click Export CSV to download member figures, group totals, and eliminated lines matching the screen.'],
    stepsHe: ['הגדירו קבוצת ספרים תחת הגדרות -> קבוצות חברות ואחוזי החזקה.', 'פתחו דוחות -> סיכום קבוצה, הזינו שערי חליפין במידת הצורך ובדקו ביטולים פנימיים.', 'לחצו על ייצוא CSV להורדת הנתונים המדויקים המוצגים על המסך.'],
  },
  {
    id: 'howto-18-inline-edit-shortcuts-pins',
    screenId: 'settings',
    target: { tab: 'settings', sub: 'shortcuts' },
    category: 'Productivity',
    titleEn: 'Edit fields in place, pin pages, and use keyboard shortcuts',
    titleHe: 'עריכה ישירה במקום, נעיצת מסכים וקיצורי מקלדת',
    summaryEn: 'Save edits with Enter, cancel with Esc, pin frequent screens to Alt+1..9, and press ? for all shortcuts.',
    summaryHe: 'שמירה ב-Enter, ביטול ב-Esc, נעיצת דפים נפוצים ל-Alt+1..9 ולחיצה על ? לכל הקיצורים.',
    stepsEn: ['Click any editable text field on lists to update it directly; press Enter to save or Esc to cancel.', 'Press Alt+P to pin the current page or configure custom speed dials in Settings -> Shortcuts.', 'Press ? anywhere outside text fields to inspect global and screen-specific shortcuts.'],
    stepsHe: ['לחצו על שדה טקסט ברשימה לעריכה במקום; Enter לשמירה או Esc לביטול.', 'לחצו Alt+P לנעיצת המסך הנוכחי או הגדירו חיוג מהיר בהגדרות -> קיצורים.', 'לחצו על ? בכל מסך להצגת רשימת קיצורי המקלדת המלאה.'],
  },
  {
    id: 'howto-19-print-light-report-packs',
    screenId: 'reports',
    target: { tab: 'reports' },
    category: 'Reports',
    titleEn: 'Print clean light-mode PDFs and client report packs',
    titleHe: 'הדפסת דוחות וחבילות PDF על רקע בהיר גם במצב כהה',
    summaryEn: 'Generate numbered multi-report client packs that always print crisp dark ink on white paper.',
    summaryHe: 'הפקת חבילת דוחות ממוספרת להדפסה או PDF הנדפסת תמיד על רקע לבן וברור.',
    stepsEn: ['Open Reports and choose Report Pack to bundle Cover Page, P&L, Balance Sheet, and Aging reports.', 'Use Print / Save as PDF — dark theme is automatically overridden to crisp white paper in print media.', 'Save custom column templates for recurring monthly CSV exports.'],
    stepsHe: ['פתחו דוחות ובחרו בחבילת דוחות לאיחוד שער, רווח והפסד, מאזן וגיול חובות.', 'הדפיסו או שמרו ל-PDF — ערכת הנושא הכהה מוחלפת אוטומטית לרקע לבן ודיו כהה בהדפסה.', 'שמרו תבניות עמודות קבועות לייצוא CSV חודשי חוזר.'],
  },
  {
    id: 'howto-20-demo-books-and-reset',
    screenId: 'help',
    target: { tab: 'help' },
    category: 'Onboarding',
    titleEn: 'Try Israel or US sample books and reset demo data safely',
    titleHe: 'התנסות בחברת דמו (ישראל או ארה״ב) ואיפוס נתוני בדיקה',
    summaryEn: 'Explore a full year of synthetic ILS or USD bookkeeping in guest mode without touching real workspaces.',
    summaryHe: 'טעינת שנת פעילות מלאה בש״ח או בדולר במצב אורח מבלי לגעת בספרים אמיתיים.',
    stepsEn: ['Open Help & Guide -> First month & demo while browsing as an unsigned guest.', 'Switch between the Israel (ILS, EN/HE) and United States (USD) synthetic 2025 companies.', 'Click Reset to starter demo or Clear to empty books anytime during testing.'],
    stepsHe: ['פתחו עזרה ומדריכים -> חודש ראשון ודמו במצב אורח ללא התחברות.', 'עברו בין חברת הדמו הישראלית (ש״ח, עברית/אנגלית) לחברת הדמו האמריקאית (דולר).', 'לחצו על איפוס לדמו התחלתי או ניקוי מלא בכל שלב במהלך הבדיקות.'],
  },
  {
    id: 'howto-21-flo-can-cannot',
    screenId: 'copilot',
    target: { tab: 'copilot' },
    category: 'Assistant',
    titleEn: 'What Flo can and cannot do',
    titleHe: 'מה פלו יכולה ומה לא',
    summaryEn: 'Flo reads your books and drafts changes in a sandbox you review; it never posts by itself.',
    summaryHe: 'פלו קוראת את הספרים ומכינה טיוטות בשטח חול שאתם בודקים; היא אינה מבצעת רישומים בעצמה.',
    stepsEn: [
      'Flo can answer questions from your books (balances, totals, an invoice by number) and draft invoices, bills, journal entries and other documents.',
      'Drafts open in a sandbox you review. Nothing changes your books until you accept a step. You can reject any step before accepting it; after accepting, most steps can be undone, but some (such as changes to the chart of accounts) cannot and must be corrected by hand.',
      'Flo cannot post by itself, cannot see form values you did not share, and does not read employee records or payroll. Money maths and posting stay on the server.',
      'Flo does not send email or payments on its own and cannot change tax rules. It can propose chart-of-accounts changes as draft steps, which change your books only if you accept them. Check every answer before you act on it.',
    ],
    stepsHe: [
      'פלו יכולה לענות על שאלות מהספרים (יתרות, סכומים, חשבונית לפי מספר) ולהכין טיוטות של חשבוניות, חשבונות ספק, רשומות יומן ומסמכים אחרים.',
      'הטיוטות נפתחות בשטח חול שאתם בודקים. דבר אינו משתנה בספרים עד שתאשרו צעד. אפשר לדחות כל צעד לפני שמאשרים אותו; אחרי האישור את רוב הצעדים אפשר לבטל, אבל חלקם (כמו שינויים בתבנית החשבונות) אי אפשר, ויש לתקן אותם ידנית.',
      'פלו אינה יכולה לבצע רישום בעצמה, אינה רואה ערכים מטפסים שלא שיתפתם, ואינה קוראת רשומות עובדים או שכר. חישובי הכסף והרישום נשארים בשרת.',
      'פלו אינה שולחת דואר או תשלומים בעצמה ואינה משנה כללי מס. היא יכולה להציע שינויים בתבנית החשבונות כצעדי טיוטה, שמשנים את הספרים רק אם תאשרו אותם. בדקו כל תשובה לפני שפועלים לפיה.',
      ],
    },
    {
    id: 'howto-22-approving-bills',
    screenId: 'purchases',
    target: { tab: 'purchases' },
    category: 'Purchases',
    titleEn: 'Approve a bill held for approval',
    titleHe: 'אישור חשבונית ספק שממתינה לאישור',
    summaryEn: 'Who approves a bill over the limit, the second-person rule, where the limit is set, and why a held bill cannot be paid yet.',
    summaryHe: 'מי מאשר חשבונית מעל הסכום, כלל שני האנשים, היכן משנים את הסכום ומדוע חשבונית מוחזקת עדיין לא משולמת.',
    stepsEn: [
      'A bill over the limit in Settings -> Emails & Reminders (Bills over) is held as "pending": open it and the record page says who asked and when. Only an owner or an accountant (or someone approving in their place) can approve or reject it.',
      'Nobody approves a bill they entered: a different owner or accountant decides it, unless they are the only approver in the workspace — then they may approve their own and the record says "approved their own: only approver".',
      'A held bill cannot be paid — the payment is refused until a decision is recorded. To change the limit, an owner opens Settings -> Emails & Reminders and edits the "Bills over" amount; leaving it empty means the default limit.',
    ],
    stepsHe: [
      'חשבונית ספק מעל הסכום (הגדרות ← מיילים ותזכורות, "חשבונות ספק מעל") מוחזקת כ"ממתינה": כרטיס החשבונית מציג מי ביקש ומתי. רק בעל עסק או רואה חשבון (או מי שמאשר במקומם) יכולים לאשר או לדחות.',
      'איש לא מאשר חשבונית שהוא עצמו הזין: בעל עסק או רואה חשבון אחר מחליטים, אלא אם הם המאשרים היחידים בספרים — אז הם רשאים לאשר את שלהם והרשומה מציגה "אישר את שלו: המאשר היחיד".',
      'חשבונית מוחזקת לא ניתן לשלם — התשלום נדחה עד לרישום ההחלטה. לשינוי הסכום, בעל העסק פותח הגדרות ← מיילים ותזכורות ועורך את סכום "חשבונות ספק מעל"; ריק משמעו ברירת המחדל.',
    ],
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
  Onboarding: "צעדים ראשונים",
  Sales: "מכירות",
  Purchases: "רכש",
  Banking: "בנק",
  Reports: "דוחות",
  "Tax Calculation": "חישוב מס",
  Controls: "בקרות",
  Productivity: "פרודוקטיביות",
  Assistant: "עוזר",
};

export function howToCategoryLabel(category: string, language: "en" | "he"): string {
  return language === "he" ? HOW_TO_CATEGORY_HE[category] || category : category;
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
      article.summaryEn,
      article.summaryHe,
      article.category,
      article.screenId,
      article.limitNoteEn || '',
      article.limitNoteHe || '',
      ...article.stepsEn,
      ...article.stepsHe,
    ]
      .join(' ')
      .toLocaleLowerCase();
    return haystack.includes(normalized);
  });
}
