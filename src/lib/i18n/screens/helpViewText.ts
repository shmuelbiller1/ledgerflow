import { screenTextPart } from '../screenTextPart';

/** G-6: the Help & Guide screen (its frame; the guide articles keep their own EN/HE text). */
export const HELP_VIEW_TEXT = screenTextPart('help', [
  { key: 'helpView.title', en: 'Help & Operational Guide', he: 'מרכז עזרה ומדריכי הפעלה' },
  { key: 'helpView.subtitle', en: 'Standard operating procedures, workflows, and core architectural concepts', he: 'נהלי עבודה, תהליכים ומושגי יסוד של המערכת' },
  { key: 'helpView.notWorking', en: 'Something not working?', he: 'משהו לא עובד?' },
  { key: 'helpView.status', en: 'System status', he: 'מצב המערכת' },
  { key: 'helpView.searchLabel', en: 'Search guide and workflows', he: 'חיפוש במדריך ובתהליכים' },
  { key: 'helpView.searchPlaceholder', en: 'Search guide & workflows (EN / עברית)...', he: 'חיפוש במדריך ובתהליכים (EN / עברית)...' },
  { key: 'helpView.feedback', en: 'Send feedback', he: 'שליחת משוב' },
  { key: 'helpView.tab.workflows', en: 'Workflows', he: 'תהליכי עבודה' },
  { key: 'helpView.tab.howTo', en: 'How-to ({count} EN/HE)', he: 'מדריכי הפעלה ({count} עב/אנ)' },
  { key: 'helpView.tab.firstMonth', en: 'First month & demo', he: 'חודש ראשון ודמו' },
  { key: 'helpView.tab.screens', en: 'All screens', he: 'כל המסכים' },
  { key: 'helpView.tab.mainPath', en: 'Main path', he: 'המסלול הראשי' },
  { key: 'helpView.tab.a11y', en: 'Accessibility & language', he: 'נגישות ושפה' },
  { key: 'helpView.tour', en: 'Take the tour', he: 'סיור מודרך' },
  { key: 'helpView.steps', en: 'Step-by-Step Instructions', he: 'הוראות שלב אחר שלב' },
  { key: 'helpView.tips', en: 'Important Operational Tips', he: 'טיפים חשובים לעבודה' },
  { key: 'helpView.needHelp', en: 'Need more help? Open a Support Ticket', he: 'צריכים עוד עזרה? פתחו פנייה לתמיכה' },
  { key: 'helpView.library.title', en: '{count} Step-by-Step How-To Articles (English & עברית)', he: '{count} מדריכי הפעלה קצרים (עברית ואנגלית)' },
  { key: 'helpView.library.count', en: '{shown} of {total} articles · {screens} bilingual screen manuals', he: '{shown} מתוך {total} מדריכים · {screens} מדריכי מסך דו־לשוניים' },
  { key: 'helpView.library.open', en: 'Open screen', he: 'פתיחת המסך המתאים' },
]);
