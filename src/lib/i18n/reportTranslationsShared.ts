import { translateFromBundle, type ScreenStringEntry, type ScreenTranslationBundle, type SupportedUiLanguage } from './screenTranslations';

/**
 * D-62: the report strings that widgets outside the report screens show: the tax-capability notice in every
 * page's frame, the tax-code suggestions in the invoice and bill forms, and the table controls
 * (ReportTableScroll, export templates) that Sales and Purchases use for their lists, and the chart frame
 * (chart or table, legend) that the dashboard's charts use, and the forensic auditor on the Insights screen. They are kept here,
 * apart from the thousands of other report strings, so those screens download only these. The Reports
 * table (`REPORTS_TRANSLATION_BUNDLE`) still starts with them, so report screens read them as before.
 * `report-strings-split.test.ts` checks that every key those widgets use is here, in both languages.
 */
export const SHARED_REPORT_STRINGS: ScreenStringEntry[] = [
  { key: 'r.a-deviation-in-digit-frequency-marks-potential-a', en: 'A deviation in digit frequency marks potential administrative processing issues.', he: 'סטייה בתדירות הספרות מסמנת בעיות אפשריות בעיבוד.' },
  { key: 'r.actual-0', en: 'Actual: {0}%', he: 'בפועל: {0}%' },
  { key: 'r.analyzing-ledger', en: 'Analyzing Ledger...', he: 'מנתח את הספר...' },
  { key: 'r.cap.badge.calc', en: 'Calculation only', he: 'חישוב בלבד' },
  { key: 'r.cap.badge.filing', en: 'Filing-ready', he: 'מוכן להגשה' },
  { key: 'r.cap.badge.reviewed', en: 'Reviewed by an accountant', he: 'נבדק בידי רואה חשבון' },
  { key: 'r.cap.declared-facts', en: 'Outcomes depend on {declared} declared tax-profile fact(s) ({verified} verified); verify registrations and places before relying on them.', he: 'התוצאות מבוססות על {declared} עובדות מוצהרות בפרופילי המס ({verified} מאומתות); אמתו את הרישומים והמיקומים לפני ההסתמכות עליהן.' },
  { key: 'r.cap.open-tax-profiles', en: 'Open Tax profiles', he: 'פתיחת פרופילי מס' },
  { key: 'r.cap.summary.calc', en: 'Check these figures with an accountant before filing with a tax authority.', he: 'יש לבדוק את הסכומים מול רואה חשבון לפני הגשה לרשות המס.' },
  { key: 'r.cap.summary.filing', en: 'Validated against the authority format for this period.', he: 'אומת מול מבנה הדיווח של רשות המס לתקופה זו.' },
  { key: 'r.cap.summary.reviewed', en: 'Reviewed by an accountant — confirm no entries changed since review before filing.', he: 'נבדק בידי רואה חשבון — ודאו שלא בוצעו שינויים מאז הבדיקה לפני ההגשה.' },
  { key: 'r.chart-data-caption', en: '{title} data', he: 'נתוני {title}' },
  { key: 'r.chart-legend', en: '{title} legend', he: 'מקרא: {title}' },
  { key: 'r.chart-no-visible-data', en: 'No visible data. Show a series or reset the date range.', he: 'אין נתונים להצגה. יש לבחור סדרה או לאפס את טווח התאריכים.' },
  { key: 'r.chart-toggle', en: 'Chart', he: 'תרשים' },
  { key: 'r.column-number', en: 'Column {number}', he: 'עמודה {number}' },
  { key: 'r.columns', en: 'Columns', he: 'עמודות' },
  { key: 'r.columns-hidden', en: 'Columns ({count} hidden)', he: 'עמודות (מוסתרות: {count})' },
  { key: 'r.columns-to-show', en: 'Columns to show', he: 'עמודות להצגה' },
  { key: 'r.confidence-score', en: 'Confidence Score', he: 'ציון ביטחון' },
  { key: 'r.date-2', en: 'Date', he: 'תאריך' },
  { key: 'r.digit-distribution-curve-1-9', en: 'Digit Distribution Curve (1-9)', he: 'עקומת התפלגות הספרות (1–9)' },
  { key: 'r.displayed-csv-help', en: 'CSV includes these displayed rows and columns as shown, including localized text. Use the report’s financial export for plain numeric amounts.', he: 'קובץ ה־CSV כולל את השורות והעמודות כפי שהן מוצגות, בשפת התצוגה. לקבלת סכומים כמספרים בלבד, השתמשו בייצוא הכספי של הדוח.' },
  { key: 'r.distance', en: 'DISTANCE:', he: 'מרחק:' },
  { key: 'r.divergence-index', en: 'Divergence Index', he: 'מדד הסטייה' },
  { key: 'r.empty-table', en: 'Nothing to show in this table yet', he: 'אין עדיין נתונים להצגה בטבלה' },
  { key: 'r.empty-table-help', en: 'Check the selected period, search and filters. If the books are new, save the source invoice, bill, payment or journal first; the report reads saved records and does not invent rows.', he: 'בדקו את התקופה, החיפוש והמסננים. אם הספרים חדשים, שמרו תחילה חשבונית, חשבון ספק, תשלום או פקודת יומן. הדוח מציג רק רשומות שנשמרו.' },
  { key: 'r.execute-full-forensic-scan', en: 'Execute Full Forensic Scan', he: 'הרצת סריקת חקירה מלאה' },
  { key: 'r.expected-0', en: 'Expected: {0}%', he: 'צפוי: {0}%' },
  { key: 'r.export-displayed', en: 'Export displayed rows CSV', he: 'ייצוא השורות המוצגות ל־CSV' },
  { key: 'r.export-templates', en: 'Export templates', he: 'תבניות ייצוא' },
  { key: 'r.forensic-protocol', en: 'Forensic Protocol', he: 'פרוטוקול חקירה' },
  { key: 'r.irregularly', en: 'irregularly', he: 'באופן חריג' },
  { key: 'r.ledger', en: 'Ledger', he: 'ספר' },
  { key: 'r.logarithmic-digits-divergence-filter-benford-v2', en: 'Logarithmic Digits Divergence Filter (Benford v2.1)', he: 'מסנן סטיית ספרות לוגריתמי (בנפורד v2.1)' },
  { key: 'r.logarithmic-expected', en: 'Logarithmic Expected', he: 'צפוי לוגריתמי' },
  { key: 'r.move-earlier', en: 'Move {name} earlier', he: 'הקדמת העמודה {name}' },
  { key: 'r.move-later', en: 'Move {name} later', he: 'דחיית העמודה {name}' },
  { key: 'r.no-templates', en: 'No saved templates yet.', he: 'עדיין אין תבניות שמורות.' },
  { key: 'r.nominally', en: 'nominally', he: 'כצפוי' },
  { key: 'r.p-val', en: 'p-Val', he: 'ערך p' },
  { key: 'r.please-try-again-0', en: 'Please try again. ({0})', he: 'נסו שוב. ({0})' },
  { key: 'r.record', en: 'Record', he: 'רשומה' },
  { key: 'r.remove-template', en: 'Remove template {name}', he: 'הסרת התבנית {name}' },
  { key: 'r.save-template', en: 'Save these columns as…', he: 'שמירת העמודות בתבנית בשם…' },
  { key: 'r.scroll-left', en: 'Scroll table left', he: 'גלילה שמאלה בטבלה' },
  { key: 'r.scroll-region', en: 'Scrollable report table', he: 'טבלת דוח ניתנת לגלילה' },
  { key: 'r.scroll-right', en: 'Scroll table right', he: 'גלילה ימינה בטבלה' },
  { key: 'r.table', en: 'Table', he: 'טבלה' },
  { key: 'r.target-audit-recommendations', en: 'Target Audit Recommendations', he: 'המלצות לביקורת' },
  { key: 'r.template-changed', en: 'Columns have changed; this template cannot be applied here.', he: 'העמודות השתנו. אי אפשר להשתמש כאן בתבנית הזו.' },
  { key: 'r.template-duplicate', en: 'That name already exists. Choose another name or remove the old template first.', he: 'השם כבר קיים. בחרו שם אחר או הסירו תחילה את התבנית הישנה.' },
  { key: 'r.template-help', en: 'Named column choices for {report}, saved for you in this workspace on this device. Use a template, then export CSV. Dates, filters and report data are not stored.', he: 'העמודות שבחרתם עבור {report} נשמרות עבורכם בסביבת העבודה הזו במכשיר הזה. בחרו תבנית ואז ייצאו ל־CSV. תאריכים, מסננים ונתוני הדוח אינם נשמרים בתבנית.' },
  { key: 'r.template-limit', en: 'Up to {count} templates per report. Remove one first.', he: 'אפשר לשמור עד {count} תבניות לדוח. הסירו תחילה תבנית אחת.' },
  { key: 'r.template-name', en: 'Template name', he: 'שם התבנית' },
  { key: 'r.template-name-length', en: 'Enter a template name of 1–80 characters.', he: 'הזינו שם תבנית באורך של 1–80 תווים.' },
  { key: 'r.template-remove', en: 'Remove', he: 'הסרה' },
  { key: 'r.template-saved', en: 'Saved {name}', he: 'התבנית {name} נשמרה' },
  { key: 'r.template-storage', en: 'Browser storage is unavailable. Template changes last until this screen reloads.', he: 'אחסון הדפדפן אינו זמין. השינויים בתבניות יישמרו רק עד לטעינה מחדש של המסך.' },
  { key: 'r.template-use', en: 'Use', he: 'שימוש' },
  { key: 'r.template-used', en: 'Using {name}', he: 'התבנית {name} בשימוש' },
  { key: 'r.the-statistical-distribution-aligns', en: 'The statistical distribution aligns', he: 'ההתפלגות הסטטיסטית תואמת' },
  { key: 'r.these-scans', en: 'these scans', he: 'הסריקות האלה' },
  { key: 'r.tsp.accept', en: 'Accept {name}', he: 'אישור {name}' },
  { key: 'r.tsp.aria', en: 'Tax code suggestion', he: 'הצעת קוד מס' },
  { key: 'r.tsp.body', en: 'learned from documents that used it for {why}: {howOften}', he: 'נלמד ממסמכים שנעשה בהם שימוש ל-{why}: {howOften}' },
  { key: 'r.tsp.how.many', en: '{share}% of {n} matching documents', he: '{share}% מתוך {n} מסמכים תואמים' },
  { key: 'r.tsp.how.one', en: '{share}% of {n} matching document', he: '{share}% מתוך {n} מסמך תואם' },
  { key: 'r.tsp.title', en: 'Suggested tax code', he: 'קוד מס מוצע' },
  { key: 'r.tsp.unusual', en: 'The chosen code differs from what {why} usually get.', he: 'הקוד הנבחר שונה מהקוד שבו משתמשים בדרך כלל עבור {why}.' },
  { key: 'r.tsp.using', en: 'Using {name}', he: 'כבר משתמשים ב-{name}' },
  { key: 'r.tsp.why.contact', en: 'the same customer or vendor', he: 'אותו לקוח או ספק' },
  { key: 'r.tsp.why.contact-item', en: 'the same customer or vendor and item', he: 'אותו לקוח או ספק ופריט' },
  { key: 'r.tsp.why.contact-item-entity', en: 'the same customer or vendor, item and entity', he: 'אותו לקוח או ספק, פריט וישות' },
  { key: 'r.tsp.why.entity', en: 'the same entity', he: 'אותה ישות' },
  { key: 'r.tsp.why.item', en: 'the same item', he: 'אותו פריט' },
  { key: 'r.use-template', en: 'Use template {name}', he: 'שימוש בתבנית {name}' },
  { key: 'r.with-logarithmic-scales', en: 'with logarithmic scales.', he: 'לסקאלה הלוגריתמית.' },
  { key: 'r.your-full-transactional-integrity-audit-trail-ha', en: 'Your full transactional integrity audit trail has been generated and exported.', he: 'יומן הביקורת המלא לשלמות התנועות נוצר ויוצא.' },
];

const SHARED_REPORT_BUNDLE: ScreenTranslationBundle = {
  screenId: 'reports',
  screenNameEn: 'Reports',
  screenNameHe: 'דוחות כספיים',
  strings: SHARED_REPORT_STRINGS,
};

/** One of the shared report strings, in the person's language (same rules as `translateReportString`). */
export function translateSharedReportString(key: string, language: SupportedUiLanguage, fallback?: string): string {
  return translateFromBundle(SHARED_REPORT_BUNDLE, key, language, fallback);
}
