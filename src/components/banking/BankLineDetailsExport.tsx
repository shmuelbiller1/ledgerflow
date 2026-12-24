import { Download } from 'lucide-react';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useCurrentReportReadiness } from '../../hooks/useCurrentReportReadiness';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { BANK_LINE_DETAILS_HEADERS, bankLineDetailsRows, bankLinesOfWorkspace } from '../../lib/bankLineDetailsCsv';
import { getLocalDateISO } from '../../lib/calendarDate';
import { downloadCsv } from '../../lib/csvExport';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { bankingWords } from '../../locales/areas/banking';
import { useArea } from '../../locales/useArea';

/** What the file reads; it is offered only once these are current for the open books (R-8 readiness). */
const COLLECTIONS = ['bankLines', 'accounts'] as const;

/**
 * B-5: the open books' bank lines with source, import batch, file and row, as a CSV file. Offered only when the
 * bank lines and accounts are current for this workspace (loaded for it, no failed refresh, the guest sample
 * seeded): a switch of books or a failed reload while old lines are still on screen never produces a file. When a
 * load failed the button gives way to a note saying why. When the bank lines are capped (10,000 newest) the screen
 * says so and the file name says "loaded-lines-only". With no bank line there is nothing to export, and no button.
 */
export default function BankLineDetailsExport() {
  const t = useArea(bankingWords);
  useLedgerCollections('bankLines', 'accounts');
  const { current, ready, health } = useCurrentReportReadiness(COLLECTIONS);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const lines = useLedgerStore(s => s.bankLines);
  const accounts = useLedgerStore(s => s.accounts);
  const capped = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'bankLines'));
  const bookCurrency = useBookCurrency();
  const language = useUIStore(s => s.language);
  const text = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const ownLines = workspaceId ? bankLinesOfWorkspace(lines ?? [], workspaceId) : [];
  const download = () => {
    if (!ready || !workspaceId) return;
    downloadCsv(`bank-line-details-${getLocalDateISO()}${capped ? '-loaded-lines-only' : ''}.csv`, [...BANK_LINE_DETAILS_HEADERS],
      bankLineDetailsRows(lines ?? [], { workspaceId, accountId: 'all', bookCurrency, accounts: accounts ?? [] }));
  };
  // another book's lines, or nothing of this one's yet: no control at all, so an empty Banking screen keeps its one action (D-88)
  if (!current || !ownLines.length) return null;
  if (!ready) {
    if (!health.failedKeys.length) return null;
    return <p role="status" data-testid="bank-line-details-unavailable" className="text-sm text-[var(--muted)]">
      {text('note.bankLineDetailsUnavailable', 'The bank line details file is not available until the bank lines and accounts load again.')}
    </p>;
  }
  return <div className="flex w-fit max-w-full flex-wrap items-center gap-2">
    <button type="button" onClick={download}
      className="min-h-11 px-4 py-2 bg-[var(--panel)] hover:bg-[var(--surface)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] transition-all flex items-center gap-2 shadow-xs cursor-pointer">
      <Download className="h-4 w-4" aria-hidden="true" />
      <span>{text('action.exportBankLineDetails', 'Export bank line details')}</span>
    </button>
    <CappedCollectionsNote testId="bank-line-details-capped" keys={['bankLines']} what={t('bankLineDetailsExport.bankLineDetailsFile')} className="w-full text-sm text-[var(--muted)]" />
  </div>;
}
