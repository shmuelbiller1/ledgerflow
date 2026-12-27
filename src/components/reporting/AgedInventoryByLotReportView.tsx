/**
 * A-140: Aged inventory by lot — ages goods-receipt lots (`0–30`, `31–60`, `61–90`, `91–180`,
 * `181+ days`) as of a chosen date, valued strictly in each PO's currency without mixing currencies.
 */
import React, { useMemo, useState } from 'react';
import { Clock, Download } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCollection } from '../../hooks/useCollection';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import type { PurchaseOrder } from '../../types';
import {
  AGED_INVENTORY_BY_LOT_CSV_HEADERS,
  agedInventoryByLotCsvRows,
  computeAgedInventoryByLot,
  LOT_AGE_BUCKETS,
  type LotAgeBucketKey,
  type AgedLotRow,
} from '../../areas/stock/reads/agedInventoryByLot';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { LoadingState } from '../ui/LoadingState';
import { EmptyState } from '../ui/EmptyState';
import type { ColumnDef } from '@tanstack/react-table';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

const field = 'w-full px-3 py-2 text-sm bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]';

export default function AgedInventoryByLotReportView({
  purchaseOrders: purchaseOrdersProp,
}: { purchaseOrders?: PurchaseOrder[] } = {}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const inventory = useLedgerStore(s => s.inventory);
  const invoices = useLedgerStore(s => s.invoices);
  const { loading } = useLedgerCollections('inventory', 'invoices');
  const { data: loadedOrders, loading: ordersLoading, error: ordersError } = useCollection<PurchaseOrder>('purchaseOrders', {
    orderByField: 'createdAt',
    orderDirection: 'desc',
    limit: 500,
  });
  const purchaseOrders = purchaseOrdersProp ?? loadedOrders;
  const workspaceCurrency = useBookCurrency();

  const [asOfDate, setAsOfDate] = useState(() => getLocalDateISO());
  const [bucketFilter, setBucketFilter] = useState<'ALL' | LotAgeBucketKey>('ALL');

  const rows = useMemo(
    () => computeAgedInventoryByLot({
      purchaseOrders: purchaseOrders || [],
      items: inventory || [],
      invoices: invoices || [],
      asOfDate,
      defaultCurrency: workspaceCurrency,
    }),
    [purchaseOrders, inventory, invoices, asOfDate, workspaceCurrency],
  );

  /**
   * One row per lot: what it is, when it arrived, how old it is, what it is worth, and whether it has
   * expired. The lot number names the row. Sorting is on the plain values the cells print beside
   * (days, quantities, cents), never on the formatted text.
   */
  const columns: ColumnDef<AgedLotRow, unknown>[] = [
    { id: 'item', accessorFn: row => row.itemName, header: reportText('r.item', 'Item'), cell: info => <span className="font-medium"><bdi>{String(info.getValue())}</bdi></span> },
    { id: 'lot', accessorFn: row => row.lotNumber, header: reportText('r.lot-number', 'Lot number'), cell: info => <span className="font-mono font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]"><bdi>{String(info.getValue())}</bdi></span> },
    { id: 'received', accessorFn: row => row.firstReceivedDate, header: reportText('r.received-date', 'Received date'), cell: info => <span className="tabular-nums">{formatDate(String(info.getValue()))}</span> },
    { id: 'age', accessorFn: row => row.ageDays, header: reportText('r.age-days', 'Age (days)'), cell: info => <span className="tabular-nums font-semibold">{String(info.getValue())}</span> },
    { id: 'bucket', accessorFn: row => LOT_AGE_BUCKETS.find(b => b.key === row.bucket)?.label || row.bucket, header: reportText('r.bucket', 'Bucket') },
    { id: 'units', accessorFn: row => row.receivedQty, header: reportText('r.received-units', 'Received units'), cell: info => <span className="tabular-nums">{String(info.getValue())}</span> },
    { id: 'value', accessorFn: row => row.receivedValueCents, header: reportText('r.receipt-value', 'Receipt value'), cell: info => <span className="tabular-nums font-semibold">{formatCurrency(Number(info.getValue()), (info.row.original as AgedLotRow).currency)}</span> },
    { id: 'expiry', accessorFn: row => row.expiryDate || '', header: reportText('r.expiry', 'Expiry'), cell: info => {
      const row = info.row.original as AgedLotRow;
      return <span className="tabular-nums">{formatDate(row.expiryDate) || '—'}{row.expired && <span className="ms-2 inline-block px-2 py-0.5 text-xs font-bold rounded bg-[var(--neg)]/10 text-[var(--neg)] dark:text-[var(--neg)]">{reportText('r.expired', 'Expired')}</span>}</span>;
    } },
    { id: 'sold', accessorFn: row => row.recordedSoldQty, header: reportText('r.sold-refs', 'Sold refs'), cell: info => <span className="tabular-nums text-[var(--muted)]">{Number(info.getValue()) > 0 ? String(info.getValue()) : '—'}</span> },
  ];

  const visible = useMemo(
    () => (bucketFilter === 'ALL' ? rows : rows.filter(r => r.bucket === bucketFilter)),
    [rows, bucketFilter],
  );

  const countByBucket = useMemo(() => {
    const map: Record<string, number> = {};
    for (const b of LOT_AGE_BUCKETS) map[b.key] = 0;
    for (const r of rows) map[r.bucket] = (map[r.bucket] || 0) + r.receivedQty;
    return map;
  }, [rows]);

  if (loading || (ordersLoading && !purchaseOrdersProp)) {
    // a named placeholder, not a bare spinner: the list below can be empty, and I-05 asks the screen
    // that can say "nothing here" to say "still loading" while it does not know yet
    return <LoadingState what={reportText('r.lot-aging', 'lot aging')} rows={5} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
            <Clock className="w-6 h-6 text-[var(--brass-text)]" aria-hidden="true" />
            {reportText('r.aged-inventory-by-lot', 'Aged Inventory by Lot')}
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            {reportText('r.ages-each-received-lot-number-from-its-goods-rec', 'Ages each received lot number from its goods-receipt date through the selected date. Because stock moves do not deplete individual lot buckets, received quantities and PO receipt cost are shown faithfully alongside any lot numbers referenced on issued sales invoices.')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => downloadCsv(`aged-inventory-by-lot-${asOfDate}.csv`, AGED_INVENTORY_BY_LOT_CSV_HEADERS, agedInventoryByLotCsvRows(visible))}
          className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> {reportText('r.export-csv', 'Export CSV')}
        </button>
      </div>
      {ordersError && <p role="alert" className="text-sm text-[var(--neg)]">{reportText('r.failed-orders', 'Purchase orders could not be loaded, so lot purchase details are incomplete.')}</p>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[var(--panel)] border border-[var(--line)] rounded-xl p-4">
        <div>
          <label htmlFor="lot-age-asof" className="block text-xs font-semibold text-[var(--text)] mb-1">
            {reportText('r.as-of-date', 'As of date')}
          </label>
          <input id="lot-age-asof" type="date" value={asOfDate} onChange={e => setAsOfDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
        </div>
        <div>
          <label htmlFor="lot-age-bucket" className="block text-xs font-semibold text-[var(--text)] mb-1">
            {reportText('r.age-bucket', 'Age bucket')}
          </label>
          <select id="lot-age-bucket" value={bucketFilter} onChange={e => setBucketFilter(e.target.value as 'ALL' | LotAgeBucketKey)} className={['input-field', field].filter(Boolean).join(' ')}>
            <option value="ALL">{reportText('r.all-age-buckets', 'All age buckets (')}{rows.length} {reportText('r.lots', 'lots)')}</option>
            {LOT_AGE_BUCKETS.map(b => (
              <option key={b.key} value={b.key}>{b.label} ({countByBucket[b.key] || 0} {reportText('r.received-units-2', 'received units)')}</option>
            ))}
          </select>
        </div>
      </div>

      <TanStackDataGrid
        caption={reportText('r.aged-inventory-by-lot-table', 'Aged inventory by lot table')}
        data={visible}
        columns={columns}
        rowHeaderColumn="lot"
        pageSize={25}
        searchPlaceholder={reportText('r.search-items-lots-and-buckets', 'Search items, lots and buckets...')}
        searchLabel={t('agedInventoryByLotReportView.searchItemsLotsBuckets')}
        columnScope="report-aged-inventory-by-lot"
        columnLabel={t('agedInventoryByLotReportView.agedInventoryColumns')}
        columnNames={[t('agedInventoryByLotReportView.item'), t('agedInventoryByLotReportView.lotNumber'), t('agedInventoryByLotReportView.receivedDate'), t('agedInventoryByLotReportView.ageDays'), t('agedInventoryByLotReportView.bucket'), t('agedInventoryByLotReportView.receivedUnits'), t('agedInventoryByLotReportView.receiptValue'), t('agedInventoryByLotReportView.expiry'), t('agedInventoryByLotReportView.soldRefs')]}
        exportConfig={{
          filename: `aged-inventory-by-lot-${asOfDate}.csv`,
          label: reportText('r.export-csv', 'Export CSV'),
          headers: AGED_INVENTORY_BY_LOT_CSV_HEADERS,
          mapRow: row => agedInventoryByLotCsvRows([row])[0],
        }}
        emptyState={<EmptyState title={fill(reportText('r.no-lot-numbered-receipts-on-or-before-0', 'No lot-numbered receipts on or before {0}'), { 0: formatDate(asOfDate) })} description={reportText('r.record-lot-numbers-when-receiving-goods-to-track', 'Record lot numbers when receiving goods to track lot age and expiry.')} />}
        filteredEmptyState={<EmptyState title={reportText('r.no-lot-matches-your-search', 'No lot matches your search')} description={reportText('r.try-another-item-or-lot-number', 'Try another item or lot number.')} />}
      />
    </div>
  );
}
