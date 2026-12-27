/**
 * A-34 + BF-05 phase 1: Consignment stock panel on Inventory.
 *
 * BF-05 phase 1: marks Location label values as consignee locations (`at-customer`), reports
 * units and cost per consignee location from `stockMoves`, and prevents unassigning while units
 * remain at the location. Also keeps legacy item-level marks (`InventoryItem.consignment`) visible
 * until phase 4 retires them. Read-only for postings: nothing here writes to the ledger.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { downloadCsv } from '../../../lib/csvExport';
import { formatCurrency } from '../../../lib/utils';
import { runNamedCommand } from '../../../lib/commandByName';
import { commandErrorMessage } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { loadWorkspaceStockMoves, subscribeStockMovesChanged } from '../../../lib/cycleCountApi';
import { db } from '../../../firebase';
import { collection, onSnapshot, query, where } from '../../../lib/db/firestore';
import { orderedMoves, type StockMove } from '../../../lib/stockMoves';
import type { Bill, DimensionNode, Transaction } from '../../../types';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useOlderEntries } from '../../../hooks/useOlderEntries';
import { OlderEntriesNote } from '../../../components/common/OlderEntriesNote';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import {
  CONSIGNEE_LOCATION_CSV_HEADERS,
  CONSIGNMENT_CSV_HEADERS,
  consigneeLocationCsvRows,
  consigneeLocationRows,
  consignmentCsvRows,
  consignmentRows,
  consignmentSummary,
  isConsigneeLocationNode,
  isConsignorLocationNode,
  type ConsignmentItem,
} from '../../../lib/consignmentStock';
import { RowTable } from '../../../components/ui/RowTable';
import ConsignorSupplierSection from './ConsignorSupplierSection';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

export interface ConsignmentStockPanelProps {
  items: ConsignmentItem[];
  currency: string;
  /** Optional injection for deterministic tests; falls back to `loadWorkspaceStockMoves`. */
  moves?: StockMove[];
  nodes?: DimensionNode[];
  locationNodes?: DimensionNode[];
  customers?: Array<{ id: string; name?: string }>;
  vendors?: Array<{ id: string; name?: string }>;
  transactions?: Transaction[];
  bills?: Bill[];
  canEditLocations?: boolean;
}

const CONSIGNED_SALES = { kind: 'consignment' } as const;

export default function ConsignmentStockPanel({
  items,
  currency,
  moves: propMoves,
  nodes: propNodes,
  locationNodes: propLocationNodes,
  customers: propCustomers,
  vendors: propVendors,
  transactions: propTransactions,
  bills: propBills,
  canEditLocations: propCanEdit,
}: ConsignmentStockPanelProps) {
  const t = useArea(inventoryWords);
  useLedgerCollections('customers', 'vendors', 'bills');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const storeNodes = useLedgerStore(s => s.dimensionNodes || []);
  const setStoreNodes = useLedgerStore(s => s.setDimensionNodes);
  const storeCustomers = useLedgerStore(s => s.customers || []);
  const storeVendors = useLedgerStore(s => s.vendors || []);
  // what a supplier is owed counts every sale of their goods that is not settled, however old
  const older = useOlderEntries(propTransactions ? null : CONSIGNED_SALES);
  const storeBills = useLedgerStore(s => s.bills || []);
  const role = useCurrentRole();
  const canEditLocations = propCanEdit ?? Boolean(workspaceId && hasRoleAtLeast(role, 'bookkeeper'));
  const latestAssignSeq = useRef(0);

  const nodes = propNodes ?? propLocationNodes ?? storeNodes;
  const customers = propCustomers ?? storeCustomers;
  const vendors = propVendors ?? storeVendors;
  const transactions = propTransactions ?? older.entries;
  const bills = propBills ?? storeBills;
  const locationNodes = useMemo(
    () => nodes.filter(n => n.dimensionId === 'location' && n.status !== 'archived'),
    [nodes],
  );
  const consigneeNodes = useMemo(
    () => locationNodes.filter(isConsigneeLocationNode),
    [locationNodes],
  );
  const consignorNodes = useMemo(
    () => locationNodes.filter(isConsignorLocationNode),
    [locationNodes],
  );

  const [loadedMoves, setLoadedMoves] = useState<StockMove[]>([]);
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedLocId, setSelectedLocId] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [savingMark, setSavingMark] = useState(false);
  const dismissKey = `lf_bf05_legacy_dismissed_${workspaceId || 'guest'}`;
  const [legacyPromptDismissed, setLegacyPromptDismissed] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem(dismissKey) === '1';
    } catch {
      return false;
    }
  });

  const itemsQtySignature = useMemo(
    () => items.map(it => `${it.id}:${it.quantityAtHand}:${it.unitCostCents}`).join('|'),
    [items],
  );
  const consignmentNodeIdsKey = useMemo(
    () => [...consigneeNodes, ...consignorNodes].map(n => n.id).sort((a, b) => a.localeCompare(b)).join('|'),
    [consigneeNodes, consignorNodes],
  );

  useEffect(() => {
    if (propMoves !== undefined || !workspaceId || !consignmentNodeIdsKey) return;
    let active = true;
    const refresh = () => {
      void loadWorkspaceStockMoves(workspaceId)
        .then(result => {
          if (active) { setLoadedMoves(result); setLoadError(''); }
        })
        .catch(() => { if (active) setLoadError(inventoryWords.t('consignmentStockPanel.couldNotLoadStockMoves')); });
    };
    refresh();
    const q = query(collection(db, 'stockMoves'), where('workspaceId', '==', workspaceId));
    const unsubSnap = onSnapshot(
      q,
      snapshot => {
        if (active) {
          setLoadedMoves(orderedMoves(snapshot.docs.map(d => ({ ...(d.data() as StockMove), id: d.id }))));
          setLoadError('');
        }
      },
      () => { if (active) setLoadError(inventoryWords.t('consignmentStockPanel.couldNotLoadStockMoves')); },
    );
    const unsubLocal = subscribeStockMovesChanged(workspaceId, refresh);
    return () => {
      active = false;
      unsubSnap();
      unsubLocal();
    };
  }, [propMoves, workspaceId, consignmentNodeIdsKey, itemsQtySignature, reloadToken]);

  const effectiveMoves = propMoves ?? loadedMoves;
  const locRows = useMemo(
    () => consigneeLocationRows({ items, moves: effectiveMoves, nodes, customers }),
    [items, effectiveMoves, nodes, customers],
  );
  const locTotalCents = useMemo(
    () => locRows.reduce((sum, r) => sum + r.valueCents, 0),
    [locRows],
  );

  const legacyRows = useMemo(() => consignmentRows(items), [items]);
  const legacySummary = useMemo(() => consignmentSummary(items), [items]);

  const canShowAssigner = canEditLocations && locationNodes.length > 0;
  if (!locRows.length && !legacyRows.length && !consigneeNodes.length && !consignorNodes.length && !canShowAssigner) return null;
  const money = (cents: number) => formatCurrency(cents, currency);

  const assignConsignee = async (nodeId: string, customerId: string | null) => {
    if (!workspaceId || !nodeId) return;
    const targetWorkspaceId = workspaceId;
    const seq = ++latestAssignSeq.current;
    setSavingMark(true);
    try {
      const nextConsignment = customerId ? { kind: 'at-customer' as const, customerId } : null;
      await runNamedCommand(
        'workspace.dimensionnode',
        { dimensionId: 'location', nodeId, fields: { consignment: nextConsignment } },
        { workspaceId: targetWorkspaceId },
      );
      if (seq !== latestAssignSeq.current || useAuthStore.getState().currentWorkspaceId !== targetWorkspaceId) return;
      const latestNodes = useLedgerStore.getState().dimensionNodes || [];
      setStoreNodes(
        latestNodes.map(n =>
          n.dimensionId === 'location' && n.id === nodeId
            ? { ...n, consignment: nextConsignment }
            : n,
        ),
      );
      toast.success(customerId ? t('consignmentStockPanel.markedLocationAsHeldCustomer') : t('consignmentStockPanel.clearedConsigneeCustomerMark'));
      setSelectedLocId('');
      setSelectedCustomerId('');
    } catch (err) {
      if (seq !== latestAssignSeq.current || useAuthStore.getState().currentWorkspaceId !== targetWorkspaceId) return;
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      if (seq === latestAssignSeq.current) setSavingMark(false);
    }
  };

  return (
    <section aria-labelledby="consignment-heading" className="bg-[var(--surface)] rounded-[40px] border border-[var(--line)] p-6 shadow-sm space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="consignment-heading" className="text-lg font-black text-[var(--text)]">{t('consignmentStockPanel.consignmentStock')}</h2>
          <p className="text-xs text-[var(--muted)] font-medium mt-1">
            {locRows.length > 0 && (
              <>
                {t('consignmentStockPanel.consigneeLocationsLineS', { count: locRows.length, amount: money(locTotalCents) })}{' '}
              </>
            )}
            {legacyRows.length > 0 && (
              <>
                {t('consignmentStockPanel.whatHereButSuppliersItems', { heldCount: legacySummary.heldCount, amount: money(legacySummary.heldFromSupplierCents), atCount: legacySummary.atCount, amount2: money(legacySummary.atCustomerCents) })}{' '}
              </>
            )}
            {t('consignmentStockPanel.nothingHerePostedLedgerRevenue')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {locRows.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsv('consignee-locations.csv', CONSIGNEE_LOCATION_CSV_HEADERS, consigneeLocationCsvRows(locRows, currency))}
              className="btn-tonal min-h-11 px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest"
            >
              {t('consignmentStockPanel.downloadConsigneeCsv')}
            </button>
          )}
          {legacyRows.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsv('consignment-stock.csv', CONSIGNMENT_CSV_HEADERS, consignmentCsvRows(items, currency))}
              className="btn-tonal min-h-11 px-4 py-3 rounded-2xl text-xs font-black uppercase tracking-widest"
            >
              {t('consignmentStockPanel.downloadCsv')}
            </button>
          )}
        </div>
      </div>

      {canEditLocations && locationNodes.length > 0 && customers.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignmentStockPanel.consigneeLocation')}
            <select
              aria-label={t('consignmentStockPanel.consigneeLocation')}
              value={selectedLocId}
              onChange={e => setSelectedLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignmentStockPanel.chooseLocation')}</option>
              {locationNodes.map(loc => (
                <option key={loc.id} value={loc.id}>
                  {loc.description || loc.id}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignmentStockPanel.heldCustomer')}
            <select
              aria-label={t('consignmentStockPanel.heldCustomer')}
              value={selectedCustomerId}
              onChange={e => setSelectedCustomerId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignmentStockPanel.chooseCustomer')}</option>
              {customers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name || c.id}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={savingMark || !selectedLocId || !selectedCustomerId}
            aria-busy={savingMark}
            onClick={() => void assignConsignee(selectedLocId, selectedCustomerId)}
            className="btn-tonal min-h-11 px-3 font-semibold"
          >
            {savingMark ? t('inventory.saving') : t('consignmentStockPanel.markAsConsignee')}
          </button>
          {consigneeNodes.map(cn => (
            <span key={cn.id} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[var(--text)]">
              <bdi>{cn.description || cn.id}</bdi>
              <button
                type="button"
                disabled={savingMark}
                aria-busy={savingMark}
                onClick={() => void assignConsignee(cn.id, null)}
                className="btn-danger px-2 py-1 text-xs font-semibold link-affordance"
              >
                {savingMark ? t('inventory.removing') : t('consignmentStockPanel.unmark')}<span className="sr-only"> {cn.description || cn.id}</span>
              </button>
            </span>
          ))}
        </div>
      )}

      {locRows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label={t('consignmentStockPanel.consigneeLocationStockRows')} tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>{t('consignmentStockPanel.oursHeldCustomerLocationsLocation')}</>}
            rows={locRows}
            rowKey={row => row.rowKey}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            footer={
              <tr className="border-t border-[var(--line)]">
                <th scope="row" colSpan={5} className="px-4 py-3 text-right text-xs font-black uppercase tracking-widest text-[var(--muted)]">
                  {t('consignmentStockPanel.totalConsignees')}
                </th>
                <td className="px-4 py-3 text-sm text-right tabular-nums font-black">{money(locTotalCents)}</td>
              </tr>
            }
            columns={[
              { header: t('consignmentStockPanel.location'), className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.locationName}</bdi> },
              { header: t('consignmentStockPanel.customer'), className: 'px-4 py-3 text-sm text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.customerName}</bdi> },
              { header: t('consignmentStockPanel.item'), className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.itemName}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: t('consignmentStockPanel.quantity'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: t('consignmentStockPanel.unitCost'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.unitCostCents) },
              { header: t('consignmentStockPanel.valueCost'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.valueCents) },
            ]}
          />
        </div>
      )}

      {loadError && <p role="alert" className="text-xs text-[var(--neg)]">{loadError} <button type="button" className="underline font-semibold" onClick={() => setReloadToken(n => n + 1)}>{t('inventory.tryAgain')}</button></p>}
      <OlderEntriesNote read={older} />
      <ConsignorSupplierSection
        workspaceId={workspaceId}
        baseCurrency={currency}
        canEdit={canEditLocations}
        items={items}
        locationNodes={locationNodes}
        allNodes={nodes}
        vendors={vendors}
        moves={effectiveMoves}
        transactions={transactions}
        bills={bills}
        onNodesChanged={updater => setStoreNodes(updater(useLedgerStore.getState().dimensionNodes || []))}
        onMovesChanged={() => {
          if (workspaceId && propMoves === undefined) {
            void loadWorkspaceStockMoves(workspaceId).then(result => { setLoadedMoves(result); setLoadError(''); }).catch(() => setLoadError(t('consignmentStockPanel.couldNotLoadStockMoves')));
          }
        }}
      />

      {legacyRows.length > 0 && !legacyPromptDismissed && (
        <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--warn-line)]/60 bg-[var(--warn)]/10 p-4 text-xs text-[var(--text)]">
          <div>
            <strong>{legacyRows.length === 1 ? t('consignmentStockPanel.legacyItemLevelConsignmentDetected') : t('consignmentStockPanel.legacyItemLevelConsignmentDetected2', { count: legacyRows.length })}</strong>{' '}
            {t('consignmentStockPanel.consignmentNowTrackedPerLocation')}
          </div>
          <button
            type="button"
            onClick={() => {
              setLegacyPromptDismissed(true);
              try { window.localStorage?.setItem(dismissKey, '1'); } catch { /* ignore */ }
            }}
            className="btn-tonal px-3 py-1.5 font-semibold"
          >
            {t('consignmentStockPanel.dismiss')}
          </button>
        </div>
      )}

      {legacyRows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label={t('consignmentStockPanel.consignmentStockRows')} tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>{t('consignmentStockPanel.consignmentStockItemDirectionQuantity')}</>}
            rows={legacyRows}
            rowKey={row => row.id}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            footer={
              <tr className="border-t border-[var(--line)]">
                <th scope="row" colSpan={4} className="px-4 py-3 text-right text-xs font-black uppercase tracking-widest text-[var(--muted)]">
                  {t('consignmentStockPanel.totalCost')}
                </th>
                <td className="px-4 py-3 text-sm text-right tabular-nums font-black">{money(legacySummary.totalCents)}</td>
              </tr>
            }
            columns={[
              { header: t('consignmentStockPanel.item'), className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.name}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: t('consignmentStockPanel.direction'), className: 'px-4 py-3 text-xs font-semibold text-[var(--muted)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.directionLabel },
              { header: t('consignmentStockPanel.quantity'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: t('consignmentStockPanel.unitCost'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.unitCostCents) },
              { header: t('consignmentStockPanel.valueCost'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.valueCents) },
            ]}
          />
        </div>
      )}
    </section>
  );
}
