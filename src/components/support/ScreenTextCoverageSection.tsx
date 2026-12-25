import { supportCopyWords } from '../../locales/both/support-copy';
import { directionOf } from '../../lib/i18n/uiLanguage';
import type { Language } from '../../locales/config';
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
  language: Language;
  /** For tests; the app reads the list the build wrote beside it. */
  load?: () => Promise<CompactScreenTextReport>;
}

type State =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; report: CompactScreenTextReport };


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
    { id: 'screen', header: supportCopyWords.t('screenTextCoverageSection.screen', undefined, language), accessorFn: row => row.screenId, cell: ({ row: { original } }) => (
      <span><bdi className="font-mono text-xs">{original.screenId}</bdi><span className="block text-xs text-[var(--muted)]"><bdi>{original.entry}</bdi></span></span>
    ) },
    { id: 'untranslated', header: supportCopyWords.t('screenTextCoverageSection.englishCode', undefined, language), accessorFn: row => row.untranslated, cell: ({ row: { original } }) => <span className="tabular-nums">{original.untranslated}</span> },
    { id: 'in-entry', header: supportCopyWords.t('screenTextCoverageSection.itsOwnFile', undefined, language), accessorFn: row => row.inEntry, cell: ({ row: { original } }) => <span className="tabular-nums">{original.inEntry}</span> },
    { id: 'files', header: supportCopyWords.t('screenTextCoverageSection.files', undefined, language), accessorFn: row => row.filesWithText, cell: ({ row: { original } }) => <span className="tabular-nums">{original.filesWithText}</span> },
    { id: 'inline', header: supportCopyWords.t('screenTextCoverageSection.translatedPlace', undefined, language), accessorFn: row => row.inline, cell: ({ row: { original } }) => <span className="tabular-nums">{original.inline}</span> },
    { id: 'actions', header: supportCopyWords.t('screenTextCoverageSection.strings', undefined, language), enableSorting: false, cell: ({ row: { original } }) => original.untranslated > 0 ? (
      <button type="button" className="min-h-11 px-3 rounded-lg text-xs font-medium border border-[var(--line)]" aria-expanded={open === original.screenId}
        aria-label={`${supportCopyWords.t('screenTextCoverageSection.showStrings', undefined, language)} ${original.screenId}`}
        onClick={() => setOpen(current => (current === original.screenId ? null : original.screenId))}>
        {open === original.screenId ? supportCopyWords.t('screenTextCoverageSection.hide', undefined, language) : supportCopyWords.t('screenTextCoverageSection.show', undefined, language)}
      </button>
    ) : null },
  ], [language, open]);

  return (
    <section aria-labelledby="screen-text-coverage-heading" data-testid="screen-text-coverage" className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 space-y-4">
      <div>
        <h3 id="screen-text-coverage-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
          <ScanText className="w-4 h-4 text-[var(--brass-text)]" aria-hidden="true" />
          {supportCopyWords.t('screenTextCoverageSection.wholeScreenCoverageEnglishStill', undefined, language)}
        </h3>
        <p className="text-xs text-[var(--muted)] mt-1">
          {supportCopyWords.t('screenTextCoverageSection.readsSourceEveryScreenComponents', undefined, language)}
        </p>
      </div>

      {status.state !== 'ready' && (
        <button type="button" onClick={run} disabled={status.state === 'loading'} className="min-h-11 px-4 rounded-lg text-sm font-medium border border-[var(--line)] bg-[var(--surface)] text-[var(--text)]">
          {status.state === 'loading' ? supportCopyWords.t('screenTextCoverageSection.readingList', undefined, language) : supportCopyWords.t('screenTextCoverageSection.checkEveryScreen', undefined, language)}
        </button>
      )}
      {status.state === 'error' && (
        <p role="alert" className="text-sm text-[var(--neg)]">
          {supportCopyWords.t('screenTextCoverageSection.coverageListNotAvailableThis', undefined, language)}
        </p>
      )}
      {report && (
        <>
          <p role="status" className="text-sm text-[var(--text)]">
            {supportCopyWords.t('screenTextCoverageSection.screensHaveNoEnglishLeft', { count: rows.length, clean, total }, language)}
          </p>
          <TanStackDataGrid
            data={rows}
            columns={columns}
            getRowId={row => row.screenId}
            rowHeaderColumn="screen"
            caption={supportCopyWords.t('screenTextCoverageSection.englishStillCodeByScreen', undefined, language)}
            searchLabel={supportCopyWords.t('screenTextCoverageSection.findScreen', undefined, language)}
            searchPlaceholder={supportCopyWords.t('screenTextCoverageSection.findScreen', undefined, language)}
            searchValue={search}
            onSearchChange={setSearch}
            pageSize={25}
            totalCount={rows.length}
            dir={directionOf(language)}
            mobileLayout="table"
            renderDetail={row => (open === row.screenId && (
              <ul className="text-xs space-y-1 py-2" aria-label={`${supportCopyWords.t('screenTextCoverageSection.strings2', undefined, language)} ${row.screenId}`}>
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
