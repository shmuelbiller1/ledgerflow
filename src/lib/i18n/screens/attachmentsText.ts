import { screenTextPart } from '../screenTextPart';

/** G-6 round 2: the Files panel on every record page (shared). */
export const ATTACHMENTS_TEXT = screenTextPart('transactions', [
  { key: 'attach.region', en: 'Files of {label}', he: 'קבצים של {label}' },
  { key: 'attach.title', en: 'Files', he: 'קבצים' },
  { key: 'attach.busy', en: 'Attaching…', he: 'מצרף…' },
  { key: 'attach.choose', en: 'Choose files', he: 'בחירת קבצים' },
  { key: 'attach.input', en: 'Attach files to {label}', he: 'צירוף קבצים אל {label}' },
  { key: 'attach.drop', en: 'Drop files to attach to {label}', he: 'שחררו קבצים כדי לצרף אותם אל {label}' },
  { key: 'attach.dropHelp', en: 'Drop files here, or choose files. PDFs, JPEG, PNG and WebP can be previewed. Up to {size} each.', he: 'שחררו קבצים כאן או בחרו קבצים. אפשר להציג תצוגה מקדימה של PDF, JPEG, PNG ו־WebP. עד {size} לקובץ.' },
  { key: 'attach.loadError', en: 'The files could not be loaded:', he: 'לא ניתן לטעון את הקבצים:' },
  { key: 'attach.retry', en: 'Try again', he: 'לנסות שוב' },
  { key: 'attach.unavailable', en: 'The file list is unavailable.', he: 'רשימת הקבצים אינה זמינה.' },
  { key: 'attach.loading', en: 'Loading files…', he: 'טוען קבצים…' },
  { key: 'attach.noWorkspace', en: 'Files are unavailable without a workspace.', he: 'קבצים אינם זמינים ללא סביבת עבודה.' },
  { key: 'attach.none', en: 'No files yet.', he: 'אין עדיין קבצים.' },
  { key: 'attach.noneHelp', en: 'Attach a contract, a PDF or a photo (up to {size} each).', he: 'צרפו חוזה, PDF או תמונה (עד {size} לקובץ).' },
  { key: 'attach.previewOf', en: 'Preview {name}', he: 'תצוגה מקדימה של {name}' },
  { key: 'attach.preview', en: 'Preview', he: 'תצוגה מקדימה' },
  { key: 'attach.download', en: 'Download {name}', he: 'הורדת {name}' },
  { key: 'attach.noLink', en: 'File link unavailable', he: 'קישור הקובץ אינו זמין' },
  { key: 'attach.remove', en: 'Remove {name}', he: 'הסרת {name}' },
  { key: 'attach.closePreview', en: 'Close file preview', he: 'סגירת התצוגה המקדימה' },
  { key: 'attach.previewOnly', en: 'Preview only; the original file remains attached to this record.', he: 'תצוגה מקדימה בלבד; הקובץ המקורי נשאר מצורף לרשומה.' },
]);
