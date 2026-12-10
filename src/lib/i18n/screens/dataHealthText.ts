import { screenTextPart } from '../screenTextPart';

/** G-6: the Data health screen (its frame; each check's own words come from src/lib/dataChecks.ts). */
export const DATA_HEALTH_TEXT = screenTextPart('forensics', [
  { key: 'health.severity.high', en: 'Fix now', he: 'לתקן עכשיו' },
  { key: 'health.severity.medium', en: 'Check soon', he: 'לבדוק בקרוב' },
  { key: 'health.severity.low', en: 'Worth a look', he: 'כדאי להציץ' },
  { key: 'health.nightly.told', en: 'Owners and accountants are told about new serious problems.', he: 'בעלים ורואי חשבון מקבלים הודעה על בעיות חמורות חדשות.' },
  { key: 'health.nightly.never', en: 'The server also checks the whole ledger every night. {told}', he: 'השרת בודק גם את כל הספרים בכל לילה. {told}' },
  { key: 'health.nightly.nothing', en: 'nothing to fix', he: 'אין מה לתקן' },
  { key: 'health.nightly.found', en: '{high} serious, {medium} to look at, {low} minor', he: '{high} חמורות, {medium} לבדיקה, {low} קלות' },
  { key: 'health.nightly.last', en: 'Last nightly check of the whole ledger: {when}, {found}. {told}', he: 'הבדיקה הלילית האחרונה של כל הספרים: {when}, {found}. {told}' },
  { key: 'health.title', en: 'Data health', he: 'בריאות הנתונים' },
  { key: 'health.subtitle', en: '{count} checks on your books: entries that don\'t balance, duplicate numbers, missing accounts, wrong dates and more. Updated as you work.', he: '{count} בדיקות על הספרים שלך: פקודות לא מאוזנות, מספרים כפולים, חשבונות חסרים, תאריכים שגויים ועוד. מתעדכן תוך כדי עבודה.' },
  { key: 'health.show', en: 'Show', he: 'הצגה' },
  { key: 'health.all', en: 'All ({count})', he: 'הכל ({count})' },
  { key: 'health.whatRecords', en: 'your records to check', he: 'הרשומות לבדיקה' },
  { key: 'health.clean', en: 'Everything checks out', he: 'הכל תקין' },
  { key: 'health.cleanHelp', en: 'All {count} checks passed on the records loaded.', he: 'כל {count} הבדיקות עברו על הרשומות שנטענו.' },
  { key: 'health.open', en: 'Open', he: 'פתיחה' },
  { key: 'health.more', en: 'and {count} more', he: 'ועוד {count}' },
]);
