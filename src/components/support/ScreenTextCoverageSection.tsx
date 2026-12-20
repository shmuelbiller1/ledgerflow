import React, { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { ScanText } from 'lucide-react';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import {
  fetchScreenTextReport,
  screenCoverageFindings,
  screenCoverageRows,
  type CompactScreenTextReport,
  type ScreenCoverageRow,
} from '../../lib/i18n/screenTextCoverage';

/**
 * G-22: whole-screen coverage. The catalogue check above sees only the strings already in a table; this lists
 * the English each screen still writes into its code, from the list the build makes (scripts/screen-text-coverage.ts).
 * It is fetched when asked for, not when Help opens: about 100 KB the reader rarely needs.
 */
interface Props {
  language: 'en' | 'he';
  /** For tests; the app reads the list the build wrote beside it. */
  load?: () => Promise<CompactScreenTextReport>;
}

type State =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; report: CompactScreenTextReport };

const pick = (language: 'en' | 'he', en: string, he: string) => (language === 'he' ? he : en);

export default function ScreenTextCoverageSection({ language, load = fetchScreenTextReport }: Props) {
  const [status, setStatus] = useState<State>({ state: 'idle' });
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const report = status.state === 'ready' ? status.report : undefined;
  const rows = useMemo(() => (report ? screenCoverageRows(report) : []), [report]);
  const clean = rows.filter(row => row.untranslated === 0).length;
  const total = rows.reduce((sum, row) => sum + row.untranslated, 0);

  const run = () => {
    setStatus({ state: 'loading' });
    load().then(next => setStatus({ state: 'ready', report: next }), () => setStatus({ state: 'error' }));
  };

  const columns = useMemo<ColumnDef<ScreenCoverageRow, unknown>[]>(() => [
    { id: 'screen', header: pick(language, 'Screen', 'מסך'), accessorFn: row => row.screenId, cell: ({ row: { original } }) => (
      <span><bdi className="font-mono text-xs">{original.screenId}</bdi><span className="block text-xs text-[var(--muted)]"><bdi>{original.entry}</bdi></span></span>
    ) },
    { id: 'untranslated', header: pick(language, 'English in code', 'אנגלית בקוד'), accessorFn: row => row.untranslated, cell: ({ row: { original } }) => <span className="tabular-nums">{original.untranslated}</span> },
    { id: 'in-entry', header: pick(language, 'In its own file', 'בקובץ המסך'), accessorFn: row => row.inEntry, cell: ({ row: { original } }) => <span className="tabular-nums">{original.inEntry}</span> },
    { id: 'files', header: pick(language, 'Files', 'קבצים'), accessorFn: row => row.filesWithText, cell: ({ row: { original } }) => <span className="tabular-nums">{original.filesWithText}</span> },
    { id: 'inline', header: pick(language, 'Translated in place', 'מתורגם במקום'), accessorFn: row => row.inline, cell: ({ row: { original } }) => <span className="tabular-nums">{original.inline}</span> },
    { id: 'actions', header: pick(language, 'Strings', 'מחרוזות'), enableSorting: false, cell: ({ row: { original } }) => original.untranslated > 0 ? (
      <button type="button" className="min-h-11 px-3 rounded-lg text-xs font-medium border border-[var(--line)]" aria-expanded={open === original.screenId}
        aria-label={`${pick(language, 'Show the strings of', 'הצגת המחרוזות של')} ${original.screenId}`}
        onClick={() => setOpen(current => (current === original.screenId ? null : original.screenId))}>
        {open === original.screenId ? pick(language, 'Hide', 'הסתרה') : pick(language, 'Show', 'הצגה')}
      </button>
    ) : null },
  ], [language, open]);

  return (
    <section aria-labelledby="screen-text-coverage-heading" data-testid="screen-text-coverage" className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4">
      <div>
        <h3 id="screen-text-coverage-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
          <ScanText className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
          {pick(language, 'Whole-screen coverage: English still in the code', 'כיסוי מסכים מלא: אנגלית שעדיין כתובה בקוד')}
        </h3>
        <p className="text-xs text-[var(--muted)] mt-1">
          {pick(language,
            'Reads the source of every screen and the components it opens, and lists the words a reader sees that no translation table holds. Text built outside the screens (reports, messages from the server), numbers and your own records are not counted, and it does not judge a translation.',
            'קורא את קוד המקור של כל מסך ושל הרכיבים שהוא פותח, ומפרט את המילים שהקורא רואה ושאינן בטבלת תרגום. טקסט שנבנה מחוץ למסכים (דוחות, הודעות מהשרת), מספרים והרשומות שלך אינם נספרים, והבדיקה אינה שופטת את איכות התרגום.')}
        </p>
      </div>

      {status.state !== 'ready' && (
        <button type="button" onClick={run} disabled={status.state === 'loading'} className="min-h-11 px-4 rounded-lg text-sm font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)]">
          {status.state === 'loading' ? pick(language, 'Reading the list…', 'קורא את הרשימה…') : pick(language, 'Check every screen', 'בדיקת כל המסכים')}
        </button>
      )}
      {status.state === 'error' && (
        <p role="alert" className="text-sm text-[var(--neg)]">
          {pick(language, 'The coverage list is not available in this build, so nothing is shown.', 'רשימת הכיסוי אינה זמינה בגרסה זו, ולכן לא מוצג דבר.')}
        </p>
      )}
      {report && (
        <>
          <p role="status" className="text-sm text-[var(--text)]">
            {pick(language,
              `${rows.length} screens: ${clean} have no English left in their code; ${total} strings in all (a string in a shared component is counted on every screen that opens it).`,
              `${rows.length} מסכים: ב־${clean} לא נשארה אנגלית בקוד; ${total} מחרוזות בסך הכל (מחרוזת ברכיב משותף נספרת בכל מסך שפותח אותו).`)}
          </p>
          <TanStackDataGrid
            data={rows}
            columns={columns}
            getRowId={row => row.screenId}
            rowHeaderColumn="screen"
            caption={pick(language, 'English still in the code, by screen', 'אנגלית שעדיין בקוד, לפי מסך')}
            searchLabel={pick(language, 'Find a screen', 'חיפוש מסך')}
            searchPlaceholder={pick(language, 'Find a screen', 'חיפוש מסך')}
            searchValue={search}
            onSearchChange={setSearch}
            pageSize={25}
            totalCount={rows.length}
            dir={language === 'he' ? 'rtl' : 'ltr'}
            mobileLayout="table"
            renderDetail={row => (open === row.screenId && (
              <ul className="text-xs space-y-1 py-2" aria-label={`${pick(language, 'Strings of', 'המחרוזות של')} ${row.screenId}`}>
                {screenCoverageFindings(report, row.screenId).map(finding => (
                  <li key={`${finding.file}:${finding.line}:${finding.text}`}>
                    <bdi className="font-mono text-[var(--muted)]">{finding.file}:{finding.line}</bdi>{' '}<bdi dir="ltr">{finding.text}</bdi>
                  </li>
                ))}
              </ul>
            ))}
          />
        </>
      )}
    </section>
  );
}
