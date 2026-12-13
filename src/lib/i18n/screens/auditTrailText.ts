import { screenTextPart } from '../screenTextPart';

/** G-6: the Audit Trail screen. */
export const AUDIT_TRAIL_TEXT = screenTextPart('forensics', [
  { key: 'trail.system', en: 'SYSTEM', he: 'מערכת' },
  { key: 'trail.payload', en: 'Payload Context', he: 'פרטי האירוע' },
  { key: 'trail.fingerprint', en: 'Session Fingerprint', he: 'טביעת השיחה' },
  { key: 'trail.entityId', en: 'Entity ID', he: 'מזהה הרשומה' },
  { key: 'trail.targetId', en: 'Target ID', he: 'מזהה היעד' },
  { key: 'trail.chained', en: 'Hash-chained audit record {seq}. The hash covers who (as a user id), the action, the record touched, the time and the event details, not the email or the target ID shown here. If one of those is edited, or a record between this one and the next is removed, the chain check fails (Settings, Security, Audit evidence pack). The check cannot show the newest records removed, or a log rewritten with fresh hashes, unless a head hash kept outside the books is compared.', he: 'רשומת ביקורת בשרשרת גיבוב, מספר {seq}. הגיבוב מכסה את מבצע הפעולה (כמזהה משתמש), הפעולה, הרשומה שבה נגעה, השעה ופרטי האירוע, ולא את הדוא״ל או את מזהה היעד המוצגים כאן. אם אחד מהם ישונה, או שתימחק רשומה בין זו לבאה, בדיקת השרשרת תיכשל (הגדרות, אבטחה, חבילת ראיות לביקורת). הבדיקה אינה מגלה מחיקה של הרשומות החדשות ביותר, או יומן שנכתב מחדש עם גיבובים חדשים, אלא אם משווים לגיבוב ראש שנשמר מחוץ לספרים.' },
  { key: 'trail.chainPartial', en: 'This record has only some of its hash-chain fields (sequence number, previous hash, own hash), so the chain check fails on it. Run the full check in Settings, Security, Audit evidence pack.', he: 'לרשומה זו יש רק חלק משדות שרשרת הגיבוב (מספר רץ, גיבוב קודם, גיבוב עצמי), ולכן בדיקת השרשרת נכשלת עליה. הריצו את הבדיקה המלאה בהגדרות, אבטחה, חבילת ראיות לביקורת.' },
  { key: 'trail.unchained', en: 'This record is from before hash-chaining, so no chain check covers it.', he: 'רשומה זו קודמת לשרשרת הגיבוב, ולכן אף בדיקת שרשרת אינה מכסה אותה.' },
  { key: 'trail.whatTrail', en: 'the audit trail', he: 'יומן הביקורת' },
  { key: 'trail.kicker', en: 'Audit stream', he: 'רצף ביקורת' },
  { key: 'trail.title', en: 'Audit Trail', he: 'יומן ביקורת' },
  { key: 'trail.subtitle', en: 'Continuous cryptographic observability of legal and fiscal vectors.', he: 'מעקב רציף ומאובטח אחר כל שינוי משפטי וכספי.' },
  { key: 'trail.search', en: 'Search history', he: 'חיפוש בהיסטוריה' },
  { key: 'trail.searchPlaceholder', en: 'Search history...', he: 'חיפוש בהיסטוריה...' },
  { key: 'trail.exportLabel', en: 'Export Core', he: 'ייצוא היומן' },
  { key: 'trail.export', en: 'Export', he: 'ייצוא' },
  { key: 'trail.noMatch', en: 'Nothing matches the search', he: 'אין תוצאות לחיפוש' },
  { key: 'trail.empty', en: 'No activity yet', he: 'אין עדיין פעילות' },
  { key: 'trail.noMatchHelp', en: 'Try other words, or clear the search.', he: 'נסו מילים אחרות או נקו את החיפוש.' },
  { key: 'trail.emptyHelp', en: 'Every change to the books (who, what, when) is listed here as soon as it happens.', he: 'כל שינוי בספרים (מי, מה ומתי) מופיע כאן מיד כשהוא קורה.' },
  { key: 'trail.clear', en: 'Clear the search', he: 'ניקוי החיפוש' },
  { key: 'trail.na', en: 'N/A', he: 'לא זמין' },
]);
