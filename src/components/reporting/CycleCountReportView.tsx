import { useReportDates } from './useReportDates';
import { useKeptState } from '../../hooks/useKeptState';
import ReportSchedule from './ReportSchedule';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { resolveDimensionLabel } from '../../lib/dimensionUtils';
import {
  countInputProblem, countSheetVariance, enterCount, markReady, openCountSheet,
  readyProblem, type CountSheet,
} from '../../lib/cycleCounts';
import { findItemByBarcode, isScannerBurst, readScan } from '../../lib/barcodeScan';
import { loadWorkspaceStockMoves } from '../../lib/cycleCountApi';
import { NO_LOCATION, type StockMove } from '../../lib/stockMoves';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getCurrencyDivisor, getLocalDateISO } from '../../lib/utils';
import WarehouseOperationsReportView from './WarehouseOperationsReportView';
import InventoryWorkflowTabs from './InventoryWorkflowTabs';
import ReportEmptyState from './ReportEmptyState';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';
const CSV_HEADERS = ['Item', 'SKU', 'Expected', 'Counted', 'Difference', 'Unit cost', 'Value', 'Expected figure explained'];

/**
 * A-45: inventory cycle counts. A count sheet for one place: what the stock-moves ledger says is
 * there, what the person counted, the variance in units and at the item's own cost — and a button
 * that only **marks the sheet ready**. Posting the adjustment stays with the Inventory screen's
 * count (the server writes the entry and the history); nothing here changes a quantity or an entry.
 *
 * The sheet lives in this screen while it is being worked on: saving sheets needs a collection of
 * their own (AI #1's lane, asked under Messages). Everything the screen shows — expected quantities,
 * differences, values — is computed by `src/lib/cycleCounts.ts` and shown as it is.
 */
export default function CycleCountReportView({ endDate = '', loadMoves = loadWorkspaceStockMoves, embedded = false }: { endDate?: string; loadMoves?: (workspaceId: string) => Promise<StockMove[]>; embedded?: boolean }) {
  const t = useArea(reportingWords);
  const dates = useReportDates();
  const reportText = useReportText();
  const items = useLedgerStore(state => state.inventory);
  const nodes = useLedgerStore(state => state.dimensionNodes || []);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const { loading } = useLedgerCollections('inventory');
  const [locationId, setLocationId] = useState<string>(NO_LOCATION);
  const [includeZero, setIncludeZero] = useState(false);
  const [date, setDate] = useState(endDate || getLocalDateISO());
  const [moves, setMoves] = useState<StockMove[] | null>(null);
  const [readProblem, setReadProblem] = useState('');
  const [sheet, setSheet] = useState<CountSheet | null>(null);
  const [note, setNote] = useState('');
  const [scanInput, setScanInput] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [activeWorkflow, setActiveWorkflow] = useKeptState<'cycle-count' | 'warehouse'>('report.cycle-count.activeWorkflow', 'cycle-count');
  const goToPage = useUIStore(s => s.goToPage);
  const keystrokeTimes = useRef<number[]>([]);

  const currency = workspace?.currency || openBooksCurrency();
  const locations = useMemo(() => (nodes || []).filter(n => n.dimensionId === 'location' && n.status !== 'archived'), [nodes]);
  const locationName = (id: string) => (id === NO_LOCATION ? t('cycleCountReportView.noLocation') : resolveDimensionLabel(nodes, 'location', id) || id);

  useEffect(() => {
    let live = true;
    if (!workspaceId) return () => { live = false; };
    loadMoves(workspaceId)
      .then(rows => { if (live) { setMoves(rows); setReadProblem(''); } })
      .catch(err => { if (live) { setMoves(null); setReadProblem(err instanceof Error ? err.message : String(err)); } });
    return () => { live = false; };
  }, [workspaceId, loadMoves]);

  const canCount = workspaceId && !loading;

  const begin = () => {
    if (!canCount) return;
    const opened = openCountSheet({
      locationId, date, items, moves: moves || [], includeZero,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    setSheet(opened);
    if (!opened.rows.length) toast.info(t('cycleCountReportView.ledgerPutsNothingPlaceTick'));
  };

  const variance = sheet ? countSheetVariance(sheet) : null;
  const problem = sheet ? readyProblem(sheet) : null;
  const marked = sheet?.status === 'ready';

  const onMarkReady = () => {
    if (!sheet) return;
    const who = useAuthStore.getState().user?.displayName || useAuthStore.getState().user?.email || 'A person';
    const result = markReady(sheet, who, new Date().toISOString());
    if (result.problem) { toast.error(result.problem); return; }
    setSheet(result.sheet);
    toast.success(t('cycleCountReportView.sheetMarkedReadyAdjustmentPosted'));
  };

  const onScanBarcode = () => {
    if (!sheet) return;
    const scan = readScan(scanInput);
    const burst = isScannerBurst(keystrokeTimes.current);
    keystrokeTimes.current = [];
    if (!scan.ok) {
      setScanMessage(scan.reason);
      return;
    }
    const match = findItemByBarcode(items, scan.code);
    if (match.status === 'none') {
      setScanMessage(t('cycleCountReportView.noItemHasBarcode', { code: scan.code }));
      return;
    }
    if (match.status === 'ambiguous') {
      setScanMessage(t('cycleCountReportView.moreThanOneItemUses', { code: scan.code, items: match.items.map(i => i.name).join(', ') }));
      return;
    }
    const row = sheet.rows.find(r => r.itemId === match.item.id);
    if (!row) {
      setScanMessage(t('cycleCountReportView.notSheetTickListEvery', { name: match.item.name, code: scan.code }));
      return;
    }
    const nextQty = (row.counted ?? 0) + 1;
    setSheet(current => (current ? enterCount(current, match.item.id, String(nextQty)) : current));
    setScanInput('');
    setScanMessage(burst ? t('cycleCountReportView.scannedViaScannerCountedQuantity', { name: match.item.name, code: scan.code, nextQty }) : t('cycleCountReportView.scannedCountedQuantityNow', { name: match.item.name, code: scan.code, nextQty }));
  };

  return <>
    <InventoryWorkflowTabs label={reportText('r.inventory-workflows', 'Inventory workflows')} idPrefix="inventory" className="px-4"
      value={activeWorkflow} onChange={setActiveWorkflow} tabs={[
        { id: 'cycle-count', label: reportText('r.cycle-count', 'Cycle count'), panelId: 'inventory-workflow-panel' },
        { id: 'warehouse', label: reportText('r.warehouse-operations', 'Warehouse operations'), panelId: 'inventory-workflow-panel' },
      ]} />
    <div role="tabpanel" id="inventory-workflow-panel" aria-labelledby={activeWorkflow === 'cycle-count' ? 'inventory-tab-cycle-count' : 'inventory-tab-warehouse'}>
    {activeWorkflow === 'warehouse' ? <WarehouseOperationsReportView embedded={embedded} /> : <section aria-label={reportText('r.inventory-cycle-count', 'Inventory cycle count')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.inventory-cycle-count', 'Inventory cycle count')}</h2>
    <p className="text-sm text-[var(--muted)]">{reportText('r.a-count-sheet-for-one-place-the-ledger-s-expecte', 'A count sheet for one place: the ledger\'s expected quantity, what was counted, and the variance in units and at each item\'s own cost.')} {t('cycleCountReportView.countPostingNote')}</p>
    {/* R-11 / #926: when the item list is capped in this browser a sheet could leave stock out, so say so */}
    <CappedCollectionsNote testId="cycle-count-capped" keys={['inventory']} what={reportText('r.this-count-sheet', 'this count sheet')} />
    <p className="text-sm text-[var(--muted)]">{reportText('r.a-row-left-blank-is-never-read-as-zero-it-is-lis', 'A row left blank is never read as zero — it is listed as not counted. A row whose stock history does not explain its quantity is marked, so a difference is not blamed on the count before the history is checked. Expected quantities come from the stock-moves ledger (per Location); an item with no history uses its own quantity on hand and says so.')}</p>
    {readProblem && <p role="status" className="text-sm text-[var(--warning,var(--muted))]">{reportText('r.the-stock-moves-ledger-could-not-be-read', 'The stock-moves ledger could not be read (')}{readProblem}{reportText('r.expected-quantities-fall-back-to-each-item-s-own', '); expected quantities fall back to each item\'s own quantity on hand.')}</p>}

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="flex flex-col gap-1">{reportText('r.place', 'Place')}
        <select aria-label={reportText('r.count-place', 'Count place')} className={['input-field', field].filter(Boolean).join(' ')} value={locationId} onChange={event => setLocationId(event.target.value)}>
          <option value={NO_LOCATION}>{reportText('r.no-location', 'No location')}</option>
          {locations.map(node => <option key={node.id} value={node.id}>{node.description || node.id}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1">{reportText('r.count-date', 'Count date')}
        <input aria-label={reportText('r.count-date', 'Count date')} type="date" className={['input-field', field].filter(Boolean).join(' ')} value={date} onChange={event => setDate(event.target.value)} />
      </label>
      <label className="flex items-center gap-2 min-h-11 text-sm text-[var(--text)]">
        <input aria-label={reportText('r.include-every-item', 'Include every item')} type="checkbox" checked={includeZero} onChange={event => setIncludeZero(event.target.checked)} />
        {reportText('r.list-every-item-a-full-count', 'List every item (a full count)')}
      </label>
      <label className="flex flex-col gap-1">{reportText('r.note', 'Note')}
        <input aria-label={reportText('r.count-note', 'Count note')} className={['input-field', field].filter(Boolean).join(' ')} value={note} onChange={event => setNote(event.target.value)} placeholder={reportText('r.why-this-count', 'Why this count')} />
      </label>
      <button type="button" onClick={begin} disabled={!canCount} className="min-h-11 px-4 rounded bg-[var(--text)] text-[var(--surface)] disabled:opacity-50">{reportText('r.open-the-count-sheet', 'Open the count sheet')}</button>
    </div>

    {!sheet && (loading || (moves === null && !readProblem)
      ? <p role="status" className="text-sm text-[var(--muted)]">{loading ? reportText('r.loading-items', 'Loading items…') : reportText('r.reading-the-stock-moves-ledger', 'Reading the stock-moves ledger…')}</p>
      : items.length === 0
        ? <ReportEmptyState
            title={reportText('r.no-items-loaded-yet', 'No items loaded yet')}
            description={reportText('r.add-items-in-inventory-then-open-a-count-sheet', 'Add items in Inventory, then open a count sheet for the place you are counting.')}
            actionLabel={reportText('r.open-inventory', 'Open Inventory')}
            onAction={() => goToPage({ tab: 'inventory' })}
          />
        : <ReportEmptyState
            title={reportText('r.open-a-count-sheet-to-enter-counted-quantities', 'Open a count sheet to enter counted quantities.')}
            description={reportText('r.pick-a-place-and-a-count-date-above-then-open-the-s', 'Pick a place and a count date above, then open the sheet. Nothing is posted from this screen.')}
          />)}

    {sheet && variance && <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">{locationName(sheet.locationId)} — {dates.dateText(sheet.date)}{sheet.note ? ` — ${sheet.note}` : ''}</h3>
        <span className={`text-xs px-2 py-1 rounded ${marked ? 'bg-[var(--panel)] text-[var(--text)]' : 'bg-[var(--panel)] text-[var(--muted)]'}`}>{marked ? fill(reportText('r.ready-marked-by-0', 'Ready — marked by {0}'), { 0: sheet.markedReadyBy || t('cycleCountReportView.person') }) : reportText('r.open', 'Open')}</span>
        <button type="button" onClick={onMarkReady} disabled={marked || Boolean(problem)} className="min-h-11 px-4 rounded border border-[var(--line)] disabled:opacity-50">{reportText('r.mark-ready-no-posting', 'Mark ready (no posting)')}</button>
        <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]"
          onClick={() => downloadCsv(`cycle-count-${sheet.date}`, CSV_HEADERS, sheet.rows.map(row => {
            const divisor = getCurrencyDivisor(currency);
            return [
            row.itemName, row.sku || '', row.expected, row.counted ?? '', row.counted === undefined ? '' : row.counted - row.expected,
            row.unitCostCents / divisor, row.counted === undefined ? '' : ((row.counted - row.expected) * row.unitCostCents) / divisor,
            row.unexplained ? 'No — check the history' : 'Yes',
            ];
          }))}>{reportText('r.export-csv', 'Export CSV')}</button>
      </div>

      <p className="text-sm text-[var(--text)]">
        {variance.countedRows.length} {reportText('r.of', 'of')} {sheet.rows.length} {reportText('r.counted', 'counted ·')} {variance.differences.length} {reportText('r.differ-from-the-ledger-units-short', 'differ from the ledger · units short')} {variance.unitsShort} {reportText('r.units-found', '· units found')} {variance.unitsFound} {reportText('r.variance-2', '· variance')} <strong>{formatCurrency(variance.valueCents, currency)}</strong>
      </p>

      <div className="flex flex-wrap items-end gap-2" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.scan-item-barcode', 'Scan item barcode')}
          <input
            aria-label={reportText('r.scan-item-barcode', 'Scan item barcode')}
            type="text"
            className={['input-field', field].filter(Boolean).join(' ')}
            placeholder={reportText('r.scan-or-type-sku', 'Scan or type SKU')}
            value={scanInput}
            disabled={marked}
            onChange={event => {
              keystrokeTimes.current.push(Date.now());
              setScanInput(event.target.value);
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onScanBarcode();
              }
            }}
          />
        </label>
        <button
          type="button"
          onClick={onScanBarcode}
          disabled={marked}
          className="min-h-11 px-4 rounded border border-[var(--line)] disabled:opacity-50"
        >
          {reportText('r.count-scanned-item-1', 'Count scanned item (+1)')}
        </button>
        {scanMessage && <span className="text-sm text-[var(--muted)]">{scanMessage}</span>}
      </div>

      <div className="min-w-0">
        <ReportSchedule
          caption={reportText('r.count-sheet-and-variance', 'Count sheet and variance')}
          captionClassName="sr-only"
          tableClassName="report-schedule comparison-report-table w-full text-sm min-w-[46rem]"
          headRowClassName="text-start text-xs text-[var(--muted)] border-b border-[var(--line)]"
          rowClassName="border-b border-[var(--line)]/40"
          bodyClassName=""
          rows={sheet.rows.map(row => ({ ...row, variance: variance.countedRows.find(r => r.itemId === row.itemId) }))} rowKey={row => row.itemId}
          columns={[
            { header: reportText('r.item', 'Item'), cell: row => <>{row.itemName}{row.sku ? <span className="text-[var(--muted)]"> ({row.sku})</span> : null}</> },
            { header: reportText('r.expected', 'Expected'), align: 'right', cell: row => row.expected },
            { header: reportText('r.counted-2', 'Counted'), cell: row => <input aria-label={fill(reportText('r.counted-quantity-for-0', 'Counted quantity for {0}'), { 0: row.itemName })} inputMode="decimal" className={['input-field', field].filter(Boolean).join(' ')} value={row.counted === undefined ? '' : String(row.counted)}
                    onChange={event => {
                      const problem = countInputProblem(event.target.value);
                      if (problem) { toast.error(problem); return; }
                      setSheet(current => current ? enterCount(current, row.itemId, event.target.value) : current);
                    }} /> },
            { header: reportText('r.col-difference', 'Difference'), align: 'right', cell: row => row.counted === undefined ? '—' : row.variance?.difference ?? 0 },
            { header: reportText('r.unit-cost', 'Unit cost'), align: 'right', cell: row => formatCurrency(row.unitCostCents, currency) },
            { header: reportText('r.value', 'Value'), align: 'right', cell: row => row.counted === undefined ? '—' : formatCurrency(row.variance?.valueCents ?? 0, currency) },
            { header: reportText('r.expected-figure', 'Expected figure'), cellProps: row => ({ className: row.unexplained ? 'text-[var(--warning,var(--muted))]' : '' }), cell: row => row.unexplained ? row.unexplainedReason || reportText('r.no-check-the-history', 'No — check the history') : reportText('r.yes', 'Yes') },
          ]} />
      </div>

      {problem && !marked && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.not-ready-to-mark', 'Not ready to mark:')} {problem}.</p>}
      {variance.notCounted.length > 0 && <p className="text-sm text-[var(--muted)]">{reportText('r.not-counted-yet', 'Not counted yet (')}{variance.notCounted.length}): {variance.notCounted.map(r => r.itemName).join(', ')} {reportText('r.a-blank-row-is-not-zero', '— a blank row is not zero.')}</p>}
      {variance.unexplained.length > 0 && <p className="text-sm text-[var(--warning,var(--muted))]">{reportText('r.the-history-does-not-explain-the-expected-figure', 'The history does not explain the expected figure for')} {variance.unexplained.map(r => r.itemName).join(', ')}{reportText('r.the-sheet-cannot-be-marked-ready-until-someone-c', '; the sheet cannot be marked ready until someone checks it or records the missing movement.')}</p>}
    </div>}
    </section>}
    </div>
  </>;
}
