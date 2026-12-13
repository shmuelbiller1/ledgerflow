import { screenTextPart } from '../screenTextPart';

/** G-6: the Audit Trail screen. */
export const AUDIT_TRAIL_TEXT = screenTextPart('forensics', [
  { key: 'trail.system', en: 'SYSTEM', he: 'מערכת' },
  { key: 'trail.payload', en: 'Payload Context', he: 'פרטי האירוע' },
  { key: 'trail.fingerprint', en: 'Session Fingerprint', he: 'טביעת השיחה' },
  { key: 'trail.entityId', en: 'Entity ID', he: 'מזהה הרשומה' },
  { key: 'trail.targetId', en: 'Target ID', he: 'מזהה היעד' },
  { key: 'trail.chained', en: 'Hash-chained audit record {seq}. If it is edited, or a record between it and the next one is removed, the chain check fails (Settings, Security, Audit evidence pack). The check cannot show records removed from the start or the end.', he: 'רשומת ביקורת בשרשרת גיבוב, מספר {seq}. אם היא תשונה, או שתימחק רשומה בינה לבין הבאה, בדיקת השרשרת תיכשל (הגדרות, אבטחה, חבילת ראיות לביקורת). הבדיקה אינה מגלה רשומות שנמחקו מההתחלה או מהסוף.' },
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
