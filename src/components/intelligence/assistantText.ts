import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { fillOnboarding } from '../../lib/i18n/stringTable';
import { ServerCommandError } from '../../lib/runCommand';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';
import { formatDate } from '../../lib/utils';
import { assistantReview } from '../../locales/areas/assistant-review';
import type assistantReviewEnglish from '../../locales/en/assistant-review.json';
import { useArea } from '../../locales/useArea';

/**
 * A-286: every string on the assistant screens (the chat panel, the drafts it lists, the drafts review screen,
 * memory settings) in English and Hebrew, chosen by the reader's language (Accessibility & language).
 * Words follow the app's glossary: הספרים for the books, טיוטה for a draft, חשבון ספק for a bill, סביבת עבודה
 * for a workspace, and the plural address the rest of the app uses. The name "Flo" and "AI" are not translated.
 * What the server or the model writes (an answer, a step's preview, a record's name) is shown as written.
 */
const hebrew = {
  // the chat panel
  'Flo · your AI assistant': 'Flo · עוזר ה-AI שלכם',
  'Ask Flo': 'שאלו את Flo',
  'Sign in and select a workspace to use the assistant.': 'היכנסו ובחרו סביבת עבודה כדי להשתמש בעוזר.',
  'Could not read the available drafts.': 'לא ניתן לקרוא את הטיוטות הזמינות.',
  'Could not load the assistant.': 'לא ניתן לטעון את העוזר.',
  'The draft was opened but its ID was not returned. Check Assistant drafts before trying again.': 'הטיוטה נפתחה אך המזהה שלה לא הוחזר. בדקו את טיוטות העוזר לפני שתנסו שוב.',
  'Could not open a draft.': 'לא ניתן לפתוח טיוטה.',
  '{reason} Check Assistant drafts before trying again.': '{reason} בדקו את טיוטות העוזר לפני שתנסו שוב.',
  'Open this page in a new tab. Return to this tab to continue your current work.': 'פתחו את הדף בכרטיסייה חדשה. חזרו לכרטיסייה זו כדי להמשיך בעבודה.',
  'Capture or enter page text to share, or turn page sharing off.': 'קלטו או הקלידו טקסט מהדף לשיתוף, או כבו את שיתוף הדף.',
  'Your question and shared page text are too long together. Shorten one before sending.': 'השאלה והטקסט מהדף ארוכים מדי יחד. קצרו אחד מהם לפני השליחה.',
  'You have three open drafts. Review or close one before asking for more changes.': 'יש לכם שלוש טיוטות פתוחות. בדקו או סגרו אחת לפני שתבקשו שינויים נוספים.',
  'The connection dropped. Flo is still answering; the answer will appear here when you are back online.': 'החיבור נותק. Flo עדיין עונה; התשובה תופיע כאן כשתחזרו לרשת.',
  'The assistant could not finish this answer.': 'העוזר לא הצליח להשלים את התשובה.',
  'The assistant could not answer.': 'העוזר לא הצליח לענות.',
  '{reason} A draft may have been created; check Assistant drafts before retrying.': '{reason} ייתכן שנוצרה טיוטה; בדקו את טיוטות העוזר לפני ניסיון חוזר.',
  'That file is too large. Attach a photo or PDF under 10 MB.': 'הקובץ גדול מדי. צרפו תמונה או קובץ PDF קטן מ-10 מגה-בייט.',
  'Flo could not read that document. Try a clearer photo, or type the details.': 'Flo לא הצליח לקרוא את המסמך. נסו תמונה ברורה יותר, או הקלידו את הפרטים.',
  'Could not select this draft automatically. Open Assistant drafts from All tools and select the draft there.': 'לא ניתן לבחור את הטיוטה אוטומטית. פתחו את טיוטות העוזר מתוך כל הכלים ובחרו בה שם.',
  'Ask about your books or request a draft. Review drafts before they change your books. Employee records and payroll drafts are unavailable to the assistant; other record details and reports are limited.': 'שאלו על הספרים או בקשו טיוטה. בדקו כל טיוטה לפני שהיא משנה את הספרים. רשומות עובדים וטיוטות שכר אינן זמינות לעוזר; פרטי רשומות ודוחות אחרים מוגבלים.',
  'Ask about the live books. Viewers cannot create drafts or change the books. Employee records are unavailable; other record details are limited.': 'שאלו על הספרים כפי שהם עכשיו. צופים אינם יכולים ליצור טיוטות או לשנות את הספרים. רשומות עובדים אינן זמינות; פרטי רשומות אחרים מוגבלים.',
  'Assistant drafts (new tab)': 'טיוטות העוזר (כרטיסייה חדשה)',
  'Assistant drafts': 'טיוטות העוזר',
  'Flo follows this chat. To remember it in later chats too, turn on memory in Flo settings. Check AI answers before acting.': 'Flo עוקב אחרי השיחה הזו. כדי שיזכור אותה גם בשיחות הבאות, הפעילו זיכרון בהגדרות Flo. בדקו תשובות AI לפני שתפעלו לפיהן.',
  'Flo settings': 'הגדרות Flo',
  'More AI settings': 'עוד הגדרות AI',
  'How this assistant works': 'איך העוזר עובד',
  'Drafts open in a new tab so this page stays open. Check the workspace and choose the matching draft ID there.': 'טיוטות נפתחות בכרטיסייה חדשה כדי שהדף הזה יישאר פתוח. בדקו שם את סביבת העבודה ובחרו את מזהה הטיוטה המתאים.',
  'The assistant cannot see page content unless you choose to share text below. It does not read form values.': 'העוזר אינו רואה את תוכן הדף אלא אם תבחרו לשתף טקסט למטה. הוא אינו קורא ערכים שהוקלדו בטפסים.',
  'For a page shortcut, try {first} or {second}; it opens in a new tab.': 'לקיצור דרך לדף, כתבו באנגלית {first} או {second}; הדף ייפתח בכרטיסייה חדשה.',
  'Retry loading assistant': 'ניסיון נוסף לטעינת העוזר',
  'Loading assistant…': 'טוען את העוזר…',
  'Draft workspace': 'סביבת הטיוטה',
  '{opened} · {count} pending · {id}': '{opened} · {count} ממתינים · {id}',
  'Open another draft': 'פתיחת טיוטה נוספת',
  'Start assistant': 'הפעלת העוזר',
  'Refresh drafts': 'רענון הטיוטות',
  'You have three open drafts. Review or close one before opening another.': 'יש לכם שלוש טיוטות פתוחות. בדקו או סגרו אחת לפני שתפתחו נוספת.',
  'Your question': 'השאלה שלכם',
  'Ask about your books, or describe a draft…': 'שאלו על הספרים, או תארו טיוטה…',
  'Ask about your books…': 'שאלו על הספרים…',
  'Share page text with the assistant': 'שיתוף טקסט מהדף עם העוזר',
  'Optional: capture up to {limit} characters of visible page text, then review or edit it before sending. Capture again if the page changes. Text is sent with your question and may be processed by the AI provider. Form values are not captured. Remove anything sensitive; masking is not guaranteed.': 'לא חובה: קלטו עד {limit} תווים של טקסט גלוי מהדף, ואז בדקו או ערכו אותו לפני השליחה. קלטו שוב אם הדף משתנה. הטקסט נשלח עם השאלה ועשוי לעבור עיבוד אצל ספק ה-AI. ערכים שהוקלדו בטפסים אינם נקלטים. הסירו כל דבר רגיש; ההסתרה אינה מובטחת.',
  'Capture page text': 'קליטת טקסט מהדף',
  'Capture highlighted text': 'קליטת הטקסט המסומן',
  'Page text to share': 'טקסט מהדף לשיתוף',
  'No eligible page text was found. You can type the relevant context here.': 'לא נמצא בדף טקסט שאפשר לשתף. אפשר להקליד כאן את ההקשר הרלוונטי.',
  'Send question': 'שליחת השאלה',
  'Attach a receipt or bill': 'צירוף קבלה או חשבון ספק',
  'Flo reads the document into your question so you can check it before sending. The file is sent to the AI provider to be read; nothing is saved until you accept a drafted change.': 'Flo קורא את המסמך לתוך השאלה כדי שתוכלו לבדוק אותה לפני השליחה. הקובץ נשלח לספק ה-AI לקריאה; דבר אינו נשמר עד שתאשרו שינוי שנוסח.',

  // one message and the empty chat
  'You:': 'אתם:',
  // FLO-Q feedback dialog
  'Rate this answer': 'דירוג התשובה',
  'How was this answer?': 'איך הייתה התשובה?',
  'Helpful': 'מועילה',
  'Not helpful': 'לא מועילה',
  'Thanks for the feedback': 'תודה על המשוב',
  'Thank you': 'תודה',
  'Your rating was saved. Thank you.': 'הדירוג נשמר. תודה.',
  'Your report was sent. Reference:': 'הדיווח נשלח. מספר אסמכתא:',
  'We may reply in the support case. Only what you ticked was sent.': 'אולי נשיב בקריאת התמיכה. רק מה שסימנתם נשלח.',
  'Done': 'סיום',
  'Rating': 'דירוג',
  'What went wrong?': 'מה לא היה תקין?',
  'Anything else? (optional)': 'משהו נוסף? (לא חובה)',
  'What may support see?': 'מה התמיכה רשאית לראות?',
  'This workspace does not allow sharing book content with support.': 'סביבת העבודה הזו אינה מאפשרת שיתוף תוכן הספרים עם התמיכה.',
  'Technical details (model, timings, checks — no book content)': 'פרטים טכניים (מודל, זמנים, בדיקות — בלי תוכן הספרים)',
  'Your question and Flo’s answer (cleaned before it is sent)': 'השאלה שלכם והתשובה של Flo (מנוקות לפני השליחה)',
  'Preview (cleaned on the server before storage)': 'תצוגה מקדימה (מנוקה בשרת לפני שמירה)',
  'Flo:': 'Flo:',
  'Cancel': 'ביטול',
  'Send': 'שליחה',
  'Sending…': 'שולח…',
  'The feedback could not be sent.': 'לא ניתן לשלוח את המשוב.',
  'Flo data settings': 'הגדרות נתונים של Flo',
  'Answers kept for quality': 'תשובות שנשמרות לצורכי איכות',
  'Default for my plan': 'ברירת המחדל של התוכנית',
  'On: keep cleaned diagnostics': 'פועל: שמירת אבחון מנוקה',
  'Off: keep metadata only': 'כבוי: שמירת מטא-נתונים בלבד',
  'On the free plan, each answer is stored cleaned (names, dates and amounts replaced) for 30 days. On a paid plan only metadata is kept unless you choose On or report a specific answer. Reporting an answer always shares that answer’s cleaned diagnostics.': 'בתוכנית החינמית כל תשובה נשמרת מנוקה (שמות, תאריכים וסכומים מוחלפים) ל-30 יום. בתוכנית בתשלום נשמרים מטא-נתונים בלבד, אלא אם תבחרו פועל או תדווחו על תשובה מסוימת. דיווח על תשובה תמיד משתף את האבחון המנוקה שלה.',
  'Who may share book content with support': 'מי רשאי לשתף תוכן הספרים עם התמיכה',
  'Anyone with a writing role': 'כל מי שיש לו תפקיד כתיבה',
  'Owners and accountants only': 'בעלים ורואי חשבון בלבד',
  'Nobody': 'אף אחד',
  'Only an owner or accountant can change this.': 'רק בעלים או רואה חשבון יכולים לשנות זאת.',
  'The data settings could not be loaded.': 'לא ניתן לטעון את הגדרות הנתונים.',
  'The setting could not be saved.': 'לא ניתן לשמור את ההגדרה.',
  'Saved.': 'נשמר.',
  'Copy this answer': 'העתקת התשובה',
  'Copied': 'הועתק',
  'Open {page} in a new tab': 'פתיחת {page} בכרטיסייה חדשה',
  'Open {record} in a new tab': 'פתיחת {record} בכרטיסייה חדשה',
  'Answer, scrolls': 'תשובה, ניתנת לגלילה',
  'From your books': 'מהספרים שלכם',
  'Calculated from your records, no AI. The figures are exact.': 'חושב מהרשומות שלכם, בלי AI. המספרים מדויקים.',
  'AI is off': 'ה-AI כבוי',
  'No AI was used and nothing was charged. AI answers can be turned on in Settings → AI assistant.': 'לא נעשה שימוש ב-AI ולא חויבתם. אפשר להפעיל תשובות AI בהגדרות ← עוזר AI.',
  'Shortcut': 'קיצור דרך',
  'Opens a page for you. Not an AI answer.': 'פותח עבורכם דף. זו לא תשובת AI.',
  'AI answer': 'תשובת AI',
  'Written by AI using your books. Check important figures before you rely on them.': 'נכתב על ידי AI על סמך הספרים שלכם. בדקו מספרים חשובים לפני שתסתמכו עליהם.',
  "Hi, I'm Flo. Ask me about your books.": 'שלום, אני Flo. שאלו אותי על הספרים שלכם.',
  'Every answer shows where it came from:': 'כל תשובה מראה מאיפה היא הגיעה:',
  'means calculated exactly with no AI;': 'פירושו שהתשובה חושבה במדויק בלי AI;',
  'means an AI model wrote it, so check important figures.': 'פירושו שמודל AI כתב אותה, לכן בדקו מספרים חשובים.',
  'Try asking': 'נסו לשאול',
  'What should I do today?': 'מה כדאי לי לעשות היום?',
  'Who owes me money?': 'מי חייב לי כסף?',
  'What is my cash balance?': 'מה יתרת המזומנים שלי?',
  'Why is my profit lower than last month?': 'למה הרווח שלי נמוך מהחודש שעבר?',
  'Create an invoice for Acme for 2 hours of consulting': 'הפקת חשבונית ל-Acme על שעתיים של ייעוץ',
  'Which bills are due this week?': 'אילו חשבונות ספק לתשלום השבוע?',
  'Flo is thinking': 'Flo חושב',

  // the drafted changes in the chat
  'The draft could not be read': 'לא ניתן לקרוא את הטיוטה',
  'Changes Flo drafted': 'שינויים ש-Flo ניסח',
  'Waiting for you: 1 change': 'ממתין לכם: שינוי אחד',
  'Waiting for you: {count} changes': 'ממתינים לכם: {count} שינויים',
  'Accept all': 'אישור הכול',
  'Nothing changes in your books until you accept.': 'שום דבר לא משתנה בספרים עד שתאשרו.',
  'Accepting a change also accepts the earlier changes it depends on.': 'אישור שינוי מאשר גם את השינויים הקודמים שהוא תלוי בהם.',
  "Could not load Flo's changes. Anything Flo drafted is still saved.": 'לא ניתן לטעון את השינויים של Flo. כל מה ש-Flo ניסח עדיין שמור.',
  'Try again': 'ניסיון נוסף',
  'The books changed since Flo drafted this. Check it before accepting.': 'הספרים השתנו מאז ש-Flo ניסח זאת. בדקו לפני שתאשרו.',
  'Nothing was applied: this change can no longer be made. Remove it, or ask Flo to draft it again.': 'דבר לא בוצע: כבר אי אפשר לבצע את השינוי הזה. הסירו אותו, או בקשו מ-Flo לנסח אותו מחדש.',
  'Nothing was applied: this change can no longer be made ({reason}). Remove it, or ask Flo to draft it again.': 'דבר לא בוצע: כבר אי אפשר לבצע את השינוי הזה ({reason}). הסירו אותו, או בקשו מ-Flo לנסח אותו מחדש.',
  'Dated {day}': 'בתאריך {day}',
  'Posting lines': 'שורות הרישום',
  'Accept': 'אישור',
  'Remove': 'הסרה',
  'Confirm a high-risk change': 'אישור שינוי בסיכון גבוה',
  'Apply this change': 'ביצוע השינוי',
  'Not now': 'לא עכשיו',

  // memory
  'Memory settings could not be loaded.': 'לא ניתן לטעון את הגדרות הזיכרון.',
  'The memory setting could not be saved.': 'לא ניתן לשמור את הגדרת הזיכרון.',
  'The saved conversation could not be exported.': 'לא ניתן לייצא את השיחה השמורה.',
  'Delete every saved message with Flo in this workspace? This cannot be undone.': 'למחוק כל הודעה שנשמרה עם Flo בסביבת העבודה הזו? אי אפשר לבטל זאת.',
  'The saved conversation could not be deleted.': 'לא ניתן למחוק את השיחה השמורה.',
  'Memory: on ({count} saved messages)': 'זיכרון: פעיל ({count} הודעות שמורות)',
  'Memory: off': 'זיכרון: כבוי',
  'Memory (off unless you turn it on)': 'זיכרון (כבוי אלא אם תפעילו אותו)',
  'Remember conversations across sessions': 'זכירת שיחות בין כניסות',
  "Off by default. When on, your questions and Flo's answers in this workspace are saved for you only, so you can say “continue what we were doing yesterday”. Remembered messages are history, not permission: every change still needs your review. Keys and card numbers are removed before saving. Messages are kept {days} days.": 'כבוי כברירת מחדל. כשהוא פעיל, השאלות שלכם והתשובות של Flo בסביבת העבודה הזו נשמרות עבורכם בלבד, כך שאפשר לומר “נמשיך במה שעשינו אתמול”. הודעות שנשמרו הן היסטוריה, לא הרשאה: כל שינוי עדיין דורש את בדיקתכם. מפתחות ומספרי כרטיסים מוסרים לפני השמירה. ההודעות נשמרות {days} ימים.',
  'Cost: each question may send up to about {tokens} extra tokens of history, which uses more AI credits. Shortening old messages happens on the server without an AI call, so it costs nothing extra.': 'עלות: כל שאלה עשויה לשלוח עד כ-{tokens} טוקנים נוספים של היסטוריה, וזה צורך יותר קרדיטים של AI. קיצור הודעות ישנות נעשה בשרת בלי קריאה ל-AI, ולכן אינו עולה דבר.',
  'Shorten messages older than': 'קיצור הודעות שנשלחו לפני יותר מ-',
  '1 day': 'יום אחד',
  '{count} days': '{count} ימים',
  'or when history passes': 'או כשההיסטוריה עוברת את',
  '{count}k tokens': '{count} אלף טוקנים',
  'Shortened messages stay saved word for word; only what Flo sees is shorter.': 'הודעות מקוצרות נשארות שמורות מילה במילה; רק מה ש-Flo רואה קצר יותר.',
  'Export saved messages': 'ייצוא ההודעות השמורות',
  'Delete saved messages': 'מחיקת ההודעות השמורות',

  // the floating panel
  'Drag to move, or use arrow keys': 'גררו כדי להזיז, או השתמשו במקשי החצים',
  '{title} — Move assistant; use arrow keys': '{title} — הזזת העוזר; השתמשו במקשי החצים',
  'Make assistant smaller': 'הקטנת העוזר',
  'Make assistant bigger': 'הגדלת העוזר',
  'Minimize assistant': 'מזעור העוזר',

  // the drafts review screen
  'Ready to accept': 'מוכן לאישור',
  'Accepted': 'אושר',
  'Rejected': 'נדחה',
  'Books changed: recheck': 'הספרים השתנו: יש לבדוק שוב',
  'Could not be rebuilt': 'לא ניתן היה לבנות מחדש',
  'Undone': 'בוטל',
  'The sandbox could not be read': 'לא ניתן לקרוא את הטיוטה',
  'The trial balance could not be calculated': 'לא ניתן לחשב את מאזן הבוחן',
  'A requested draft selection cannot be restored. Please choose a draft from the list.': 'לא ניתן לשחזר את הטיוטה שנבחרה. בחרו טיוטה מהרשימה.',
  'The books changed since review. Look at the marked steps, then accept again.': 'הספרים השתנו מאז הבדיקה. עברו על הצעדים המסומנים, ואז אשרו שוב.',
  'Step removed from the draft': 'הצעד הוסר מהטיוטה',
  'Draft rejected': 'הטיוטה נדחתה',
  'Step undone': 'הצעד בוטל',
  'Sandbox opened': 'נפתחה טיוטה',
  'What the assistant proposed is kept apart from your books until you accept it. Each step is listed as it would be recorded; the books below are shown with the draft applied.': 'מה שהעוזר הציע נשמר בנפרד מהספרים עד שתאשרו אותו. כל צעד מוצג כפי שיירשם; הספרים למטה מוצגים כאילו הטיוטה כבר בוצעה.',
  'Sandbox': 'טיוטה',
  'Recheck': 'בדיקה מחדש',
  'Open a sandbox': 'פתיחת טיוטה',
  "Sign in to a workspace to see the assistant's drafts.": 'היכנסו לסביבת עבודה כדי לראות את הטיוטות של העוזר.',
  'No open draft. The assistant opens one when it proposes work, or open one yourself.': 'אין טיוטה פתוחה. העוזר פותח אחת כשהוא מציע עבודה, או שתפתחו אחת בעצמכם.',
  'This draft expires {when}. Unaccepted steps are deleted then.': 'תוקף הטיוטה פג ב-{when}. צעדים שלא אושרו יימחקו אז.',
  'Steps': 'צעדים',
  'Accept all ready steps': 'אישור כל הצעדים המוכנים',
  'Accept selected ({count})': 'אישור הנבחרים ({count})',
  'Remove selected': 'הסרת הנבחרים',
  'Reject the whole draft? Nothing is recorded.': 'לדחות את כל הטיוטה? שום דבר לא יירשם.',
  'Reject draft': 'דחיית הטיוטה',
  'Accepting a step also accepts the earlier steps it depends on. A step the books moved under since review must be opened and confirmed first.': 'אישור צעד מאשר גם את הצעדים הקודמים שהוא תלוי בהם. צעד שהספרים השתנו תחתיו מאז הבדיקה יש לפתוח ולאשר קודם.',
  'The draft is empty.': 'הטיוטה ריקה.',
  'Select {title}': 'בחירת {title}',
  'provisional {number}': 'מספר זמני {number}',
  'Undo': 'ביטול',
  'Changed since review': 'השתנה מאז הבדיקה',
  "The books moved under these steps, or the step could not be rebuilt on today's books. Each was re-run on the current books; accept it only after reading it again.": 'הספרים השתנו תחת הצעדים האלה, או שלא ניתן היה לבנות את הצעד מחדש על הספרים של היום. כל צעד הורץ מחדש על הספרים הנוכחיים; אשרו אותו רק אחרי שתקראו אותו שוב.',
  'rebuilt; the figures above are the current ones': 'נבנה מחדש; המספרים למעלה הם העדכניים',
  'The books with this applied': 'הספרים עם השינוי',
  "The trial balance as of today, calculated by the same report as the Reports tab, with the draft's steps included. Nothing here is recorded until you accept.": 'מאזן הבוחן נכון להיום, מחושב באותו דוח כמו בלשונית הדוחות, כולל צעדי הטיוטה. שום דבר כאן לא נרשם עד שתאשרו.',
  'Calculating…': 'מחשב…',
  'Trial balance with the draft applied': 'מאזן בוחן כולל הטיוטה',
  'Account': 'חשבון',
  'Debit': 'חובה',
  'Credit': 'זכות',
  'Total': 'סך הכול',
  'Total (out of balance)': 'סך הכול (לא מאוזן)',
  'This step is high-risk': 'הצעד הזה בסיכון גבוה',
  'It is applied on its own, and only after you confirm it here.': 'הוא מבוצע לבדו, ורק אחרי שתאשרו אותו כאן.',
  'Keep in the draft': 'השארה בטיוטה',
  'Apply this step': 'ביצוע הצעד',
  'Preview': 'תצוגה מקדימה',
  'Close': 'סגירה',

  // the server's refusals, by their code
  'The assistant is busy for this workspace. Try again in a moment.': 'העוזר עסוק כרגע בסביבת העבודה הזו. נסו שוב בעוד רגע.',
  'The assistant model is not configured. Questions the books answer directly still work.': 'מודל העוזר אינו מוגדר. שאלות שהספרים עונים עליהן ישירות עדיין עובדות.',
  'This workspace has used its assistant allowance for this month. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.': 'סביבת העבודה ניצלה החודש את מכסת העוזר הכלולה בתוכנית. שאלות שהספרים עונים עליהן ישירות (יתרות, סכומים, חשבונית לפי מספר) עדיין עובדות. כדי לשאול את העוזר עוד החודש, שדרגו את התוכנית בהגדרות ← חיוב ותוכנית; המכסה מתחדשת ב-1 לחודש.',
  'The answer could not be confirmed. Start a new turn to get a fresh answer.': 'לא ניתן לאשר שהתשובה נשמרה. יש להתחיל פעולה חדשה כדי לקבל תשובה חדשה.',
  'The turn may have drafted changes. Review the draft before starting another turn.': 'ייתכן שהפעולה יצרה טיוטות לשינויים. בדקו את הטיוטה לפני שתתחילו פעולה נוספת.',
  'This turn is in progress or was interrupted. Start a new turn.': 'הפעולה עדיין מתבצעת או שנקטעה. יש להתחיל פעולה חדשה.',
  'This answer has expired. Start a new turn to get a fresh answer.': 'פג תוקף התשובה. יש להתחיל פעולה חדשה כדי לקבל תשובה חדשה.',
  'This turn ID was already used for a different request or draft.': 'מזהה הפעולה כבר שימש לבקשה או לטיוטה אחרת. יש לבדוק את הטיוטה לפני שממשיכים.',
  'This draft needs a turn ID. Refresh and try again.': 'נדרש מזהה לפעולה בטיוטה. יש לרענן את האפליקציה ולנסות שוב.',
  'This draft has reached its turn limit. Open a new draft.': 'הטיוטה הגיעה למגבלת הפעולות. יש לבדוק אותה לפני שפותחים טיוטה חדשה.',
  'Stop voice input': 'הפסקת קלט קולי',
  // not "your question": that is the question box's own name, and a second match breaks finding it by label
  'Speak a question': 'דברו את השאלה',
  'Listening…': 'מקשיב…',
  'Speak': 'דבר',
  'Learn what Flo can and cannot do.': 'למדו מה פלו יכולה ומה לא.',
  'This draft is closed or has expired. Open it again from Assistant drafts, or start a new draft.': 'הטיוטה נסגרה או שפג תוקפה. פתחו אותה שוב מ"טיוטות העוזר", או התחילו טיוטה חדשה.',
} as const;

/**
 * The editable review's words (SBX-1) live in the text table, `src/locales/<language>/assistant-review.json`
 * (I18N-1). Screens keep asking for them by their English wording; this maps each one to its row.
 */
const REVIEW_ROWS = {
  'Accept all {count} ready · {amount}': 'review.acceptAllReady',
  'Ready': 'review.ready',
  'Needs your input': 'review.needsYourInput',
  'Duplicates': 'review.duplicates',
  'Separate confirmation': 'review.separateConfirmation',
  'Completed': 'review.completed',
  'Company': 'review.company',
  'Currency': 'review.currency',
  'Submitted by': 'review.submittedBy',
  'Source': 'review.source',
  'Last refreshed': 'review.lastRefreshed',
  'Payable': 'review.payable',
  'Paid': 'review.paid',
  'Cash effect': 'review.cashEffect',
  'No payment is made by accepting these bills.': 'review.noPaymentIsMadeByAccepting',
  'Amounts are from the proposed steps, not totals from the posted ledger.': 'review.amountsAreFromTheProposedSteps',
  'Amounts are from the accepted proposals, not totals from the posted ledger.': 'review.amountsAreFromTheAcceptedProposals',
  'Amounts are calculated from the accepted steps\' postings, not totals from the posted ledger.': 'review.amountsAreCalculatedFromTheAccepted',
  'Unavailable': 'review.unavailable',
  'Unavailable from these steps': 'review.unavailableFromTheseSteps',
  'The books changed since review. Review the changes, then try again.': 'review.theBooksChangedSinceReviewReview',
  'Delivery pending; check notifications': 'review.deliveryPendingCheckNotifications',
  'Delivery state not available': 'review.deliveryStateNotAvailable',
  'Choose project': 'review.chooseProject',
  'Choose {name}': 'review.choose',
  'Duplicate: same evidence as step {step}': 'review.duplicateSameEvidenceAsStep',
  'Probable duplicate of step {step}': 'review.probableDuplicateOfStep',
  'High-risk: confirm separately': 'review.highRiskConfirmSeparately',
  'Depends on an earlier step that is not ready': 'review.dependsOnAnEarlierStepThat',
  'Not selected': 'review.notSelected',
  'Not ready': 'review.notReady',
  'Accept selected {count} · {amount} · includes {prerequisites} prerequisites · {records} records, {steps} internal steps': 'review.acceptSelectedIncludesPrerequisitesRecordsInternal',
  'Selected rows will change': 'review.selectedRowsWillChange',
  'Excluded from this edit': 'review.excludedFromThisEdit',
  'Project': 'review.project',
  'Category': 'review.category',
  'Split lines': 'review.splitLines',
  'Line items': 'review.lineItems',
  'Split {number} category': 'review.splitCategory',
  'Split {number} amount': 'review.splitAmount',
  'Split {number} description': 'review.splitDescription',
  'Item {number} description': 'review.itemDescription',
  'Item {number} amount': 'review.itemAmount',
  'Unassigned': 'review.unassigned',
  'Apply to selected ({count})': 'review.applyToSelected',
  'Bulk edit': 'review.bulkEdit',
  'Edit': 'review.edit',
  'Save changes': 'review.saveChanges',
  'Saving…': 'review.saving',
  'Changes saved to the draft': 'review.changesSavedToTheDraft',
  'Save failed': 'review.saveFailed',
  'Unsaved changes — save or cancel before approving.': 'review.unsavedChangesSaveOrCancelBefore',
  'Move up': 'review.moveUp',
  'Move down': 'review.moveDown',
  'Move {title} up': 'review.moveUp2',
  'Move {title} down': 'review.moveDown2',
  'Receipt': 'review.receipt',
  'Accepted records': 'review.acceptedRecords',
  'Internal steps': 'review.internalSteps',
  'Skipped': 'review.skipped',
  'Decided {when}': 'review.decided',
  'Nothing was applied.': 'review.nothingWasApplied',
  'Delivery state': 'review.deliveryState',
  'No external delivery': 'review.noExternalDelivery',
  'Record {id}': 'review.record',
  'Original suggestion': 'review.originalSuggestion',
  'Source reference': 'review.sourceReference',
  'No editor is available for this step yet. Remove it, or ask the assistant to draft it again.': 'review.noEditorIsAvailableForThis',
  'Vendor': 'review.vendor',
  'Bill number': 'review.billNumber',
  'Bill date': 'review.billDate',
  'Due date': 'review.dueDate',
  'Amount': 'review.amount',
  'Customer': 'review.customer',
  'Invoice number': 'review.invoiceNumber',
  'Journal date': 'review.journalDate',
  'Description': 'review.description',
  'Debit or credit amount': 'review.debitOrCreditAmount',
  'The draft has unsaved changes.': 'review.theDraftHasUnsavedChanges',
  'Review summary': 'review.reviewSummary',
  'Before: no record in the books': 'review.beforeNoRecordInTheBooks',
  'After: {title}': 'review.after',
  'Evidence': 'review.evidence',
  'Edit {title}': 'review.edit2',
  'The source reference is kept as it was.': 'review.theSourceReferenceIsKeptAs',
  'Line {number}': 'review.line',
  'Save failed; your text is kept.': 'review.saveFailedYourTextIsKept',
  'No eligible step was ready to accept.': 'review.noEligibleStepWasReadyTo',
} as const;

export type AssistantString = keyof typeof hebrew | keyof typeof REVIEW_ROWS;
export type AssistantText = (en: AssistantString, values?: Record<string, string | number>) => string;

/** The text in one language, for code that runs outside a component. */
export const assistantTextIn = (language: UiLanguage): AssistantText =>
  (en, values = {}) => {
    const row = (REVIEW_ROWS as Record<string, keyof typeof assistantReviewEnglish | undefined>)[en];
    if (row) return assistantReview.t(row, values, language);
    return fillOnboarding(language === 'he' ? hebrew[en as keyof typeof hebrew] : en, values);
  };

/** A date in the reader's chosen format; in Hebrew, a format that spells an English month is shown as day/month/year. */
export function assistantDate(iso: string, language: UiLanguage): string {
  const shown = formatDate(iso);
  return language === 'he' && /[A-Za-z]/.test(shown) ? formatDate(iso, 'DD/MM/YYYY') : shown;
}

/** The text in the reader's language. */
export function useAssistantText(): AssistantText {
  // Downloads the review rows in the reader's language and re-draws when they arrive.
  useArea(assistantReview);
  return assistantTextIn(useUiLanguage());
}

/** The refusals the assistant's server sends, by code; their own wording is English only. */
const REFUSALS: Record<string, AssistantString> = {
  TURN_UNCERTAIN: 'The answer could not be confirmed. Start a new turn to get a fresh answer.',
  TURN_IN_PROGRESS: 'This turn is in progress or was interrupted. Start a new turn.',
  TURN_EXPIRED: 'This answer has expired. Start a new turn to get a fresh answer.',
  TURN_MISMATCH: 'This turn ID was already used for a different request or draft.',
  TURN_ID_REQUIRED: 'This draft needs a turn ID. Refresh and try again.',
  TURN_LIMIT: 'This draft has reached its turn limit. Open a new draft.',
  ASSISTANT_BUSY: 'The assistant is busy for this workspace. Try again in a moment.',
  ASSISTANT_MODEL_UNAVAILABLE: 'The assistant model is not configured. Questions the books answer directly still work.',
  ASSISTANT_LIMIT_REACHED: 'This workspace has used its assistant allowance for this month. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.',
  // Codex on #1163: an expired or closed draft is refused as SANDBOX_NOT_FOUND (src/server/commands/sandboxReview.ts,
  // src/server/routes/sandboxRoutes.ts); there is no separate "expired" code
  SANDBOX_NOT_FOUND: 'This draft is closed or has expired. Open it again from Assistant drafts, or start a new draft.',
};

/** Refusals whose server wording says nothing the reader can act on: our next step is shown in English too. */
const OWN_WORDS_IN_ENGLISH = new Set(['SANDBOX_NOT_FOUND']);

/**
 * What to say for a failure: a known refusal in the reader's language; in English, the server's own words
 * (they carry details such as the month); anything else as the error says it, or `fallback`.
 */
export function assistantErrorText(err: unknown, t: AssistantText, language: UiLanguage, fallback: AssistantString): string {
  const body = err instanceof ServerCommandError
    ? err.body as { code?: unknown; scope?: unknown; message?: unknown; error?: unknown } | undefined
    : undefined;
  const code = body?.code;
  if (code === 'TURN_UNCERTAIN') {
    const scope = body?.scope === 'sandbox' || body?.scope === 'live'
      ? body.scope
      : typeof body?.message === 'string' && /drafted changes|review the draft/i.test(body.message)
        ? 'sandbox'
        : undefined;
    if (scope === 'sandbox') {
      const fallbackSandbox = 'The turn may have drafted changes. Review the draft before starting another turn.';
      if (language === 'he') return t(fallbackSandbox);
      return typeof body?.message === 'string' && body.message ? body.message : t(fallbackSandbox);
    }
    if (scope === 'live') {
      const fallbackLive = 'The answer could not be confirmed. Start a new turn to get a fresh answer.';
      if (language === 'he') return t(fallbackLive);
      return typeof body?.message === 'string' && body.message ? body.message : t(fallbackLive);
    }
  }
  const known = typeof code === 'string' ? REFUSALS[code] : undefined;
  if (known && (language === 'he' || OWN_WORDS_IN_ENGLISH.has(String(code)))) return t(known);
  if (err instanceof ServerCommandError) {
    const said = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : '';
    return said || err.message || t(fallback);
  }
  // errors raised on this screen already carry translated words
  return err instanceof Error && err.message ? err.message : t(fallback);
}
