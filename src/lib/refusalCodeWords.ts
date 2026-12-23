/**
 * N-3: the words for each refusal code (English and Hebrew). Kept apart from refusalCodes.ts so the first screen's
 * bundle does not carry them: refusalCodes.ts loads this file in the background as soon as it is first used.
 */
import type { RefusalEntry } from './refusalCodes';
import { refusals } from '../locales/areas/refusals';
import refusalsHebrew from '../locales/he/refusals.json';
import { registerAreaText } from '../locales/table';

registerAreaText('he', refusals.name, refusalsHebrew);

type AreaRefusalId =
  | 'entityCapacityExceeded'
  | 'firmClientCapacityExceeded'
  | 'storageCapacityExceeded'
  | 'paymentsNotSetUp'
  | 'accountNotUsable';

function areaRefusal(id: AreaRefusalId, keepsServerWords = false): RefusalEntry {
  return {
    ...(keepsServerWords ? { keepsServerWords: true } : {}),
    en: {
      title: refusals.t(`${id}.title`, undefined, 'en'),
      remedy: refusals.t(`${id}.remedy`, undefined, 'en'),
    },
    he: {
      title: refusals.t(`${id}.title`, undefined, 'he'),
      remedy: refusals.t(`${id}.remedy`, undefined, 'he'),
    },
  };
}

export const REFUSAL_CODES: Readonly<Record<string, RefusalEntry>> = {
  LEGACY_AI_UNAVAILABLE: {
    en: { title: 'This AI feature is temporarily unavailable', remedy: 'No credits were charged. Try again when the feature is available.' },
    he: { title: 'תכונת הבינה המלאכותית אינה זמינה כרגע', remedy: 'לא חויבו קרדיטים. אפשר לנסות שוב כשהתכונה תהיה זמינה.' } },
  INVALID_INPUT: { keepsServerWords: true,
    en: { title: 'Something in the form needs fixing', remedy: 'Correct it and save again.' },
    he: { title: 'יש לתקן משהו בטופס', remedy: 'יש לתקן ולשמור שוב.' } },
  NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That record is no longer there', remedy: 'It may have been deleted or moved. Refresh the page and look for it again.' },
    he: { title: 'הרשומה כבר לא קיימת', remedy: 'ייתכן שנמחקה או הועברה. יש לרענן את הדף ולחפש אותה שוב.' } },
  REPORT_NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That report is not available', remedy: 'Choose one of the available reports and try again.' },
    he: { title: '\u05d4\u05d3\u05d5\u05d7 \u05d4\u05d6\u05d4 \u05d0\u05d9\u05e0\u05d5 \u05d6\u05de\u05d9\u05df', remedy: '\u05d9\u05e9 \u05dc\u05d1\u05d7\u05d5\u05e8 \u05d0\u05d7\u05d3 \u05de\u05d4\u05d3\u05d5\u05d7\u05d5\u05ea \u05d4\u05d6\u05de\u05d9\u05e0\u05d9\u05dd \u05d5\u05dc\u05e0\u05e1\u05d5\u05ea \u05e9\u05d5\u05d1.' } },
  CONFLICT: { keepsServerWords: true,
    en: { title: 'This changed since you opened it', remedy: 'Refresh to see the latest version, then make your change again.' },
    he: { title: 'הרשומה השתנתה מאז שנפתחה', remedy: 'יש לרענן כדי לראות את הגרסה העדכנית ולבצע את השינוי שוב.' } },
  ALREADY_RESOLVED: { keepsServerWords: true,
    en: { title: 'This item was already dealt with', remedy: 'Refresh the list to see its current state; nothing more is needed.' },
    he: { title: 'הפריט כבר טופל', remedy: 'יש לרענן את הרשימה כדי לראות את מצבו הנוכחי; אין צורך בפעולה נוספת.' } },
  LINK_TARGET_NOT_FOUND: {
    en: { title: 'That linked record is unavailable', remedy: 'Refresh and choose a record in this workspace, then attach the file again.' },
    he: { title: 'הרשומה המקושרת אינה זמינה', remedy: 'יש לרענן, לבחור רשומה בסביבת העבודה הזו ולצרף את הקובץ שוב.' } },
  ACCOUNT_NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That account is not in the chart of accounts', remedy: 'Choose another account, or add it in the chart of accounts first.' },
    he: { title: 'החשבון לא נמצא בתרשים החשבונות', remedy: 'יש לבחור חשבון אחר או להוסיף אותו קודם לתרשים החשבונות.' } },
  SERVER_NOT_CONFIGURED: { keepsServerWords: true,
    en: { title: 'The site is not fully set up', remedy: 'Nothing you did caused this. Tell the site owner; nothing was saved.' },
    he: { title: 'האתר עדיין לא הוגדר במלואו', remedy: 'זה לא נגרם בגללכם. יש לפנות לבעל האתר; דבר לא נשמר.' } },
  PAYMENTS_NOT_SET_UP: areaRefusal('paymentsNotSetUp'),
  ROLE_REQUIRED: {
    en: { title: 'Your role cannot do this', remedy: 'Ask an owner or admin of these books to do it, or to change your role.' },
    he: { title: 'התפקיד שלכם לא מאפשר את הפעולה', remedy: 'אפשר לבקש מבעל העסק או ממנהל לבצע אותה או לשנות את התפקיד שלכם.' } },
  FORBIDDEN: {
    en: { title: 'You do not have access to this', remedy: 'Ask an owner or admin of these books for access.' },
    he: { title: 'אין לכם גישה לכך', remedy: 'אפשר לבקש גישה מבעל העסק או ממנהל.' } },
  PERIOD_LOCKED: { keepsServerWords: true,
    en: { title: 'That date is in a closed period', remedy: 'Use a date after the lock date, or ask an owner or accountant to reopen the period.' },
    he: { title: 'התאריך בתקופה סגורה', remedy: 'יש לבחור תאריך אחרי תאריך הנעילה, או לבקש מבעל העסק או מרואה החשבון לפתוח את התקופה.' } },
  EXECUTION_NOT_FOUND: {
    en: { title: 'That Flo answer is not in these books', remedy: 'Open the answer again from the chat and report it from there; a new turn gets a fresh answer.' },
    he: { title: 'התשובה של Flo לא נמצאת בספרים האלה', remedy: 'יש לפתוח שוב את התשובה מהצ׳אט ולדווח עליה משם; סבב חדש ייתן תשובה חדשה.' } },
  GRANT_REQUIRED: {
    en: { title: 'This needs a named emergency grant', remedy: 'Open an emergency access grant for this ticket first; the read is then logged with your name and purpose.' },
    he: { title: 'נדרש היתר גישה חירום מפורש', remedy: 'יש לפתוח קודם היתר גישה חירום לפנייה הזו; הקריאה תירשם לאחר מכן עם שמכם ומטרתה.' } },
  GRANT_INACTIVE: {
    en: { title: 'That emergency grant is not open', remedy: 'A grant has to be approved by a second admin and used before its minutes run out. Open a new request with a fresh sign-in.' },
    he: { title: 'היתר הגישה אינו בתוקף', remedy: 'היתר צריך אישור של מנהל נוסף ושימוש לפני שהדקות נגמרות. יש לפתוח בקשה חדשה לאחר התחברות מחדש.' } },
  WORKSPACE_NOT_FOUND: {
    en: { title: 'These books could not be found', remedy: 'They may have been deleted, or you were removed from them. Choose another company from the menu.' },
    he: { title: 'הספרים לא נמצאו', remedy: 'ייתכן שנמחקו או שהוסרתם מהם. יש לבחור חברה אחרת מהתפריט.' } },
  UNAUTHENTICATED: {
    en: { title: 'Your session has ended', remedy: 'Sign in again and retry.' },
    he: { title: 'פג תוקף החיבור', remedy: 'יש להתחבר שוב ולנסות שוב.' } },
  RATE_LIMIT_EXCEEDED: {
    en: { title: 'Too many tries in a short time', remedy: 'Wait a minute, then try again.' },
    he: { title: 'יותר מדי ניסיונות בזמן קצר', remedy: 'יש להמתין דקה ולנסות שוב.' } },
  NOT_A_MEMBER: {
    en: { title: 'You are not a member of these books', remedy: 'Ask an owner to invite you, or choose another company from the menu.' },
    he: { title: 'אינכם חברים בספרים האלה', remedy: 'אפשר לבקש מבעל העסק הזמנה, או לבחור חברה אחרת מהתפריט.' } },
  DUPLICATE_RECORD: { keepsServerWords: true,
    en: { title: 'This is already recorded', remedy: 'Open the existing one instead of adding it again.' },
    he: { title: 'הרשומה כבר קיימת', remedy: 'יש לפתוח את הרשומה הקיימת במקום להוסיף אותה שוב.' } },
  WORKSPACE_MISMATCH: {
    en: { title: 'This belongs to other books', remedy: 'Switch to the company it belongs to, then try again.' },
    he: { title: 'הרשומה שייכת לספרים אחרים', remedy: 'יש לעבור לחברה שאליה היא שייכת ולנסות שוב.' } },
  ACCOUNT_NOT_USABLE: areaRefusal('accountNotUsable'),
  PERSON_ONLY: {
    en: { title: 'Only a signed-in person can do this', remedy: 'An API key or automation cannot. Sign in and do it yourself.' },
    he: { title: 'רק אדם מחובר יכול לבצע את הפעולה', remedy: 'מפתח API או אוטומציה לא יכולים. יש להתחבר ולבצע אותה בעצמכם.' } },
  PAYMENT_REQUIRED: {
    en: { title: 'This needs a paid plan', remedy: 'An owner can choose a plan in Settings → Billing.' },
    he: { title: 'הפעולה דורשת מנוי בתשלום', remedy: 'בעל העסק יכול לבחור מנוי בהגדרות ← חיוב.' } },
  BAD_GROUP: { keepsServerWords: true,
    en: { title: 'That group cannot be used here', remedy: 'Choose another group, or check its settings.' },
    he: { title: 'אי אפשר להשתמש בקבוצה הזו כאן', remedy: 'יש לבחור קבוצה אחרת או לבדוק את ההגדרות שלה.' } },
  WORKSPACE_SCOPE: {
    en: { title: 'This key or link is for other books', remedy: 'Use one made for these books, or switch company.' },
    he: { title: 'המפתח או הקישור שייכים לספרים אחרים', remedy: 'יש להשתמש במפתח או בקישור של הספרים האלה, או לעבור חברה.' } },
  QUOTA_EXCEEDED: {
    en: { title: 'This plan’s limit is reached', remedy: 'Wait for the limit to reset, or an owner can choose a larger plan in Settings → Billing.' },
    he: { title: 'הגעתם למגבלת המנוי', remedy: 'יש להמתין לאיפוס המגבלה, או שבעל העסק יבחר מנוי גדול יותר בהגדרות ← חיוב.' } },
  UNSAFE_WEBHOOK_TARGET: {
    en: { title: 'That address cannot receive notifications', remedy: 'Use a public https address, not a private or local one.' },
    he: { title: 'הכתובת הזו לא יכולה לקבל התראות', remedy: 'יש להשתמש בכתובת https ציבורית, לא בכתובת פרטית או מקומית.' } },
  TWO_STEP_REQUIRED: {
    en: { title: 'These books require two-step sign-in', remedy: 'Set it up in Settings → Security, then try again.' },
    he: { title: 'הספרים האלה דורשים כניסה בשני שלבים', remedy: 'יש להגדיר אותה בהגדרות ← אבטחה ולנסות שוב.' } },
  OVER_BUDGET: { keepsServerWords: true,
    en: { title: 'This goes over the budget', remedy: 'Lower the amount, or ask someone who can approve spending over the budget.' },
    he: { title: 'הסכום חורג מהתקציב', remedy: 'יש להקטין את הסכום או לבקש אישור ממי שמוסמך לאשר חריגה.' } },
  INVALID_OPERATION_ID: {
    en: { title: 'This request could not be matched', remedy: 'Refresh the page and try once more.' },
    he: { title: 'לא ניתן לזהות את הבקשה', remedy: 'יש לרענן את הדף ולנסות שוב פעם אחת.' } },
  WORKSPACE_REQUIRED: {
    en: { title: 'No company is selected', remedy: 'Choose a company from the menu first.' },
    he: { title: 'לא נבחרה חברה', remedy: 'יש לבחור חברה מהתפריט קודם.' } },
  UNAVAILABLE: {
    en: { title: 'This is not available right now', remedy: 'Check whether your change was saved, then try again in a few minutes if it was not.' },
    he: { title: 'השירות לא זמין כרגע', remedy: 'יש לבדוק אם השינוי נשמר, ואם לא – לנסות שוב בעוד כמה דקות.' } },
  PLAN_CAPACITY_EXCEEDED: {
    en: { title: 'This plan’s limit is reached', remedy: 'An owner can choose a larger plan in Settings → Billing.' },
    he: { title: 'הגעתם למגבלת המנוי', remedy: 'בעל העסק יכול לבחור מנוי גדול יותר בהגדרות ← חיוב.' } },
  ENTITY_CAPACITY_EXCEEDED: areaRefusal('entityCapacityExceeded'),
  FIRM_CLIENT_CAPACITY_EXCEEDED: areaRefusal('firmClientCapacityExceeded'),
  STORAGE_CAPACITY_EXCEEDED: areaRefusal('storageCapacityExceeded'),
  CONNECTION_IDENTITY_MISMATCH: {
    en: { title: 'This connection belongs to another account', remedy: 'Reconnect it from the account that set it up.' },
    he: { title: 'החיבור שייך לחשבון אחר', remedy: 'יש לחבר אותו מחדש מהחשבון שהגדיר אותו.' } },
  COMMAND_NOT_FOUND: {
    en: { title: 'This action is not available', remedy: 'Refresh the page; the app may have been updated.' },
    he: { title: 'הפעולה לא זמינה', remedy: 'יש לרענן את הדף; ייתכן שהאפליקציה עודכנה.' } },
  TURN_NOT_READY: {
    en: { title: 'This answer is not ready', remedy: 'Wait for the assistant to finish.' },
    he: { title: 'התשובה עדיין לא מוכנה', remedy: 'יש להמתין לסיום פעולת העוזר.' } },
  TURN_IN_PROGRESS: {
    en: { title: 'This turn is still running or was interrupted', remedy: 'Start a new turn; this one cannot be resumed.' },
    he: { title: 'הפעולה עדיין מתבצעת או שנקטעה', remedy: 'יש להתחיל פעולה חדשה; הפעולה הנוכחית לא dapat להתאמה מחדש.' } },
  TURN_UNCERTAIN: {
    en: { title: 'The answer could not be confirmed', remedy: 'Start a new turn to get a fresh answer.' },
    he: { title: 'לא ניתן לאשר שהתשובה נשמרה', remedy: 'יש להתחיל פעולה חדשה כדי לקבל תשובה חדשה.' },
    byScope: {
      sandbox: {
        en: { title: 'The turn could not be confirmed', remedy: 'The turn may have drafted changes. Review the draft before starting another turn.' },
        he: { title: 'לא ניתן לאשר שהפעולה הושלמה', remedy: 'ייתכן שהפעולה יצרה טיוטות לשינויים. בדקו את הטיוטה לפני שתתחילו פעולה נוספת.' },
      },
    },
  },
  TURN_EXPIRED: {
    en: { title: 'The saved answer has expired', remedy: 'Start a new turn to get a fresh answer.' },
    he: { title: 'פג תוקף התשובה השמורה', remedy: 'יש להתחיל פעולה חדשה כדי לקבל תשובה חדשה.' } },
  TURN_MISMATCH: {
    en: { title: 'This turn ID belongs to another request', remedy: 'Check the draft before starting another turn.' },
    he: { title: 'מזהה הפעולה שייך לבקשה אחרת', remedy: 'יש לבדוק את הטיוטה לפני שמתחילים פעולה נוספת.' } },
  TURN_ID_REQUIRED: {
    en: { title: 'The draft needs a turn ID', remedy: 'Refresh the app and try again.' },
    he: { title: 'נדרש מזהה לפעולה בטיוטה', remedy: 'יש לרענן את האפליקציה ולנסות שוב.' } },
  TURN_LIMIT: {
    en: { title: 'This draft has reached its turn limit', remedy: 'Review the draft before opening another one.' },
    he: { title: 'הטיוטה הגיעה למגבלת הפעולות', remedy: 'יש לבדוק את הטיוטה לפני שפותחים טיוטה נוספת.' } },
  ASSISTANT_MODEL_UNAVAILABLE: {
    en: { title: 'The assistant is not available right now', remedy: 'Try again later. Answers from your books still work.' },
    he: { title: 'העוזר לא זמין כרגע', remedy: 'יש לנסות שוב מאוחר יותר. תשובות מהספרים עדיין עובדות.' } },
  ASSISTANT_LIMIT_REACHED: {
    en: { title: 'The AI credits are used up', remedy: 'Answers from your books still work. An owner can add credits in Settings → Billing.' },
    he: { title: 'קרדיט ה-AI נוצל', remedy: 'תשובות מהספרים עדיין עובדות. בעל העסק יכול להוסיף קרדיט בהגדרות ← חיוב.' } },
  ADMIN_REQUIRED: {
    en: { title: 'Only an admin can do this', remedy: 'Ask an owner or admin of these books.' },
    he: { title: 'רק מנהל יכול לבצע את הפעולה', remedy: 'יש לפנות לבעל העסק או למנהל.' } },
  ADMIN_STEP_UP_REQUIRED: {
    en: { title: 'Confirm your sign-in again', remedy: 'Use two-step verification and sign in again, then repeat this admin action.' },
    he: { title: 'יש לאשר את הכניסה מחדש', remedy: 'יש להשתמש באימות דו-שלבי, להתחבר מחדש ולבצע שוב את פעולת הניהול.' } },
  // RCC-1: a report filter that cannot be honoured is refused rather than ignored; the server's sentence names which one
  LABEL_UNSUPPORTED: { keepsServerWords: true,
    en: { title: 'This report cannot be filtered that way', remedy: 'Remove the filter, or open a report that supports it (profit and loss, balance sheet, trial balance, cash flow or general ledger).' },
    he: { title: 'אי אפשר לסנן את הדוח הזה כך', remedy: 'יש להסיר את המסנן, או לפתוח דוח שתומך בו (רווח והפסד, מאזן, מאזן בוחן, תזרים מזומנים או כרטסת).' } },
  LABEL_AMBIGUOUS: { keepsServerWords: true,
    en: { title: 'The filter could mean more than one thing', remedy: 'Say whether the values should be added together (one OR the other) or shown one at a time.' },
    he: { title: 'המסנן יכול להתפרש ביותר מדרך אחת', remedy: 'יש לציין אם לחבר את הערכים יחד (זה או זה) או להציג כל אחד בנפרד.' } },
  LABEL_UNKNOWN: { keepsServerWords: true,
    en: { title: 'No label by that name in these books', remedy: 'Check the spelling, or pick the label from the list.' },
    he: { title: 'אין תווית בשם הזה בספרים האלה', remedy: 'יש לבדוק את האיות, או לבחור את התווית מהרשימה.' } },
  LABEL_SYNTAX: { keepsServerWords: true,
    en: { title: 'The label filter is not written in a form the report can read', remedy: 'Write it like location=North|South;project=Website, or pick the labels from the list.' },
    he: { title: 'מסנן התוויות לא כתוב בצורה שהדוח יכול לקרוא', remedy: 'יש לכתוב אותו כך: location=North|South;project=Website, או לבחור את התוויות מהרשימה.' } },
  UNSUPPORTED_PARAMETER: { keepsServerWords: true,
    en: { title: 'This report does not take one of the settings it was given', remedy: 'Remove that setting and run the report again.' },
    he: { title: 'הדוח הזה לא מקבל אחת מההגדרות שנשלחו', remedy: 'יש להסיר את ההגדרה ולהריץ את הדוח שוב.' } },
  VERIFIED_EMAIL_REQUIRED: {
    en: { title: 'Your email is not confirmed yet', remedy: 'Open the confirmation email we sent and follow its link, then try again.' },
    he: { title: 'כתובת הדוא״ל עדיין לא אומתה', remedy: 'יש לפתוח את הודעת האימות שנשלחה וללחוץ על הקישור, ואז לנסות שוב.' } },
  ASSISTANT_WORLD_SCOPE: {
    en: { title: 'The assistant is limited to one world', remedy: 'Ask about that world only, or ask a workspace owner to change the assistant boundary.' },
    he: { title: 'העוזר מוגבל לעולם אחד', remedy: 'יש לשאול רק על העולם הזה, או לבקש מבעל העסק לשנות את גבול העוזר.' } },
};

