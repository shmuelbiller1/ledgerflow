import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { getLocalDateISO } from '../../lib/calendarDate';
import { downloadCsv } from '../../lib/csvExport';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { currentReportExportContext, exportToExcel } from '../../lib/excelExport';
import { pivotCsvRows, pivotFlatTable, pivotMatrixTable, pivotXlsxRows, type PivotGroup, type PivotMatrix, type PivotTable } from '../../lib/pivotSheetExport';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';

const buttonClass = 'h-9 px-3 border border-[var(--line)] hover:border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--ink)] rounded-xl flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shrink-0';

/**
 * Labels out: the pivot exactly as shown (the same groups, cells and totals, the per-line label rule of ARCH-5),
 * as a CSV file or a workbook. Amounts are in the books' currency. When not every entry is loaded (the 20,000 cap,
 * or closed years left to the server) the totals cover the loaded entries only: both files say so in their name,
 * and the workbook's header says so too.
 */
export function PivotExportButtons({ pivotMode, groupedData, matrixData, nameOf, display, groupBy, rowDim, colDim, periodLabel }: {
  pivotMode: 'flat' | 'matrix';
  groupedData: ReadonlyArray<readonly [string, PivotGroup]>;
  matrixData: PivotMatrix;
  nameOf: (dim: string) => string;
  display: (dim: string, key: string) => string;
  groupBy: string; rowDim: string; colDim: string;
  /** the period the screen is filtered to, as it names it ("This Year", "2026-01-01 to 2026-03-31") */
  periodLabel: string;
}) {
  const words = useArea(statementsWords);
  const currency = useBookCurrency();
  const partial = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'transactions'));
  const table = (): PivotTable | null => {
    if (pivotMode === 'flat') return groupedData.length ? pivotFlatTable(groupedData, nameOf(groupBy), currency, key => display(groupBy, key)) : null;
    return matrixData.rows.length ? pivotMatrixTable(matrixData, nameOf(rowDim), nameOf(colDim), currency, { row: key => display(rowDim, key), col: key => display(colDim, key) }) : null;
  };
  const fileName = () => `label-pivot-${pivotMode === 'flat' ? groupBy : `${rowDim}-by-${colDim}`}-${getLocalDateISO()}${partial ? '-loaded-entries-only' : ''}`;
  const nothing = () => toast.error(words('pivotExportButtons.nothingExportView'));
  return <>
    <button type="button" className={buttonClass} onClick={() => {
      const t = table();
      if (!t) return nothing();
      downloadCsv(`${fileName()}.csv`, t.headers, pivotCsvRows(t, currency));
    }}>
      <Download aria-hidden="true" size={12} /><span>{words('pivotExportButtons.pivotCsv')}</span>
    </button>
    <button type="button" className={buttonClass} onClick={async () => {
      const t = table();
      if (!t) return nothing();
      await exportToExcel(t.headers.map((header, i) => ({ header, key: String(i), width: i === 0 ? 28 : 16 })), pivotXlsxRows(t, currency),
        {
          sheetName: 'Label pivot', fileName: `${fileName()}.xlsx`,
          reportContext: currentReportExportContext(pivotMode === 'flat' ? `Label pivot by ${nameOf(groupBy)}` : `Label pivot, ${nameOf(rowDim)} by ${nameOf(colDim)}`,
            periodLabel, `${partial ? 'LOADED ENTRIES ONLY: not every entry of these books is loaded, so these totals may be incomplete. ' : ''}Posted entries; each line under its own label, else its entry's (split lines by share)`),
        });
    }}>
      <Download aria-hidden="true" size={12} /><span>{words('pivotExportButtons.pivotXlsx')}</span>
    </button>
  </>;
}
