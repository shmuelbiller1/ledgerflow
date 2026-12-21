export type SupportedUiLanguage = 'en' | 'he';

export type TranslatedScreenId =
  | 'overview'
  | 'transactions'
  | 'sales'
  | 'purchases'
  | 'banking'
  | 'reconciliation'
  | 'reports'
  | 'planning'
  | 'forensics'
  | 'settings'
  | 'help'
  | 'support';

/**
 * D-62: the screens whose strings live in this small table. The report strings (thousands of rows) are in
 * `reportTranslations.ts` and are read with `translateReportString`, so a screen that needs a few words of
 * its own no longer downloads every report's strings. `src/tests/helpers/allScreenTranslations.ts` joins both for the
 * coverage audit.
 */
export type MainTranslatedScreenId = Exclude<TranslatedScreenId, 'reports'>;

export interface ScreenStringEntry {
  key: string;
  en: string;
  he: string;
}

export interface ScreenTranslationBundle {
  screenId: TranslatedScreenId;
  screenNameEn: string;
  screenNameHe: string;
  strings: readonly ScreenStringEntry[];
}

/**
 * G-6: Structured English/Hebrew translation table across the main screens without altering default English behavior.
 * G-22: Inspected by `auditScreenTranslations` to list coverage and any missing target translations per screen.
 * D-62: every screen but Reports; `SCREEN_TRANSLATION_TABLE` in `src/tests/helpers/allScreenTranslations.ts` has all 12.
 */
export const MAIN_SCREEN_TRANSLATIONS: readonly ScreenTranslationBundle[] = [
  {
    screenId: 'overview',
    screenNameEn: 'Overview',
    screenNameHe: 'סקירה כללית',
    strings: [
      { key: 'title.owner', en: 'Dashboard', he: 'לוח בקרה' },
      { key: 'title.accountant', en: 'Dashboard', he: 'לוח בקרה' },
      { key: 'lens.owner', en: 'Owner Lens', he: 'תצוגת בעלים' },
      { key: 'lens.accountant', en: 'Accountant Lens', he: 'תצוגת רו״ח' },
      { key: 'action.addEntry', en: 'Add Entry', he: 'הוספת פקודה' },
      { key: 'checklist.title', en: 'Workspace Setup Checklist', he: 'רשימת הקמה למערכת' },
    ],
  },
  {
    screenId: 'transactions',
    screenNameEn: 'Transactions',
    screenNameHe: 'תנועות יומן',
    strings: [
      { key: 'title', en: 'Journal Entries', he: 'פקודות יומן' },
      { key: 'col.date', en: 'Date', he: 'תאריך' },
      { key: 'col.description', en: 'Description', he: 'תיאור' },
      { key: 'col.account', en: 'Account', he: 'חשבון' },
      { key: 'col.amount', en: 'Amount', he: 'סכום' },
      { key: 'status.balanced', en: 'Double-Entry Balanced', he: 'רישום כפול מאוזן' },
    ],
  },
  {
    screenId: 'sales',
    screenNameEn: 'Sales',
    screenNameHe: 'מכירות',
    strings: [
      { key: 'title', en: 'Sales', he: 'מכירות' },
      { key: 'description', en: 'Invoices you send and the money customers owe you.', he: 'חשבוניות ששלחת והכספים שהלקוחות חייבים לך.' },
      { key: 'tab.invoices', en: 'Invoices', he: 'חשבוניות' },
      { key: 'tab.estimates', en: 'Estimates', he: 'הצעות מחיר' },
      { key: 'tab.customers', en: 'Customers', he: 'לקוחות' },
      { key: 'action.addInvoice', en: 'Add Invoice', he: 'הוספת חשבונית' },
      { key: 'action.addCustomer', en: 'Add Customer', he: 'הוספת לקוח' },
      { key: 'action.saleReceipt', en: 'Sale receipt', he: 'קבלה על מכירה' },
      { key: 'action.openingInvoices', en: 'Opening invoices', he: 'חשבוניות פתיחה' },
      { key: 'summary.overdue', en: 'Overdue', he: 'באיחור' },
      { key: 'summary.pastDue', en: 'Past the due date', he: 'עבר מועד התשלום' },
      { key: 'summary.dueSoon', en: 'Due in the next 30 days', he: 'לתשלום ב־30 הימים הקרובים' },
      { key: 'summary.notDue', en: 'Not yet due', he: 'טרם הגיע מועד התשלום' },
      { key: 'summary.totalOwed', en: 'Total owed to you', he: 'סך החוב כלפיך' },
      { key: 'summary.unpaid', en: 'Unpaid invoices, all customers', he: 'חשבוניות שלא שולמו, מכל הלקוחות' },
      { key: 'table.selection', en: 'Selection', he: 'בחירה' },
      { key: 'table.number', en: 'Number', he: 'מספר' },
      { key: 'table.customer', en: 'Customer', he: 'לקוח' },
      { key: 'table.date', en: 'Date', he: 'תאריך' },
      { key: 'table.due', en: 'Due', he: 'לתשלום עד' },
      { key: 'table.amount', en: 'Amount', he: 'סכום' },
      { key: 'table.state', en: 'State', he: 'מצב' },
      { key: 'table.actions', en: 'Actions', he: 'פעולות' },
      { key: 'common.of', en: 'of', he: 'מתוך' },
      { key: 'status.refreshing', en: 'Refreshing this screen…', he: 'מרענן את המסך…' },
      { key: 'freeDraft.notice', en: 'You have an invoice from the free invoice maker. Open it in these books without typing it again.', he: 'יש לך חשבונית מיוצר החשבוניות החינמי. פתחו אותה בספרים האלה בלי להקליד אותה שוב.' },
      { key: 'freeDraft.open', en: 'Open the free invoice in these books', he: 'פתח את החשבונית החינמית בספרים האלה' },
      { key: 'status.daysLeft', en: 'T-Days Left', he: 'ימים עד לתשלום' },
      { key: 'status.receipt', en: 'Receipt', he: 'קבלה' },
      { key: 'status.writtenOff', en: 'written off', he: 'נמחק כחוב אבוד' },
      { key: 'status.openedByCustomer', en: 'Opened by the customer', he: 'נפתח על ידי הלקוח' },
      { key: 'status.costNotRecorded', en: 'Cost not recorded', he: 'העלות לא נרשמה' },
      { key: 'help.costNotRecorded', en: 'The cost of the items sold was not recorded: add an Inventory and a Cost of Goods Sold account, then retry.', he: 'עלות הפריטים שנמכרו לא נרשמה: הוסיפו חשבון מלאי וחשבון עלות מכר, ואז נסו שוב.' },
      { key: 'action.retry', en: 'Retry', he: 'ניסיון חוזר' },
      { key: 'action.applyDeposit', en: 'Apply deposit', he: 'החלת מקדמה' },
      { key: 'title.createCreditNote', en: 'Create draft credit note from this invoice', he: 'יצירת טיוטת הודעת זיכוי מחשבונית זו' },
      { key: 'action.undoSpread', en: 'Undo spread', he: 'ביטול פריסת ההכנסה' },
      { key: 'action.spread', en: 'Spread', he: 'פריסת הכנסה' },
      { key: 'action.showMoreInvoices', en: 'Show more invoices', he: 'הצגת חשבוניות נוספות' },
      { key: 'action.remindersOff', en: 'No reminders', he: 'תזכורות כבויות' },
      { key: 'action.remindersOn', en: 'Reminders on', he: 'תזכורות פעילות' },
      { key: 'table.selectAll', en: 'Select all invoices shown', he: 'בחירת כל החשבוניות המוצגות' },
      { key: 'customer.table.profile', en: 'Customer Profile', he: 'פרטי לקוח' },
      { key: 'customer.table.contact', en: 'Contact', he: 'פרטי קשר' },
      { key: 'customer.table.receivable', en: 'Net Receivable', he: 'יתרת לקוחות נטו' },
      { key: 'empty.noInvoices', en: 'No invoices yet', he: 'אין עדיין חשבוניות' },
      { key: 'empty.noInvoiceMatches', en: 'No invoices match your search', he: 'לא נמצאו חשבוניות התואמות לחיפוש' },
      { key: 'empty.tryAnotherSearch', en: 'Try another name or number.', he: 'נסו שם או מספר אחר.' },
      { key: 'empty.createFirstInvoice', en: 'Create your first invoice to bill a customer.', he: 'צרו חשבונית ראשונה כדי לחייב לקוח.' },
      { key: 'empty.createInvoice', en: 'Create invoice', he: 'יצירת חשבונית' },
      { key: 'empty.noCustomers', en: 'No customers yet', he: 'אין עדיין לקוחות' },
      { key: 'empty.noCustomerMatches', en: 'No customers match these filters', he: 'אין לקוחות התואמים למסננים האלה' },
      { key: 'empty.addCustomerFirst', en: 'Add a customer before creating their first invoice.', he: 'הוסיפו לקוח לפני יצירת החשבונית הראשונה שלו.' },
      { key: 'empty.changeCustomerFilters', en: 'Choose another tag or show archived customers.', he: 'בחרו תגית אחרת או הציגו לקוחות בארכיון.' },
      { key: 'empty.addFirstCustomer', en: 'Add first customer', he: 'הוספת לקוח ראשון' },
      { key: 'search.invoices', en: 'Search invoices by customer or number...', he: 'חיפוש חשבוניות לפי לקוח או מספר...' },
      { key: 'search.customers', en: 'Search customers by name or email...', he: 'חיפוש לקוחות לפי שם או אימייל...' },
      { key: 'action.exportCsv', en: 'Export CSV', he: 'ייצוא CSV' },
      { key: 'action.newInvoice', en: 'New Invoice', he: 'חשבונית חדשה' },
      { key: 'action.receivePayment', en: 'Receive Payment', he: 'קבלת תשלום' },
      { key: 'status.open', en: 'Open', he: 'פתוחה' },
      { key: 'status.draft', en: 'draft', he: 'טיוטה' },
      { key: 'status.sent', en: 'sent', he: 'נשלחה' },
      { key: 'status.pending', en: 'pending', he: 'ממתינה' },
      { key: 'status.overdue', en: 'overdue', he: 'באיחור' },
      { key: 'status.paid', en: 'paid', he: 'שולמה' },
      { key: 'status.void', en: 'void', he: 'בוטלה' },
      { key: 'status.written_off', en: 'written_off', he: 'נמחקה כחוב אבוד' },
      { key: 'status.rejected', en: 'rejected', he: 'נדחתה' },
      { key: 'status.cancelled', en: 'cancelled', he: 'בוטלה' },
    ],
  },
  {
    screenId: 'purchases',
    screenNameEn: 'Purchases',
    screenNameHe: 'רכש והוצאות',
    strings: [
      { key: 'title', en: 'Purchases & AP', he: 'רכש וספקים' },
      { key: 'action.newBill', en: 'Record New Bill', he: 'רישום חשבונית ספק' },
      { key: 'action.payVendor', en: 'Pay Vendor Bill', he: 'תשלום לספק' },
      { key: 'tab.vendors', en: 'Vendors', he: 'ספקים' },
      { key: 'tab.purchaseOrders', en: 'Purchase Orders', he: 'הזמנות רכש' },
      { key: 'action.paymentRun', en: 'Payment run', he: 'ריצת תשלומים' },
      { key: 'action.openingBills', en: 'Opening bills', he: 'חשבוניות פתיחה' },
      { key: 'action.exportCsv', en: 'Export CSV', he: 'ייצוא CSV' },
      { key: 'tab.bills', en: 'Bills', he: 'חשבוניות ספק' },
      { key: 'col.vendor', en: 'Vendor', he: 'ספק' },
      { key: 'col.billNumber', en: 'Bill #', he: 'מס׳ חשבונית' },
      { key: 'col.date', en: 'Date', he: 'תאריך' },
      { key: 'col.dueDate', en: 'Due Date', he: 'תאריך פירעון' },
      { key: 'col.status', en: 'Status', he: 'סטטוס' },
      { key: 'col.amount', en: 'Amount', he: 'סכום' },
      { key: 'col.actions', en: 'Actions', he: 'פעולות' },
      { key: 'label.expenseClaim', en: 'Expense claim', he: 'בקשת החזר הוצאות' },
      { key: 'status.waitingApproval', en: 'Waiting for approval', he: 'ממתינה לאישור' },
      { key: 'title.waitingApproval', en: 'Over the approval limit: an owner or an accountant decides it before it can be paid', he: 'מעל סכום האישור: בעל עסק או רואה חשבון מחליטים עליה לפני שאפשר לשלם' },
      { key: 'filter.waitingApproval', en: 'Waiting for approval only', he: 'רק ממתינות לאישור' },
      { key: 'inbox.heading', en: 'Bills waiting for your approval', he: 'חשבוניות ספק שממתינות לאישורך' },
      { key: 'inbox.empty', en: 'Nothing is waiting for approval. Bills over the approval limit appear here until someone decides them.', he: 'אין חשבוניות שממתינות לאישור. חשבוניות מעל סכום האישור יופיעו כאן עד שמישהו יחליט עליהן.' },
      { key: 'inbox.askedUnknown', en: 'not recorded', he: 'לא נרשם' },
      { key: 'inbox.you', en: 'you', he: 'את/ה' },
      { key: 'inbox.open', en: 'Open bill {n} to decide it', he: 'פתיחת חשבונית {n} להחלטה' },
      { key: 'inbox.askedBy', en: 'Asked by', he: 'ביקש/ה' },
      { key: 'vendorUploads.heading', en: 'Files sent by vendors', he: 'קבצים שספקים שלחו' },
      { key: 'vendorUploads.help', en: 'Accepting makes a draft bill with the file attached; nothing is posted until you fill it in. What the vendor typed is shown as they wrote it.', he: 'אישור יוצר טיוטת חשבונית ספק עם הקובץ מצורף; שום דבר לא נרשם עד שתמלאו אותה. מה שהספק הקליד מוצג כפי שכתב.' },
      { key: 'vendorUploads.loadFailed', en: 'The files vendors sent could not be loaded. Reload the page to try again.', he: 'לא ניתן היה לטעון את הקבצים שספקים שלחו. טענו מחדש את הדף כדי לנסות שוב.' },
      { key: 'vendorUploads.unknownVendor', en: 'Vendor no longer in this workspace', he: 'הספק כבר לא נמצא בסביבת העבודה הזו' },
      { key: 'vendorUploads.fileMissing', en: 'That file is no longer available.', he: 'הקובץ הזה כבר לא זמין.' },
      { key: 'vendorUploads.accepted', en: 'Draft bill made. Fill in the amount and post it like any bill.', he: 'נוצרה טיוטת חשבונית ספק. מלאו את הסכום ורשמו אותה כמו כל חשבונית.' },
      { key: 'vendorUploads.rejected', en: 'Rejected. The file is deleted in 30 days.', he: 'נדחה. הקובץ יימחק בעוד 30 יום.' },
      { key: 'vendorUploads.failed', en: 'That did not work. Reload and try again.', he: 'זה לא הצליח. טענו מחדש ונסו שוב.' },
      { key: 'vendorUploads.invoiceNumber', en: 'Their number', he: 'המספר שלהם' },
      { key: 'vendorUploads.amountText', en: 'Amount they wrote', he: 'הסכום שכתבו' },
      { key: 'vendorUploads.download', en: 'Download', he: 'הורדה' },
      { key: 'vendorUploads.accept', en: 'Accept as draft bill', he: 'אישור כטיוטת חשבונית ספק' },
      { key: 'vendorUploads.reject', en: 'Reject', he: 'דחייה' },
      { key: 'vendorUploads.reason', en: 'Why is it rejected?', he: 'למה הוא נדחה?' },
      { key: 'vendorUploads.confirmReject', en: 'Reject', he: 'דחייה' },
      { key: 'vendorUploads.cancel', en: 'Cancel', he: 'ביטול' },
      { key: 'action.undoSpread', en: 'Undo spread', he: 'ביטול פריסה' },
      { key: 'action.spread', en: 'Spread', he: 'פריסה' },
      { key: 'action.pay', en: 'Pay', he: 'תשלום' },
      { key: 'action.void', en: 'Void', he: 'ביטול' },
      { key: 'col.vendorName', en: 'Vendor Name', he: 'שם הספק' },
      { key: 'col.category', en: 'Category', he: 'קטגוריה' },
      { key: 'col.email', en: 'Email', he: 'דוא״ל' },
      { key: 'col.phone', en: 'Phone', he: 'טלפון' },
      { key: 'col.outstanding', en: 'Outstanding balance', he: 'יתרה פתוחה' },
      { key: 'list.showMore', en: 'Show more bills', he: 'הצגת חשבוניות נוספות' },
      { key: 'list.of', en: 'of', he: 'מתוך' },
      { key: 'label.rejected', en: 'rejected', he: 'נדחתה' },
      { key: 'aria.selectAll', en: 'Select all bills shown', he: 'בחירת כל החשבוניות המוצגות' },
      { key: 'aria.selectBill', en: 'Select bill {n}', he: 'בחירת חשבונית {n}' },
      { key: 'aria.pdf', en: 'PDF of bill {n}', he: 'PDF של חשבונית {n}' },
      { key: 'aria.edit', en: 'Edit bill {n}', he: 'עריכת חשבונית {n}' },
      { key: 'aria.openBill', en: 'Open bill {n}', he: 'פתיחת חשבונית {n}' },
      { key: 'aria.undoSpread', en: 'Undo the spread of bill {n}', he: 'ביטול פריסה של חשבונית {n}' },
      { key: 'aria.spread', en: 'Spread bill {n} over months', he: 'פריסה של חשבונית {n} על פני חודשים' },
      { key: 'aria.deleteDraft', en: 'Delete draft bill {n}', he: 'מחיקת טיוטת חשבונית {n}' },
      { key: 'fallback.unknownVendor', en: 'Unknown Vendor', he: 'ספק לא ידוע' },
      { key: 'label.billNumberFrom', en: 'Number of bill from {vendor}', he: 'מספר החשבונית מ{vendor}' },
      { key: 'action.recordFirstBill', en: 'Record first bill', he: 'רישום החשבונית הראשונה' },
      { key: 'action.addFirstVendor', en: 'Add first vendor', he: 'הוספת הספק הראשון' },
      { key: 'fallback.vendor', en: 'vendor', he: 'ספק' },
      { key: 'status.unpaid', en: 'Unpaid', he: 'לא שולם' },
      { key: 'title.preview', en: 'Preview / download PDF', he: 'תצוגה / הורדת PDF' },
      { key: 'title.edit', en: 'Edit bill', he: 'עריכת החשבונית' },
      { key: 'title.spread', en: 'A prepaid expense: spread the cost over the months it covers', he: 'הוצאה מראש: פריסת העלות על פני החודשים שהיא מכסה' },
      { key: 'title.deleteDraft', en: 'Delete draft', he: 'מחיקת הטיוטה' },
      { key: 'label.nameOf', en: 'Name of', he: 'השם של' },
      { key: 'label.categoryOf', en: 'Category of', he: 'הקטגוריה של' },
      { key: 'fallback.standard', en: 'Standard', he: 'רגיל' },
      { key: 'label.emailOf', en: 'Email of', he: 'האימייל של' },
      { key: 'placeholder.email', en: 'Add email', he: 'הוספת אימייל' },
      { key: 'label.phoneOf', en: 'Phone of', he: 'הטלפון של' },
      { key: 'placeholder.phone', en: 'Add phone', he: 'הוספת טלפון' },
      { key: 'what.screen', en: 'this screen', he: 'המסך הזה' },
      { key: 'page.title', en: 'Purchases & AP', he: 'רכש וספקים' },
      { key: 'page.description', en: 'Bills from vendors, the vendors themselves and what you owe them.', he: 'חשבוניות מספקים, הספקים עצמם ומה שאתם חייבים להם.' },
      { key: 'title.payRun', en: 'Pay every bill due by a date and download the bank file', he: 'תשלום כל החשבוניות שמועדן עד תאריך והורדת קובץ לבנק' },
      { key: 'title.openBills', en: 'The bills still unpaid when you started: paste them from a spreadsheet', he: 'החשבוניות שעוד לא שולמו כשהתחלתם: הדביקו אותן מגיליון' },
      { key: 'title.receiptInbox', en: 'Extract PDF and image attachments from forwarded receipt e-mails into draft bills', he: 'חילוץ קובצי PDF ותמונות מאימיילי קבלות לטיוטות חשבוניות ספק' },
      { key: 'action.receiptInbox', en: 'Receipt inbox', he: 'תיבת קבלות' },
      { key: 'action.recordBill', en: 'Record Bill', he: 'רישום חשבונית' },
      { key: 'action.addVendor', en: 'Add Vendor', he: 'הוספת ספק' },
      { key: 'what.bills', en: 'bills', he: 'החשבוניות' },
      { key: 'empty.noBills', en: 'No bills yet', he: 'עדיין אין חשבוניות' },
      { key: 'empty.noBillsHint', en: 'Record your first bill to track what the business owes.', he: 'רשמו את החשבונית הראשונה כדי לעקוב אחרי מה שהעסק חייב.' },
      { key: 'empty.noBillMatch', en: 'No bills match your search', he: 'אין חשבוניות שמתאימות לחיפוש' },
      { key: 'empty.noBillMatchHint', en: 'Try another vendor, number, or clear the search.', he: 'נסו ספק או מספר אחר, או נקו את החיפוש.' },
      { key: 'label.vendorTag', en: 'Show vendors with the tag', he: 'הצגת ספקים עם התגית' },
      { key: 'label.newVendor', en: 'New vendor name', he: 'שם ספק חדש' },
      { key: 'placeholder.newVendor', en: 'Add a vendor: type a name and press Enter', he: 'הוספת ספק: הקלידו שם והקישו Enter' },
      { key: 'what.vendors', en: 'vendors', he: 'הספקים' },
      { key: 'empty.noVendors', en: 'No vendors yet', he: 'עדיין אין ספקים' },
      { key: 'empty.noVendorsHint', en: 'Add a vendor before recording their first bill.', he: 'הוסיפו ספק לפני שרושמים את החשבונית הראשונה שלו.' },
      { key: 'empty.noVendorMatch', en: 'No vendors match your search', he: 'אין ספקים שמתאימים לחיפוש' },
      { key: 'empty.noVendorMatchHint', en: 'Try another name or clear the search.', he: 'נסו שם אחר או נקו את החיפוש.' },
      { key: 'title.bill', en: 'Bill', he: 'חשבונית' },
      { key: 'action.clearSearch', en: 'Clear search', he: 'ניקוי החיפוש' },
    ],
  },
  {
    screenId: 'banking',
    screenNameEn: 'Banking',
    screenNameHe: 'בנקאות',
    strings: [
      { key: 'title', en: 'Bank Connections & Statements', he: 'חיבורי בנק ודפי חשבון' },
      { key: 'action.importStatement', en: 'Import Statement', he: 'ייבוא דף חשבון' },
      { key: 'action.moneyIn', en: 'Money in', he: 'כסף נכנס' },
      { key: 'action.moneyOut', en: 'Money out', he: 'כסף יוצא' },
      { key: 'heading', en: 'Bank & Institution Connections', he: 'חיבורי בנקים ומוסדות פיננסיים' },
      { key: 'subtitle', en: 'Manage your connected financial institutions, live feeds, and reconciliation pipelines.', he: 'ניהול המוסדות הפיננסיים המחוברים, העדכונים השוטפים ותהליכי ההתאמה.' },
      { key: 'action.importStatementButton', en: 'Import statement', he: 'ייבוא דף חשבון' },
      { key: 'action.exportBankLineDetails', en: 'Export bank line details', he: 'ייצוא פרטי תנועות הבנק' },
      { key: 'note.bankLineDetailsUnavailable', en: 'The bank line details file is not available until the bank lines and accounts load again.', he: 'קובץ פרטי תנועות הבנק לא זמין עד שתנועות הבנק והחשבונות ייטענו שוב.' },
      { key: 'note.importPermission', en: 'Importing a statement requires a signed-in workspace owner, accountant or bookkeeper. Guest and viewer sessions cannot import bank data.', he: 'ייבוא דף חשבון דורש בעלים, רואה חשבון או מנהל חשבונות מחובר. במצב אורח או צפייה בלבד אי אפשר לייבא נתוני בנק.' },
      { key: 'action.transfer', en: 'Transfer Funds', he: 'העברת כספים' },
      { key: 'action.deposit', en: 'Make deposit', he: 'הפקדה' },
      { key: 'error.loadTitle', en: 'We couldn\'t load your bank accounts', he: 'לא הצלחנו לטעון את חשבונות הבנק' },
      { key: 'error.whatBankAccounts', en: 'your bank accounts', he: 'חשבונות הבנק שלך' },
      { key: 'error.loadBody', en: 'Your chart of accounts did not arrive, so nothing can be listed here yet.', he: 'לוח החשבונות לא נטען, ולכן עדיין אין מה להציג כאן.' },
      { key: 'action.retry', en: 'Try again', he: 'ניסיון נוסף' },
      { key: 'status.ready', en: 'Ready', he: 'מוכן' },
      { key: 'label.type', en: 'Type', he: 'סוג' },
      { key: 'notice.relogin', en: '{bank} needs you to log in again.', he: '{bank} מבקש שתתחבר מחדש.' },
      { key: 'label.aBank', en: 'A bank', he: 'בנק' },
      { key: 'action.reconnect', en: 'Reconnect', he: 'חיבור מחדש' },
      { key: 'empty.title', en: 'No bank accounts yet', he: 'עדיין אין חשבונות בנק' },
      { key: 'empty.body', en: 'Connect a bank to bring its transactions in, or add a bank account to your chart of accounts and import a statement.', he: 'חברו בנק כדי לייבא את התנועות שלו, או הוסיפו חשבון בנק ללוח החשבונות וייבאו דף חשבון.' },
      { key: 'label.acct', en: 'Acct {code}', he: 'חשבון {code}' },
      { key: 'label.bankAccount', en: 'Bank Account', he: 'חשבון בנק' },
      { key: 'label.asset', en: 'Asset', he: 'נכס' },
      { key: 'status.syncing', en: 'Syncing...', he: 'מסנכרן...' },
      { key: 'action.syncFeed', en: 'Sync Feed', he: 'סנכרון תנועות' },
      { key: 'status.loading', en: 'Loading bank accounts…', he: 'טוען חשבונות בנק…' },
      { key: 'type.bank', en: 'Bank', he: 'בנק' },
      { key: 'type.cash', en: 'Cash', he: 'מזומן' },
      { key: 'type.creditCard', en: 'Credit card', he: 'כרטיס אשראי' },
      { key: 'type.asset', en: 'Asset', he: 'נכס' },
      { key: 'deposit.title', en: 'Make deposit', he: 'הפקדה' },
      { key: 'deposit.intro', en: 'Payments received into Undeposited Funds, taken to the bank together.', he: 'תקבולים שנרשמו בכספים שטרם הופקדו, ומופקדים בבנק יחד.' },
      { key: 'deposit.noHolding', en: 'Add an asset account named “Undeposited Funds” in the Chart of Accounts, then receive payments into it.', he: 'הוסיפו בלוח החשבונות חשבון נכס בשם “Undeposited Funds”, ורשמו אליו את התקבולים.' },
      { key: 'deposit.waiting', en: 'Waiting to be deposited', he: 'ממתינים להפקדה' },
      { key: 'deposit.nothing', en: 'Nothing is waiting.', he: 'אין תקבולים שממתינים.' },
      { key: 'deposit.bank', en: 'Bank account', he: 'חשבון בנק' },
      { key: 'deposit.choose', en: 'Choose…', he: 'בחרו…' },
      { key: 'deposit.date', en: 'Date', he: 'תאריך' },
      { key: 'deposit.total', en: 'Deposit total:', he: 'סך ההפקדה:' },
      { key: 'action.cancel', en: 'Cancel', he: 'ביטול' },
      { key: 'deposit.saving', en: 'Saving…', he: 'שומרים…' },
      { key: 'deposit.record', en: 'Record deposit', he: 'רישום ההפקדה' },
      { key: 'sync.ok', en: 'Synced', he: 'סונכרן' },
      { key: 'sync.loginRequired', en: 'Login expired', he: 'פג תוקף ההתחברות' },
      { key: 'sync.error', en: 'Failed', he: 'נכשל' },
      { key: 'connected.what', en: 'bank connections', he: 'חיבורי הבנק' },
      { key: 'connected.error', en: 'We couldn\'t check your bank connections', he: 'לא הצלחנו לבדוק את חיבורי הבנק' },
      { key: 'connected.retry', en: 'Try again', he: 'לנסות שוב' },
      { key: 'connected.title', en: 'Connected banks', he: 'בנקים מחוברים' },
      { key: 'connected.history', en: 'Sync history', he: 'היסטוריית סנכרון' },
      { key: 'connected.lastSync', en: 'last good sync:', he: 'סנכרון מוצלח אחרון:' },
      { key: 'connected.never', en: 'never', he: 'אף פעם' },
      { key: 'connected.of', en: 'of', he: 'של' },
      { key: 'connected.line', en: 'bank line', he: 'שורת בנק' },
      { key: 'connected.lines', en: 'bank lines', he: 'שורות בנק' },
      { key: 'connected.reconnect', en: 'Reconnect', he: 'חיבור מחדש' },
      { key: 'connected.disconnect', en: 'Disconnect', he: 'ניתוק' },
      { key: 'cash.close', en: 'Close dialog', he: 'סגירת החלון' },
      { key: 'cash.amount', en: 'Amount', he: 'סכום' },
      { key: 'cash.date', en: 'Date', he: 'תאריך' },
      { key: 'cash.into', en: 'Money goes into', he: 'הכסף נכנס אל' },
      { key: 'cash.outOf', en: 'Money comes out of', he: 'הכסף יוצא מ' },
      { key: 'cash.chooseAccount', en: 'Choose an account…', he: 'בחרו חשבון…' },
      { key: 'cash.whoPaid', en: 'Who paid it (optional)', he: 'מי שילם (לא חובה)' },
      { key: 'cash.youPaid', en: 'Who you paid (optional)', he: 'למי שילמתם (לא חובה)' },
      { key: 'cash.namePlaceholder', en: 'Acme Ltd', he: 'חברת דוגמה בע"מ' },
      { key: 'cash.reference', en: 'Cheque or bank reference (optional)', he: 'מספר צ\'ק או אסמכתת בנק (לא חובה)' },
      { key: 'cash.description', en: 'What to call it (optional)', he: 'שם לתנועה (לא חובה)' },
      { key: 'cash.depositNote', en: 'Money someone paid before their invoice exists goes to the customer deposits account — the invoice draws it back out, so it is counted once.', he: 'כסף ששולם לפני שהופקה חשבונית נרשם בחשבון מקדמות לקוחות — החשבונית מושכת אותו משם, כך שהוא נספר פעם אחת.' },
      { key: 'cash.viewOnly', en: 'You can look, not post. Someone who keeps the books records money in and out.', he: 'אפשר לצפות, לא לרשום. מי שמנהל את הספרים רושם כסף נכנס ויוצא.' },
      { key: 'transfer.title', en: 'Inter-Account Transfer', he: 'העברה בין חשבונות' },
      { key: 'transfer.close', en: 'Close transfer dialog', he: 'סגירת חלון ההעברה' },
      { key: 'transfer.tabRecord', en: 'Record Transfer', he: 'רישום העברה' },
      { key: 'transfer.tabSuggestions', en: 'Transfer Suggestions', he: 'הצעות להעברה' },
      { key: 'transfer.from', en: 'From Account (Source)', he: 'מחשבון (מקור)' },
      { key: 'transfer.to', en: 'To Account (Destination)', he: 'לחשבון (יעד)' },
      { key: 'transfer.date', en: 'Transfer Date', he: 'תאריך ההעברה' },
      { key: 'transfer.note', en: 'Reference / Note (Optional)', he: 'אסמכתה / הערה (לא חובה)' },
      { key: 'transfer.notePlaceholder', en: 'e.g. Sweep to high-yield savings', he: 'למשל: העברה לחיסכון' },
      { key: 'transfer.chooseFrom', en: 'Select source bank/cash account...', he: 'בחרו חשבון בנק/מזומן מקור...' },
      { key: 'transfer.chooseTo', en: 'Select destination bank/cash account...', he: 'בחרו חשבון בנק/מזומן יעד...' },
      { key: 'transfer.amount', en: 'Amount', he: 'סכום' },
      { key: 'transfer.explain', en: 'Inter-account transfers are recorded as balanced double-entry journals without affecting your Profit & Loss income or operational expenses.', he: 'העברות בין חשבונות נרשמות כפקודת יומן מאוזנת, בלי להשפיע על ההכנסות או ההוצאות בדוח רווח והפסד.' },
      { key: 'transfer.recording', en: 'Recording…', he: 'רושמים…' },
      { key: 'transfer.post', en: 'Post Transfer', he: 'רישום ההעברה' },
      { key: 'transfer.detectIntro', en: 'The smart transfer detector found these matched transactions between cash accounts that look like internal money movements:', he: 'זיהינו תנועות תואמות בין חשבונות מזומן שנראות כמו העברות פנימיות:' },
      { key: 'transfer.none', en: 'No unmatched inter-account transfer pairs detected in the current ledger.', he: 'לא נמצאו זוגות העברה בין חשבונות שעדיין לא הותאמו.' },
      { key: 'transfer.days', en: 'days', he: 'ימים' },
      { key: 'transfer.link', en: 'Link as Transfer', he: 'קישור כהעברה' },
      { key: 'cash.titleIn', en: 'Money In', he: 'כסף נכנס' },
      { key: 'cash.titleOut', en: 'Money Out', he: 'כסף יוצא' },
      { key: 'cash.whatForIn', en: 'What is it for?', he: 'על מה הכסף?' },
      { key: 'cash.whatForOut', en: 'What was it for?', he: 'על מה שולם?' },
      { key: 'cash.buttonIn', en: 'Record money in', he: 'רישום כסף נכנס' },
      { key: 'cash.buttonOut', en: 'Record money out', he: 'רישום כסף יוצא' },
    ],
  },
  {
    screenId: 'reconciliation',
    screenNameEn: 'Reconciliation',
    screenNameHe: 'התאמות בנק',
    strings: [
      { key: 'title', en: 'Smart Matching & Bank Reconciliation', he: 'התאמות בנק חכמות' },
      { key: 'field.statementBalance', en: 'Statement Closing Balance', he: 'יתרת סגירה בדף הבנק' },
      { key: 'field.difference', en: 'Difference', he: 'הפרש להתאמה' },
      { key: 'action.finish', en: 'Finish Reconciliation', he: 'סיום התאמה' },
      { key: 'details.region', en: 'Details of {name}', he: 'פרטים על {name}' },
      { key: 'details.title', en: 'Bank line details', he: 'פרטי תנועת בנק' },
      { key: 'details.source', en: 'Source:', he: 'מקור:' },
      { key: 'details.plaid', en: 'Bank feed (Plaid)', he: 'הזנת בנק (Plaid)' },
      { key: 'details.statement', en: 'Statement import', he: 'ייבוא דף בנק' },
      { key: 'details.notRecorded', en: 'Not recorded', he: 'לא נרשם' },
      { key: 'details.batch', en: 'Import batch:', he: 'מזהה אצוות ייבוא:' },
      { key: 'details.fileRow', en: 'Import file and row (reported by the import, not verified):', he: 'קובץ ושורת ייבוא (כפי שדווחו בייבוא, ללא אימות):' },
      { key: 'details.fileMissing', en: 'File not recorded', he: 'הקובץ לא נרשם' },
      { key: 'details.rowMissing', en: 'row not recorded', he: 'השורה לא נרשמה' },
      { key: 'details.row', en: 'row {number}', he: 'שורה {number}' },
      { key: 'details.suggestedRules', en: 'Rules that suggested this line:', he: 'כללים שהציעו תנועה זו:' },
      { key: 'details.none', en: 'None recorded', he: 'לא נרשם' },
      { key: 'details.matched', en: 'Matched entry:', he: 'פקודה מותאמת:' },
      { key: 'details.unloaded', en: '{id} (not in loaded entries)', he: '{id} (לא בפקודות שנטענו)' },
    ],
  },
  {
    screenId: 'planning',
    screenNameEn: 'Planning',
    screenNameHe: 'תכנון ותקציב',
    strings: [
      { key: 'title', en: 'Budgets & Forecasting', he: 'תקציבים ותחזיות' },
      { key: 'tab.budgets', en: 'Budgets', he: 'תקציבים' },
      { key: 'tab.projects', en: 'Projects', he: 'פרויקטים' },
      { key: 'tab.forecast', en: '13-Week Cash Forecast', he: 'תחזית תזרים ל-13 שבועות' },
    ],
  },
  {
    screenId: 'forensics',
    screenNameEn: 'Forensics & Close',
    screenNameHe: 'בקרה וסגירת תקופה',
    strings: [
      { key: 'title', en: 'Audit Trail & Data Health', he: 'נתיב ביקורת ותקינות נתונים' },
      { key: 'tab.close', en: 'Month-End Close', he: 'סגירת חודש' },
      { key: 'tab.workpapers', en: 'Workpapers', he: 'ניירות עבודה' },
      { key: 'tab.audit', en: 'Audit Trail', he: 'יומן ביקורת' },
    ],
  },
  {
    screenId: 'settings',
    screenNameEn: 'Settings',
    screenNameHe: 'הגדרות',
    strings: [
      { key: 'title', en: 'Settings', he: 'הגדרות' },
      { key: 'search.label', en: 'Search settings', he: 'חיפוש בהגדרות' },
      { key: 'group.workspace', en: 'Workspace', he: 'סביבת עבודה' },
      { key: 'group.accounting', en: 'Accounting', he: 'חשבונאות' },
      { key: 'group.documents', en: 'Documents & sales', he: 'מסמכים ומכירות' },
      { key: 'group.automation', en: 'Automation', he: 'אוטומציה' },
      { key: 'group.data', en: 'Data & developer', he: 'נתונים ומפתחים' },
    ],
  },
  {
    screenId: 'help',
    screenNameEn: 'Help & Guide',
    screenNameHe: 'עזרה ומדריכים',
    strings: [
      { key: 'title', en: 'Help & Operational Guide', he: 'מרכז עזרה ומדריכי הפעלה' },
      { key: 'tab.workflows', en: 'Workflows', he: 'תהליכי עבודה' },
      { key: 'tab.howTo', en: 'How-to articles (EN/HE)', he: 'מדריכי הפעלה (עב/אנ)' },
      { key: 'tab.firstMonth', en: 'First month & demo', he: 'חודש ראשון ודמו' },
      { key: 'tab.allScreens', en: 'All screens', he: 'כל המסכים' },
      { key: 'tab.mainPath', en: 'Main path', he: 'המסלול הראשי' },
      { key: 'tab.a11yLang', en: 'Accessibility & language', he: 'נגישות ושפה' },
      { key: 'action.sendFeedback', en: 'Send feedback', he: 'שליחת משוב' },
    ],
  },
  {
    screenId: 'support',
    screenNameEn: 'Support & Feedback Triage',
    screenNameHe: 'תמיכה וניהול משוב',
    strings: [
      { key: 'title', en: 'Support', he: 'תמיכה ומשוב' },
      { key: 'action.newTicket', en: 'New Support Ticket', he: 'פנייה חדשה' },
      { key: 'action.markDone', en: 'Mark done', he: 'סימון כטופל' },
      { key: 'action.reopen', en: 'Re-open Ticket', he: 'פתיחה מחדש' },
      { key: 'filter.all', en: 'All', he: 'הכל' },
      { key: 'filter.open', en: 'Open', he: 'פתוח' },
      { key: 'filter.resolved', en: 'Resolved', he: 'טופל' },
    ],
  },
];

export function translateScreenString(
  screenId: MainTranslatedScreenId,
  key: string,
  language: SupportedUiLanguage,
  fallback?: string,
): string {
  return translateFromBundle(MAIN_SCREEN_TRANSLATIONS.find(entry => entry.screenId === screenId), key, language, fallback);
}

/** One string from one bundle: the Hebrew when asked and present, else the English, else the fallback, else the key. */
export function translateFromBundle(
  bundle: ScreenTranslationBundle | undefined,
  key: string,
  language: SupportedUiLanguage,
  fallback?: string,
): string {
  const found = bundle?.strings.find(item => item.key === key);
  if (!found) return fallback ?? key;
  const candidate = language === 'he' ? found.he : found.en;
  return candidate.trim() ? candidate : (found.en || fallback || key);
}

export interface ScreenTranslationAuditRow {
  screenId: TranslatedScreenId;
  screenNameEn: string;
  screenNameHe: string;
  totalKeys: number;
  translatedHeCount: number;
  untranslatedKeys: string[];
  coveragePercent: number;
}

/**
 * G-22: Lists translated and untranslated keys per screen across English and Hebrew,
 * plus optional extra screen keys supplied at inspection time.
 */
export function auditScreenTranslations(
  bundles: readonly ScreenTranslationBundle[],
): ScreenTranslationAuditRow[] {
  return bundles.map(bundle => {
    const untranslatedKeys = bundle.strings
      .filter(entry => !entry.he.trim())
      .map(entry => entry.key);
    const totalKeys = bundle.strings.length;
    const translatedHeCount = totalKeys - untranslatedKeys.length;
    const coveragePercent = totalKeys === 0 ? 100 : Math.round((translatedHeCount / totalKeys) * 100);
    return {
      screenId: bundle.screenId,
      screenNameEn: bundle.screenNameEn,
      screenNameHe: bundle.screenNameHe,
      totalKeys,
      translatedHeCount,
      untranslatedKeys,
      coveragePercent,
    };
  });
}
