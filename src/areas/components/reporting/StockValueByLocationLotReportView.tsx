import { useReportDates } from './useReportDates';
/**
 * A-117: stock valuation by location and by lot. Reports → Stock Value by Location & Lot.
 *
 * By location: the stock-moves ledger read from the start of its history (the server's
 * /reports/inventory-details), valued the way Inventory Valuation values stock (ISS-131's method —
 * an item its history does not explain is unknown with the reason, never split across locations).
 * By lot: what each received goods-receipt lot cost when it arrived (Purchase orders → Receive
 * goods), with the units recorded at sale as a reference only — on-hand per lot is not tracked and
 * is never computed here. Read-only; nothing posts.
 */
import { ShowMoreRows } from '../common/ShowMoreRows';
import { usePagedRows } from '../../hooks/usePagedRows';
import { useReportList } from '../../hooks/useReportList';
import { isItemDetails } from '../../lib/reportListRows';
import { validCustomReportPeriod } from '../../lib/reportCustomPeriod';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import React, { useMemo, useState } from 'react';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useCollection } from '../../hooks/useCollection';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import {
  valuationByLocation, valuationByLots,
  stockValueLocationCsvRows, stockValueLotCsvRows,
  STOCK_VALUE_LOCATION_CSV_HEADERS, STOCK_VALUE_LOT_CSV_HEADERS,
  type LotReceiptLine, type LotSaleRef,
} from '../../areas/stock/domain/stockValuation';
import type { ItemDetails } from '../../lib/stockMoves';
import type { InventoryItem, Invoice, PurchaseOrder } from '../../types';
import ReportSchedule from './ReportSchedule';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const HISTORY_START = '1900-01-01';

function isLocationHistory(value: unknown): value is ItemDetails {
  return isItemDetails(value) && value.moves.every(m =>
    (m.locationId == null || typeof m.locationId === 'string') && (m.writtenOn == null || typeof m.writtenOn === 'string'));
}

interface StockValueInputs { purchaseOrders?: PurchaseOrder[]; history?: ItemDetails[] }

export default function StockValueByLocationLotReportView(props: StockValueInputs = {}) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const loadedBook = useDataNeedsStore(s => s.loadedWorkspaceId);
  const reportText = useReportText();
  if (!workspaceId || (!uid && !guest)) return <p role="status">{reportText('r.stock-value-select-book', 'Select a workspace to review its stock value.')}</p>;
  // Older payloads do not repeat the SQL workspace_id. They belong to the subscription
  // that delivered them, not whichever book the reader just switched to.
  if (loadedBook !== workspaceId && !(guest && !loadedBook)) return <p role="status">{reportText('r.loading-items-invoices-and-receipts', 'Loading items, invoices and receipts…')}</p>;
  // The subscription's last purchase orders are not a successful read for the next reader/book.
  return <StockValue key={JSON.stringify([workspaceId, uid, guest])} {...props} workspaceId={workspaceId} />;
}

function StockValue({ purchaseOrders: purchaseOrdersProp, history: historyProp, workspaceId }: StockValueInputs & { workspaceId: string }) {
  const words = useArea(reportingWords);
  const dates = useReportDates();
  const reportText = useReportText();
  const inventory = useLedgerStore(s => s.inventory) as InventoryItem[];
  const invoices = useLedgerStore(s => s.invoices) as Invoice[];
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency || openBooksCurrency());
  const inventoryPartial = usePartialReportInputs(['inventory']);
  const invoicesPartial = usePartialReportInputs(['invoices']);
  const { loading: itemsLoading } = useLedgerCollections('inventory');
  const { loading: invoicesLoading } = useLedgerCollections('invoices');
  const { data: loadedOrders, loading: ordersLoading, truncated: ordersTruncated, error: ordersError, refetch: retryOrders } = useCollection<PurchaseOrder>('purchaseOrders', { orderByField: 'createdAt', orderDirection: 'desc', limit: 500 });
  const purchaseOrders = purchaseOrdersProp ?? loadedOrders;

  const today = getLocalDateISO();
  const [asOf, setAsOf] = useState(today);
  const validDate = validCustomReportPeriod({ startDate: asOf, endDate: asOf });
  const valuationDate = asOf > today ? today : asOf;
  // Reconcile against *today's* on-hand first. The existing valuation function then cuts those
  // movements at the selected day. Cutting the read itself compared past stock to today's stock.
  const query = new URLSearchParams({ workspaceId, startDate: HISTORY_START, endDate: today });
  const ledger = useReportList(!historyProp && validDate ? `/api/v1/reports/inventory-details?${query}` : null, 'items', isLocationHistory);
  const history = historyProp ?? ledger.rows;

  const itemsForWorkspace = useMemo(
    () => (inventory || []).filter(i => i.workspaceId === workspaceId || (!i.workspaceId && !itemsLoading)),
    [inventory, workspaceId, itemsLoading],
  );

  const byLocation = useMemo(() => {
    if (!history || !validDate || itemsLoading) return null;
    return valuationByLocation({ asOf: valuationDate, items: itemsForWorkspace, toToday: history, itemsPartial: inventoryPartial });
  }, [history, validDate, itemsLoading, valuationDate, itemsForWorkspace, inventoryPartial]);
  const locationRows = useMemo(() => (byLocation?.items || []).flatMap(item => {
    // null = no split can be established; '' = a real movement with no location recorded.
    const locations = item.rows.length ? item.rows : [null];
    return locations.map(location => ({ item, location, quantity: location?.quantity ?? item.quantity,
      value: location?.valueCents ?? item.valueCents, cost: location?.unitCostCents ??
        (item.valueCents !== null && item.quantity ? Math.round(item.valueCents / item.quantity) : null) }));
  }), [byLocation]);

  const locationName = useMemo(() => {
    const names = new Map<string, string>();
    for (const node of dimensionNodes) if (node.dimensionId === 'location') names.set(node.id, node.description || node.id);
    return names;
  }, [dimensionNodes]);

  const lotLines = useMemo(() => {
    const itemsById = new Map(itemsForWorkspace.map(i => [i.id, i]));
    const lines: LotReceiptLine[] = [];
    for (const po of purchaseOrders || []) {
      if (po.workspaceId && po.workspaceId !== workspaceId) continue;
      const itemOf = new Map((po.items || []).map(i => [i.id, i.itemId] as const));
      for (const receipt of po.receipts || []) {
        for (const line of receipt.items || []) {
          const itemId = itemOf.get(line.poItemId);
          const lot = (line.lotNumber || '').trim();
          if (!itemId || !lot) continue;
          lines.push({
            itemId,
            itemName: itemsById.get(itemId)?.name || itemId,
            lotNumber: lot,
            ...(line.lotExpiryDate ? { expiryDate: line.lotExpiryDate } : {}),
            quantity: Number(line.quantityReceived) || 0,
            unitPriceCents: Number(line.unitPriceCents) || 0,
            receiptNumber: receipt.receiptNumber,
            receivedDate: String(receipt.receivedDate || '').slice(0, 10),
            ...(receipt.vendorName ? { vendorName: receipt.vendorName } : {}),
          });
        }
      }
    }
    return lines;
  }, [purchaseOrders, itemsForWorkspace, workspaceId]);

  const sales = useMemo(() => {
    const refs: LotSaleRef[] = [];
    for (const inv of invoices || []) {
      if (inv.workspaceId ? inv.workspaceId !== workspaceId : invoicesLoading) continue;
      if (inv.status === 'void' || inv.status === 'cancelled' || inv.status === 'rejected' || inv.status === 'draft') continue;
      const day = String(inv.date || '').slice(0, 10);
      for (const line of inv.items || []) {
        const lot = (line.lotNumber || '').trim();
        if (!line.itemId || !lot) continue;
        refs.push({ itemId: line.itemId, lotNumber: lot, quantity: Number(line.quantity) || 0, lastDate: day });
      }
    }
    return refs;
  }, [invoices, workspaceId, invoicesLoading]);

  const lots = useMemo(() => valuationByLots(lotLines, sales), [lotLines, sales]);
  // Page only the drawing: the total, CSV and printout cover the complete received-lot list.
  // Moving the location valuation date must not reset or refilter these all-history receipts.
  const lotPage = usePagedRows(lots.rows, workspaceId);
  const waitingForOrders = !purchaseOrdersProp && ordersLoading;
  const partial = inventoryPartial || invoicesPartial || Boolean(!purchaseOrdersProp && (ordersTruncated || ordersError));
  const lotIncomplete = partial || itemsLoading || invoicesLoading || waitingForOrders;
  const money = (cents: number) => formatCurrency(cents, currency);

  return (
    <section aria-label={reportText('r.stock-value-by-location-and-lot', 'Stock value by location and lot')} className="p-4 space-y-6 min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2>{reportText('r.stock-value-by-location-and-lot', 'Stock value by location and lot')}</h2>
          <p className="text-sm text-[var(--muted)]">
            {reportText('r.what-the-stock-is-worth-where-it-sits-from-the-s', 'What the stock is worth where it sits (from the stock-moves ledger), and what each received lot cost when it arrived. Nothing is recorded here; the figures are read from the records you already keep.')}
          </p>
        </div>
        <label className="flex flex-col gap-1 text-sm" data-print-hide>{reportText('r.as-of-2', 'As of')}
          <input type="date" aria-label={reportText('r.as-of-2', 'As of')} value={asOf} max={today} onChange={e => setAsOf(e.target.value)}
            className="input-field px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]" />
        </label>
      </div>

      {(itemsLoading || invoicesLoading || waitingForOrders) && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-items-invoices-and-receipts', 'Loading items, invoices and receipts…')}</p>}
      {partial && (
        <p role="alert" className="text-sm text-[var(--warn)] dark:text-[var(--warn)]">
          {reportText('r.items-invoices-or-purchase-orders-are-only-partl', 'Items, invoices or purchase orders are only partly loaded; stock outside the loaded lists is not shown.')}
        </p>
      )}
      {asOf > today && (
        <p role="status" className="text-sm text-[var(--warn)] dark:text-[var(--warn)]">{reportText('r.a-future-date-is-not-a-valuation-date-showing', 'A future date is not a valuation date; showing')} {dates.dateText(today)}.</p>
      )}

      <section aria-label={reportText('r.value-by-location', 'Value by location')} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">{reportText('r.by-location', 'By location')}</h3>
          <button type="button" data-print-hide
            onClick={() => downloadCsv('stock-value-by-location', STOCK_VALUE_LOCATION_CSV_HEADERS, stockValueLocationCsvRows(byLocation?.items || [], currency))}
            disabled={!byLocation?.items.length || inventoryPartial}
            className="min-h-11 px-3 py-1.5 rounded border text-sm disabled:opacity-50">
            {reportText('r.download-csv', 'Download CSV')}
          </button>
        </div>
        {!validDate && <p role="alert">{reportText('r.choose-a-valid-report-as-of-date', 'Choose a valid report as-of date.')}</p>}
        {ledger.failed && <div role="alert">{ledger.error || reportText('r.missing-report-rows', 'The response did not contain report rows.')}
          <button type="button" className="ms-2 min-h-11 px-3 rounded border" onClick={ledger.retry}>{reportText('r.retry', 'Retry')}</button></div>}
        {ledger.loading && <p role="status">{reportText('r.reading-the-stock-history', 'Reading the stock history…')}</p>}
        {byLocation && (
          <>
            <p className="text-sm text-[var(--muted)]">
              {reportText('r.value-is-what-the-stock-moves-booked-the-cost-ea', 'Value is what the stock moves booked (the cost each change carried). An item its history does not explain is shown with the reason and is not split across locations — the same rule as Inventory Valuation.')}
            </p>
            <ReportSchedule columnControls allowDisplayedExport={!inventoryPartial} rows={locationRows}
              rowKey={({ item, location }) => JSON.stringify([item.itemId, location?.locationId ?? null])}
              caption={reportText('r.value-by-location', 'Value by location')} captionClassName="sr-only"
              columns={[
                { header: reportText('r.location', 'Location'), cell: ({ location }) => location === null ? '—' :
                  <bdi>{location.locationId ? locationName.get(location.locationId) || location.locationId : reportText('r.no-location', 'No location')}</bdi> },
                { header: reportText('r.item', 'Item'), rowHeader: true, cell: ({ item }) => <>
                  <bdi>{item.itemName}</bdi>{item.unknownReason && <span className="block text-xs text-[var(--warn)] dark:text-[var(--warn)]">{item.unknownReason}</span>}
                  {item.note && <span className="block text-xs text-[var(--muted)]">{item.note}</span>}</> },
                { header: reportText('r.quantity', 'Quantity'), align: 'right', cell: r => r.quantity ?? '' },
                { header: reportText('r.value', 'Value'), align: 'right', cell: r => r.value === null ? '' : money(r.value) },
                { header: reportText('r.average-cost', 'Average cost'), align: 'right', cell: r => r.cost === null ? '' : money(r.cost) },
              ]}
              footer={<><tr className="border-t border-[var(--line)] font-semibold">
                    <th scope="row" colSpan={2} className="py-2 pe-3 text-start">{reportText('r.total-value-of-the-items-the-history-explains', 'Total value of the items the history explains')}</th>
                    <td className="py-2" />
                    <td className="py-2 pe-3 text-right font-mono">{money(byLocation.knownValueCents)}</td>
                    <td className="py-2" />
                  </tr>
                  {byLocation.byLocation.map(t => (
                    <tr key={t.locationId} className="text-[var(--muted)]">
                      <th scope="row" className="py-1.5 pe-3 text-start font-normal">{t.locationId ? locationName.get(t.locationId) || t.locationId : reportText('r.no-location', 'No location')}</th>
                      <td className="py-1.5 pe-3">{t.items} {reportText('r.item-lines', 'item lines')}</td>
                      <td className="py-1.5 pe-3 text-right font-mono">{t.quantity}</td>
                      <td className="py-1.5 pe-3 text-right font-mono">{money(t.valueCents)}</td>
                      <td className="py-1.5" />
                    </tr>
                  ))}</>} />
            <p className="text-xs text-[var(--muted)]">
              {byLocation.unknownItems > 0 && `${words(byLocation.unknownItems === 1 ? 'stockValueByLocationLot.itemNotValued' : 'stockValueByLocationLot.itemsNotValued', { count: byLocation.unknownItems })} `}
              {byLocation.negativeStockItems > 0 && `${words(byLocation.negativeStockItems === 1 ? 'stockValueByLocationLot.itemNegative' : 'stockValueByLocationLot.itemsNegative', { count: byLocation.negativeStockItems })} `}
              {reportText('r.location-rows-for-an-item-add-up-to-the-value-it', 'Location rows for an item add up to the value its moves booked.')}
            </p>
          </>
        )}
      </section>

      <section aria-label={reportText('r.value-by-lot', 'Value by lot')} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">{reportText('r.by-lot', 'By lot')}</h3>
          <button type="button" data-print-hide
            onClick={() => downloadCsv('stock-value-by-lot', STOCK_VALUE_LOT_CSV_HEADERS, stockValueLotCsvRows(lots.rows, currency))}
            disabled={!lots.rows.length || lotIncomplete}
            className="min-h-11 px-3 py-1.5 rounded border text-sm disabled:opacity-50">
            {reportText('r.download-csv', 'Download CSV')}
          </button>
        </div>
        <p role="note" className="text-sm text-[var(--warn)] dark:text-[var(--warn)]">{reportText('r.lot-scope', 'Lot figures cover all loaded receipts and sales, not stock on the valuation date. On-hand per lot is not tracked.')}</p>
        {ordersError && !purchaseOrdersProp && <div role="alert">{ordersError.message}
          <button className="ms-2 min-h-11 px-3 rounded border" type="button" onClick={retryOrders}>{reportText('r.retry', 'Retry')}</button></div>}
        {lots.rows.length === 0 ? !lotIncomplete && (
          <p className="text-sm text-[var(--muted)]">{reportText('r.no-received-lots-yet-record-a-lot-on-a-goods-rec', 'No received lots yet: record a lot on a goods receipt (Purchase orders → Receive goods).')}</p>
        ) : (
          <ReportSchedule
            columnControls
            allowDisplayedExport={!lotIncomplete && lotPage.visible.length === lotPage.total}
            caption={reportText('r.value-by-lot', 'Value by lot')}
            captionClassName="sr-only"
            headRowClassName="border-b border-[var(--line)] text-start text-[var(--muted)]"
            rowClassName="border-b border-[var(--line)]/50"
            bodyClassName=""
            rows={lotPage.visible} rowKey={r => JSON.stringify([r.itemId, r.lotNumber])}
            footer={<tr className="border-t border-[var(--line)] font-semibold">
                  <th scope="row" colSpan={4} className="py-2 pe-3 text-start">{reportText('r.total-received-value', 'Total received value')}</th>
                  <td className="py-2 pe-3 text-right font-mono">{money(lots.receivedValueCents)}</td>
                  <td className="py-2" colSpan={3} />
                </tr>}
            columns={[
              { header: reportText('r.item', 'Item'), className: 'py-1.5', cell: r => r.itemName },
              { header: reportText('r.lot', 'Lot'), rowHeader: true, className: 'py-1.5', cell: r => r.lotNumber },
              { header: reportText('r.expiry', 'Expiry'), className: 'py-1.5', cell: r => r.expiryDates.map(dates.dateText).join('; ') || '—' },
              { header: reportText('r.received', 'Received'), align: 'right', className: 'py-1.5 font-mono', cell: r => r.receivedQty },
              { header: reportText('r.received-value', 'Received value'), align: 'right', className: 'py-1.5 font-mono', cell: r => money(r.receivedValueCents) },
              { header: reportText('r.arrival-cost', 'Arrival cost'), align: 'right', className: 'py-1.5 font-mono', cell: r => money(r.unitCostCents) },
              { header: reportText('r.receipts', 'Receipts'), className: 'py-1.5', cell: r => r.receiptNumbers.join('; ') },
              { header: reportText('r.sold-reference', 'Sold (reference)'), align: 'right', className: 'py-1.5 font-mono', cell: r => r.soldQty || '' },
            ]} />
        )}
        <ShowMoreRows shown={lotPage.visible.length} total={lotPage.total} noun={words('expiringLotsReportView.lots')} onMore={lotPage.more} onAll={lotPage.all}
          labels={{ more: fill(reportText('r.show-more-received-lots', 'Show more lots ({shown} of {total})'), { shown: lotPage.visible.length, total: lotPage.total }),
            all: fill(reportText('r.show-all-received-lots', 'Show all {total} lots'), { total: lotPage.total }) }} />
      </section>
    </section>
  );
}
