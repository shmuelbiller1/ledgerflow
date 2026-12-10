import { screenTextPart } from '../screenTextPart';

/** G-6: the Settings screen (its frame; each section keeps its own words). */
export const SETTINGS_TEXT = screenTextPart('settings', [
  { key: 'settings.title', en: 'Settings', he: 'הגדרות' },
  { key: 'settings.description', en: 'Manage your workspace, appearance, backups and integrations.', he: 'ניהול סביבת העבודה, המראה, הגיבויים והחיבורים.' },
  { key: 'settings.searchLabel', en: 'Search settings', he: 'חיפוש בהגדרות' },
  { key: 'settings.searchPlaceholder', en: 'Find a setting', he: 'איתור הגדרה' },
  { key: 'settings.whatBooks', en: 'settings that read your books', he: 'הגדרות שקוראות את הספרים שלך' },
  { key: 'settings.sections', en: 'Settings sections', he: 'אזורי ההגדרות' },
  { key: 'settings.found', en: '{count} settings found', he: 'נמצאו {count} הגדרות' },
  { key: 'settings.noMatch', en: 'No settings match your search.', he: 'אין הגדרות שתואמות לחיפוש.' },
  { key: 'settings.pageStays', en: 'Your current page stays open.', he: 'הדף הנוכחי נשאר פתוח.' },
  { key: 'settings.clearSearch', en: 'Clear search', he: 'ניקוי החיפוש' },
  { key: 'settings.sectionRegion', en: '{section} settings', he: 'הגדרות {section}' },
  { key: 'settings.loading', en: 'Loading settings…', he: 'טוען הגדרות…' },
  { key: 'settings.group.workspace', en: 'Workspace', he: 'סביבת עבודה' },
  { key: 'settings.group.accounting', en: 'Accounting', he: 'חשבונאות' },
  { key: 'settings.group.documents', en: 'Documents & sales', he: 'מסמכים ומכירות' },
  { key: 'settings.group.automation', en: 'Automation', he: 'אוטומציה' },
  { key: 'settings.group.data', en: 'Data & developer', he: 'נתונים ומפתחים' },
]);
