/**
 * N-3: the server's refusal codes in plain words, English and Hebrew: what happened, and what to do.
 *
 * The 30 codes the server uses most (counted in `src/server`; `refusal-codes.test.ts` recounts them and fails when
 * one of the 30 has no entry here). A code tells *which kind* of refusal it is; for some kinds the server's own
 * sentence is the fact the person needs ("Amount must be more than zero"), so those keep that sentence and add the
 * remedy after it (`keepsServerWords`).
 */
export interface RefusalWords { title: string; remedy: string }
export interface RefusalEntry { en: RefusalWords; he: RefusalWords; keepsServerWords?: boolean }

export const REFUSAL_CODES: Readonly<Record<string, RefusalEntry>> = {
  INVALID_INPUT: { keepsServerWords: true,
    en: { title: 'Something in the form needs fixing', remedy: 'Correct it and save again.' },
    he: { title: 'יש לתקן משהו בטופס', remedy: 'יש לתקן ולשמור שוב.' } },
  NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That record is no longer there', remedy: 'It may have been deleted or moved. Refresh the page and look for it again.' },
    he: { title: 'הרשומה כבר לא קיימת', remedy: 'ייתכן שנמחקה או הועברה. יש לרענן את הדף ולחפש אותה שוב.' } },
  CONFLICT: { keepsServerWords: true,
    en: { title: 'This changed since you opened it', remedy: 'Refresh to see the latest version, then make your change again.' },
    he: { title: 'הרשומה השתנתה מאז שנפתחה', remedy: 'יש לרענן כדי לראות את הגרסה העדכנית ולבצע את השינוי שוב.' } },
  ACCOUNT_NOT_FOUND: { keepsServerWords: true,
    en: { title: 'That account is not in the chart of accounts', remedy: 'Choose another account, or add it in the chart of accounts first.' },
    he: { title: 'החשבון לא נמצא בתרשים החשבונות', remedy: 'יש לבחור חשבון אחר או להוסיף אותו קודם לתרשים החשבונות.' } },
  ROLE_REQUIRED: {
    en: { title: 'Your role cannot do this', remedy: 'Ask an owner or admin of these books to do it, or to change your role.' },
    he: { title: 'התפקיד שלכם לא מאפשר את הפעולה', remedy: 'אפשר לבקש מבעל העסק או ממנהל לבצע אותה או לשנות את התפקיד שלכם.' } },
  FORBIDDEN: {
    en: { title: 'You do not have access to this', remedy: 'Ask an owner or admin of these books for access.' },
    he: { title: 'אין לכם גישה לכך', remedy: 'אפשר לבקש גישה מבעל העסק או ממנהל.' } },
  PERIOD_LOCKED: { keepsServerWords: true,
    en: { title: 'That date is in a closed period', remedy: 'Use a date after the lock date, or ask an owner or accountant to reopen the period.' },
    he: { title: 'התאריך בתקופה סגורה', remedy: 'יש לבחור תאריך אחרי תאריך הנעילה, או לבקש מבעל העסק או מרואה החשבון לפתוח את התקופה.' } },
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
    en: { title: 'This is not available right now', remedy: 'Try again in a few minutes. Nothing was changed.' },
    he: { title: 'השירות לא זמין כרגע', remedy: 'יש לנסות שוב בעוד כמה דקות. דבר לא השתנה.' } },
  PLAN_CAPACITY_EXCEEDED: {
    en: { title: 'This plan’s limit is reached', remedy: 'An owner can choose a larger plan in Settings → Billing.' },
    he: { title: 'הגעתם למגבלת המנוי', remedy: 'בעל העסק יכול לבחור מנוי גדול יותר בהגדרות ← חיוב.' } },
  CONNECTION_IDENTITY_MISMATCH: {
    en: { title: 'This connection belongs to another account', remedy: 'Reconnect it from the account that set it up.' },
    he: { title: 'החיבור שייך לחשבון אחר', remedy: 'יש לחבר אותו מחדש מהחשבון שהגדיר אותו.' } },
  COMMAND_NOT_FOUND: {
    en: { title: 'This action is not available', remedy: 'Refresh the page; the app may have been updated.' },
    he: { title: 'הפעולה לא זמינה', remedy: 'יש לרענן את הדף; ייתכן שהאפליקציה עודכנה.' } },
  ASSISTANT_MODEL_UNAVAILABLE: {
    en: { title: 'The assistant is not available right now', remedy: 'Try again later. Answers from your books still work.' },
    he: { title: 'העוזר לא זמין כרגע', remedy: 'יש לנסות שוב מאוחר יותר. תשובות מהספרים עדיין עובדות.' } },
  ASSISTANT_LIMIT_REACHED: {
    en: { title: 'The AI credits are used up', remedy: 'Answers from your books still work. An owner can add credits in Settings → Billing.' },
    he: { title: 'קרדיט ה-AI נוצל', remedy: 'תשובות מהספרים עדיין עובדות. בעל העסק יכול להוסיף קרדיט בהגדרות ← חיוב.' } },
  ADMIN_REQUIRED: {
    en: { title: 'Only an admin can do this', remedy: 'Ask an owner or admin of these books.' },
    he: { title: 'רק מנהל יכול לבצע את הפעולה', remedy: 'יש לפנות לבעל העסק או למנהל.' } },
  VERIFIED_EMAIL_REQUIRED: {
    en: { title: 'Your email is not confirmed yet', remedy: 'Open the confirmation email we sent and follow its link, then try again.' },
    he: { title: 'כתובת הדוא״ל עדיין לא אומתה', remedy: 'יש לפתוח את הודעת האימות שנשלחה וללחוץ על הקישור, ואז לנסות שוב.' } },
};

/** The refusal code on an error's body (`{ code: 'PERIOD_LOCKED', … }`), when there is one. */
export function refusalCodeOf(error: unknown): string | null {
  const body = error && typeof error === 'object' ? (error as { body?: unknown }).body : undefined;
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,}$/.test(code) ? code : null;
}

/** U+2068 … U+2069: the server's own words keep their reading order inside a Hebrew sentence. */
const isolate = (value: string) => `⁨${value}⁩`;

/**
 * The plain words for a coded refusal, or null when the code is not in the table. For a kind where the server's
 * sentence is the fact itself, that sentence leads and the remedy follows it.
 */
export function describeRefusalCode(code: string | null, serverWords: string, language: 'en' | 'he' = 'en'): RefusalWords | null {
  const entry = code ? REFUSAL_CODES[code] : undefined;
  if (!entry) return null;
  const words = entry[language];
  const said = serverWords.trim().slice(0, 160);
  if (!entry.keepsServerWords || !said) return { ...words };
  return language === 'he'
    ? { title: words.title, remedy: `${isolate(said)} — ${words.remedy}` }
    : { title: words.title, remedy: `${said.replace(/[.!]?$/, '.')} ${words.remedy}` };
}
