import ReportSchedule from '../../../components/reporting/ReportSchedule';
import { commonWords } from '../../../locales/areas/common';

/**
 * Stock history (W-02) of one item, on Inventory: every change to its quantity on hand, oldest
 * first, with why it changed (sold, sale undone, bought, opening stock, adjusted, counted), the
 * change, the quantity after, its value, and the entry it belongs to. Read-only: the server writes
 * the history with each change (src/server/services/stockMoveService.ts). When the history does not
 * end at the quantity on hand it says so (the same rule as the nightly check).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { db } from '../../../firebase';
import { collection, getDocs, query, where } from '../../../lib/db/firestore';
import { useDialog } from '../../../hooks/useDialog';
import { useUIStore } from '../../../stores/useUIStore';
import { NO_LOCATION, orderedMoves, STOCK_MOVE_LABEL, stockByLocation, stockHistoryProblem, transferProblem, type StockMove } from '../../../lib/stockMoves';
import { formatCurrency, formatDate, getLocalDateISO } from '../../../lib/utils';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import type { LedgerKey } from '../../../lib/ledgerCollections';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { toast } from 'sonner';
import type { InventoryItem, PurchaseOrder } from '../../../types';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCollection } from '../../../hooks/useCollection';
import { stockTrail, stockTrailSummary, type StockTrailDocs, type TrailStep } from '../reads/stockTrail';
import { notifyStockMovesChanged } from '../../../lib/cycleCountApi';
import { runCommand, type CommandBody } from '../../../lib/runCommand';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { LoadingState } from '../../../components/ui/LoadingState';

export default function StockHistoryDialog({ item, workspaceId, currency, onClose }: { item: InventoryItem; workspaceId: string; currency: string; onClose: () => void }) {
  const t = useArea(inventoryWords);
  const [moving, setMoving] = useState(false);
  const requestClose = () => { if (moving) return; onClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const openRecord = useUIStore(s => s.openRecord);
  const [moves, setMoves] = useState<StockMove[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const canMove = ['owner', 'accountant', 'bookkeeper'].includes(useCurrentRole());
  const nodes = useLedgerStore(s => s.dimensionNodes || []);
  const locationName = (id: string) => (id === NO_LOCATION ? t('stockHistoryDialog.noLocation') : resolveDimensionLabel(nodes, 'location', id));
  const [move, setMove] = useState({ from: NO_LOCATION, to: '', quantity: '', date: getLocalDateISO() });

  const withUnit = (value: number | string) => `${value}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}`;

  useEffect(() => {
    let live = true;
    getDocs(query(collection(db, 'stockMoves'), where('workspaceId', '==', workspaceId), where('itemId', '==', item.id)))
      .then(snap => { if (live) setMoves(orderedMoves(snap.docs.map(d => ({ ...(d.data() as StockMove), id: d.id })))); })
      .catch(err => { if (live) { setError(err instanceof Error ? err.message : String(err)); setMoves([]); } });
    return () => { live = false; };
  }, [workspaceId, item.id, reload]);

  // DIM-2: where each change came from or went (the document and the party on it), read from what is loaded
  const { loading: docsLoading } = useLedgerCollections('bills', 'invoices', 'creditNotes', 'vendorCredits', 'estimates', 'transactions', 'vendors', 'customers');
  const { data: purchaseOrders, loading: ordersLoading, truncated: ordersTruncated, error: ordersError } = useCollection<PurchaseOrder>('purchaseOrders', { workspaceId, limit: 1000 });
  const bills = useLedgerStore(s => s.bills);
  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const orders = useLedgerStore(s => s.estimates);
  const transactions = useLedgerStore(s => s.transactions);
  const vendors = useLedgerStore(s => s.vendors);
  const customers = useLedgerStore(s => s.customers);
  const truncatedCollections = useLedgerStore(s => s.truncatedCollections);
  // #260 review: each list's own completeness, and the trail worked out once per change of its inputs
  const trail = useMemo(() => {
    if (!moves || moves.length === 0) return null;
    const cut = (k: LedgerKey) => docsLoading || isCollectionCapped(truncatedCollections, k);
    return stockTrail(moves, {
      bills, invoices, creditNotes, vendorCredits, orders, purchaseOrders: purchaseOrders || [], transactions, vendors, customers,
      partial: {
        bills: cut('bills'), invoices: cut('invoices'), creditNotes: cut('creditNotes'), vendorCredits: cut('vendorCredits'), orders: cut('estimates'),
        transactions: cut('transactions'), purchaseOrders: ordersLoading || Boolean(ordersTruncated) || Boolean(ordersError),
      },
    } as unknown as StockTrailDocs);
  }, [moves, bills, invoices, creditNotes, vendorCredits, orders, purchaseOrders, transactions, vendors, customers, truncatedCollections, docsLoading, ordersLoading, ordersTruncated, ordersError]);
  const stepOf = useMemo(() => new Map<string, TrailStep>((trail?.steps || []).map(st => [st.move.id || st.move.seq, st])), [trail]);
  const problem = moves ? stockHistoryProblem(item, moves) : null;
  // W-01: where the units are (an item without a history has all its stock at no location)
  const at = moves && moves.length > 0 ? stockByLocation(moves) : new Map([[NO_LOCATION, Number(item.quantityAtHand) || 0]]);
  const moveProblem = move.quantity ? transferProblem({ quantity: Number(move.quantity), from: move.from, to: move.to.trim() }, at) : null;
  const doMove = async () => {
    if (moving || moveProblem || !move.quantity) return;
    setMoving(true);
    try {
      await runCommand<CommandBody>({ path: '/api/v1/inventory/transfer', method: 'POST', body: { workspaceId, itemId: item.id, from: move.from, to: move.to.trim(), quantity: Number(move.quantity), date: move.date } });
      notifyStockMovesChanged(workspaceId);
      toast.success(t('stockHistoryDialog.moved', { quantity: move.quantity, locationName: locationName(move.to.trim()) }));
      setMove(m => ({ ...m, quantity: '' }));
      setReload(n => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setMoving(false);
    }
  };
  const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div role="region" aria-labelledby={titleId} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{fillNodes(t('stockHistoryDialog.stockHistory'), { name: <bdi>{item.name}</bdi> })}</h2>
          <button type="button" onClick={requestClose} disabled={moving} aria-busy={moving} aria-label={t('stockHistoryDialog.close')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          {moving && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        </div>
        <div className="p-5 space-y-3 text-sm">
          <p className="text-xs text-[var(--muted)]">{t('stockHistoryDialog.handNowEveryChangeBelow', { quantityAtHand: item.quantityAtHand })}</p>
          {error && <p role="alert" className="text-xs text-[var(--neg)]">{t('stockHistoryDialog.historyCouldNotBeLoaded', { error })}</p>}
          {problem && <p role="alert" className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{t('stockHistoryDialog.countStockSetRight', { problem })}</p>}
          {trail && <p className="text-xs text-[var(--muted)]" data-testid="stock-trail-summary">{t('stockHistoryDialog.whereCameFrom', { stockTrailSummary: stockTrailSummary(trail) })}</p>}
          {(at.size > 1 || [...at.keys()].some(k => k !== NO_LOCATION)) && (
            <ul aria-label={t('stockHistoryDialog.location')} className="flex flex-wrap gap-2 text-xs">
              {[...at.entries()].map(([where, n]) => (
                <li key={where || 'none'} className="rounded-full border border-[var(--line)] px-2.5 py-0.5"><bdi>{locationName(where)}</bdi>: <span className="font-mono">{n}</span></li>
              ))}
            </ul>
          )}
          {canMove && moves !== null && (
            <fieldset disabled={moving} className="flex flex-wrap items-end gap-2 text-xs rounded-lg border border-[var(--line)] p-3">
              <legend className="px-1 font-semibold text-[var(--muted)]">{t('stockHistoryDialog.moveStockBetweenLocations')}</legend>
              <label className="flex flex-col gap-0.5">{t('stockHistoryDialog.from')}
                <select value={move.from} onChange={e => setMove(m => ({ ...m, from: e.target.value }))} className="input-field rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1">
                  {[...at.keys()].map(where => <option key={where || 'none'} value={where}>{locationName(where)} ({at.get(where)})</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-0.5">{t('stockHistoryDialog.to')}
                <input list="stock-locations" value={move.to} onChange={e => setMove(m => ({ ...m, to: e.target.value }))} placeholder={t('consignmentStockPanel.location')} className="input-field w-32 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1" />
              </label>
              <datalist id="stock-locations">{nodes.filter(n => n.dimensionId === 'location').map(n => <option key={n.id} value={n.id}>{n.description}</option>)}</datalist>
              <label className="flex flex-col gap-0.5">{t('stockHistoryDialog.howMany')}
                <input inputMode="decimal" value={move.quantity} onChange={e => setMove(m => ({ ...m, quantity: e.target.value }))} className="input-field w-20 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-right font-mono" />
              </label>
              <label className="flex flex-col gap-0.5">{t('stockAccountFields.date')}
                <input type="date" value={move.date} onChange={e => setMove(m => ({ ...m, date: e.target.value }))} className="input-field rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1" />
              </label>
              <button type="button" onClick={() => void doMove()} disabled={moving || !move.quantity || Boolean(moveProblem)} aria-busy={moving} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 font-semibold text-[var(--on-brass)] disabled:opacity-50">{moving ? t('inventory.moving') : t('stockHistoryDialog.move')}{moving && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              {moveProblem && <p role="status" className="w-full text-[var(--warn)] dark:text-[var(--warn)]">{moveProblem}</p>}
            </fieldset>
          )}
          {ordersError && <p role="alert" className="text-xs text-[var(--neg)]">{t('stockHistoryDialog.couldNotLoadPurchaseOrders')}</p>}
          {moves === null ? <LoadingState label={t('stockHistoryDialog.loading')} rows={3} /> : moves.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{t('stockHistoryDialog.noRecordedChangesYetChanges')}</p>
          ) : (
            <ReportSchedule
              caption={<>{t('stockHistoryDialog.changesStockOldestFirst', { name: item.name })}</>}
              captionClassName="sr-only"
              tableClassName="w-full text-xs"
              headRowClassName="text-[var(--muted)] border-b border-[var(--line)]"
              bodyClassName=""
              rowClassName="border-b border-[var(--line)]/50"
              rows={moves}
              rowKey={(m) => m.id || m.seq}
              rowHeaderClassName="font-normal text-start"
              columns={[
                { header: t('stockAccountFields.date'), headClassName: 'text-left font-semibold py-1', className: 'py-1', cell: (m) => formatDate(m.date) },
                {
                  header: t('stockHistoryDialog.what'),
                  headClassName: 'text-left font-semibold py-1', className: 'py-1',
                  cell: (m) => (
                    <>
                      {STOCK_MOVE_LABEL[m.kind] || m.kind}
                      {m.locationId ? (
                        <span className="text-[var(--muted)]">
                          {' '}
                          · <bdi>{locationName(m.locationId)}</bdi>
                        </span>
                      ) : null}
                    </>
                  ),
                },
                {
                  header: t('stockAdjustDialog.change'),
                  headClassName: 'text-right font-semibold py-1',
                  cellProps: (m) => ({ className: `py-1 text-right font-mono ${m.quantity < 0 ? 'text-[var(--neg)]' : 'text-[var(--pos)] dark:text-[var(--pos)]'}` }),
                  cell: (m) => withUnit(signed(m.quantity)),
                },
                { header: t('stockHistoryDialog.handAfter'), headClassName: 'text-right font-semibold py-1', className: 'py-1 text-right font-mono', cell: (m) => withUnit(m.quantityAfter) },
                { header: t('stockCountDialog.value'), headClassName: 'text-right font-semibold py-1', className: 'py-1 text-right font-mono', cell: (m) => formatCurrency(m.valueCents, currency) },
                {
                  header: t('stockHistoryDialog.from2'),
                  headClassName: 'text-left font-semibold py-1 pl-3', className: 'py-1 pl-3',
                  cell: (m) => <TrailCell step={stepOf.get(m.id || m.seq)} labelName={(dim, id) => resolveDimensionLabel(nodes, dim, id)} />,
                },
                {
                  header: <span className="sr-only">{t('stockHistoryDialog.entry')}</span>,
                  headClassName: 'py-1', className: 'py-1 text-right',
                  cell: (m) =>
                    m.transactionId && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          openRecord({ type: 'transaction', id: String(m.transactionId) });
                        }}
                        className="text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance"
                      >
                        {t('stockHistoryDialog.entry')}<span className="sr-only"> {t('stockHistoryDialog.of', { date: formatDate(m.date) })}</span>
                      </button>
                    ),
                },
              ]}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** DIM-2: the document and party of one change; a missing link is named, an unrecorded origin says so. */
function TrailCell({ step, labelName }: { step?: TrailStep; labelName: (dimensionId: string, id: string) => string }) {
  const t = useArea(inventoryWords);
  if (!step) return null;
  if (step.origin === 'not-recorded') return <span className="text-[var(--muted)]">{t('stockHistoryDialog.originNotRecorded')}</span>;
  if (step.origin === 'internal') return <span className="text-[var(--muted)]">{step.move.kind === 'purchase' || step.move.kind === 'purchase-reversal' ? t('stockHistoryDialog.stockAdjustmentNoBill') : t('stockHistoryDialog.insideBusiness')}{step.purpose ? <>: <bdi>{step.purpose}</bdi></> : null}</span>;
  return (
    <span>
      {step.party && <bdi>{step.party.name}</bdi>}
      {step.document && <span className="text-[var(--muted)]">{step.party ? ' · ' : ''}{step.document.label}</span>}
      {step.sourceLine && <span className="text-[var(--muted)]">{step.document?.type === 'vendor-credit' ? ' · ' : ', '}{step.sourceLine}</span>}
      {step.purchaseOrder && <span className="text-[var(--muted)]"> · {step.purchaseOrder.label}{step.purchaseOrder.receipts.length ? ` ${t('stockHistoryDialog.received', { receipts: step.purchaseOrder.receipts.join(', ') })}` : ''}</span>}
      {step.labels && <span className="block text-[var(--muted)]">{Object.entries(step.labels).map(([dim, id]) => <bdi key={dim}>{labelName(dim, id)}</bdi>).reduce<React.ReactNode[]>((all, el, i) => (i ? [...all, ' · ', el] : [el]), [])}</span>}
      {step.missing.map(m => <span key={m} className="block text-[var(--warn)] dark:text-[var(--warn)]">{m}</span>)}
    </span>
  );
}
