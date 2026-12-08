import { Download } from 'lucide-react';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { BANK_LINE_DETAILS_HEADERS, bankLineDetailsRows } from '../../lib/bankLineDetailsCsv';
import { getLocalDateISO } from '../../lib/calendarDate';
import { downloadCsv } from '../../lib/csvExport';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';

/**
 * B-5: every bank line loaded in this browser with source, import batch, file and row, as a CSV file. When the
 * bank lines are capped (10,000 newest) the screen says so and the file name says "loaded-lines-only". With no bank
 * line loaded there is nothing to export, and no button.
 */
export default function BankLineDetailsExport() {
  const { loading } = useLedgerCollections('bankLines', 'accounts');
  const lines = useLedgerStore(s => s.bankLines);
  const accounts = useLedgerStore(s => s.accounts);
  const capped = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'bankLines'));
  const bookCurrency = useBookCurrency();
  const language = useUIStore(s => s.language);
  const text = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const download = () => downloadCsv(`bank-line-details-${getLocalDateISO()}${capped ? '-loaded-lines-only' : ''}.csv`,
    [...BANK_LINE_DETAILS_HEADERS], bankLineDetailsRows(lines ?? [], { accountId: 'all', bookCurrency, accounts: accounts ?? [] }));
  // nothing to export yet: no control at all, so an empty Banking screen keeps its one action (D-88)
  if (loading || !lines?.length) return null;
  return <div className="flex w-fit max-w-full flex-wrap items-center gap-2">
    <button type="button" onClick={download}
      className="min-h-11 px-4 py-2 bg-white hover:bg-neutral-50 text-neutral-800 text-xs font-bold rounded-xl border border-neutral-200 transition-all flex items-center gap-2 shadow-xs cursor-pointer">
      <Download className="h-4 w-4" aria-hidden="true" />
      <span>{text('action.exportBankLineDetails', 'Export bank line details')}</span>
    </button>
    <CappedCollectionsNote testId="bank-line-details-capped" keys={['bankLines']} what="the bank line details file" className="w-full text-sm text-slate-600" />
  </div>;
}
