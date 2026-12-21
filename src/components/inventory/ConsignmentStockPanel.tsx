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
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency } from '../../lib/utils';
import { runNamedCommand } from '../../lib/commandByName';
import { commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { loadWorkspaceStockMoves, subscribeStockMovesChanged } from '../../lib/cycleCountApi';
import { db } from '../../firebase';
import { collection, onSnapshot, query, where } from '../../lib/db/firestore';
import { orderedMoves, type StockMove } from '../../lib/stockMoves';
import type { Bill, DimensionNode, Transaction } from '../../types';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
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
} from '../../lib/consignmentStock';
import { RowTable } from '../ui/RowTable';
import ConsignorSupplierSection from './ConsignorSupplierSection';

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
  useLedgerCollections('customers', 'vendors', 'bills');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const storeNodes = useLedgerStore(s => s.dimensionNodes || []);
  const setStoreNodes = useLedgerStore(s => s.setDimensionNodes);
  const storeCustomers = useLedgerStore(s => s.customers || []);
  const storeVendors = useLedgerStore(s => s.vendors || []);
  const storeTransactions = useLedgerStore(s => s.transactions || []);
  const storeBills = useLedgerStore(s => s.bills || []);
  const role = useCurrentRole();
  const canEditLocations = propCanEdit ?? Boolean(workspaceId && hasRoleAtLeast(role, 'bookkeeper'));
  const latestAssignSeq = useRef(0);

  const nodes = propNodes ?? propLocationNodes ?? storeNodes;
  const customers = propCustomers ?? storeCustomers;
  const vendors = propVendors ?? storeVendors;
  const transactions = propTransactions ?? storeTransactions;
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
          if (active) setLoadedMoves(result);
        })
        .catch(() => undefined);
    };
    refresh();
    const q = query(collection(db, 'stockMoves'), where('workspaceId', '==', workspaceId));
    const unsubSnap = onSnapshot(
      q,
      snapshot => {
        if (active) {
          setLoadedMoves(orderedMoves(snapshot.docs.map(d => ({ ...(d.data() as StockMove), id: d.id }))));
        }
      },
      () => undefined,
    );
    const unsubLocal = subscribeStockMovesChanged(workspaceId, refresh);
    return () => {
      active = false;
      unsubSnap();
      unsubLocal();
    };
  }, [propMoves, workspaceId, consignmentNodeIdsKey, itemsQtySignature]);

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
      toast.success(customerId ? 'Marked location as held at customer' : 'Cleared consignee customer mark');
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
          <h2 id="consignment-heading" className="text-lg font-black text-[var(--text)]">Consignment stock</h2>
          <p className="text-xs text-[var(--muted)] font-medium mt-1">
            {locRows.length > 0 && (
              <>
                At consignee locations: {locRows.length} line(s), {money(locTotalCents)}.{' '}
              </>
            )}
            {legacyRows.length > 0 && (
              <>
                What is here but a supplier&rsquo;s ({legacySummary.heldCount} items, {money(legacySummary.heldFromSupplierCents)}),
                and what is ours but elsewhere ({legacySummary.atCount} items, {money(legacySummary.atCustomerCents)}), at the item&rsquo;s cost.{' '}
              </>
            )}
            Nothing here is posted to the ledger; revenue and COGS post only when an invoice for sold units posts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {locRows.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsv('consignee-locations.csv', CONSIGNEE_LOCATION_CSV_HEADERS, consigneeLocationCsvRows(locRows, currency))}
              className="px-4 py-3 rounded-2xl border border-[var(--line)] text-xs font-black uppercase tracking-widest text-[var(--text)]"
            >
              Download consignee CSV
            </button>
          )}
          {legacyRows.length > 0 && (
            <button
              type="button"
              onClick={() => downloadCsv('consignment-stock.csv', CONSIGNMENT_CSV_HEADERS, consignmentCsvRows(items, currency))}
              className="px-4 py-3 rounded-2xl border border-[var(--line)] text-xs font-black uppercase tracking-widest text-[var(--text)]"
            >
              Download CSV
            </button>
          )}
        </div>
      </div>

      {canEditLocations && locationNodes.length > 0 && customers.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Consignee location
            <select
              aria-label="Consignee location"
              value={selectedLocId}
              onChange={e => setSelectedLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose a location…</option>
              {locationNodes.map(loc => (
                <option key={loc.id} value={loc.id}>
                  {loc.description || loc.id}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Held at customer
            <select
              aria-label="Held at customer"
              value={selectedCustomerId}
              onChange={e => setSelectedCustomerId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose a customer…</option>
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
            onClick={() => void assignConsignee(selectedLocId, selectedCustomerId)}
            className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-50"
          >
            Mark as consignee
          </button>
          {consigneeNodes.map(cn => (
            <span key={cn.id} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[var(--text)]">
              <bdi>{cn.description || cn.id}</bdi>
              <button
                type="button"
                disabled={savingMark}
                onClick={() => void assignConsignee(cn.id, null)}
                className="text-[var(--neg)] hover:underline"
              >
                Unmark<span className="sr-only"> {cn.description || cn.id}</span>
              </button>
            </span>
          ))}
        </div>
      )}

      {locRows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label="Consignee location stock rows" tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>Ours held at customer locations: location, customer, item, quantity and value at cost</>}
            rows={locRows}
            rowKey={row => row.rowKey}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            footer={
              <tr className="border-t border-[var(--line)]">
                <th scope="row" colSpan={5} className="px-4 py-3 text-right text-xs font-black uppercase tracking-widest text-[var(--muted)]">
                  Total at consignees
                </th>
                <td className="px-4 py-3 text-sm text-right tabular-nums font-black">{money(locTotalCents)}</td>
              </tr>
            }
            columns={[
              { header: 'Location', className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.locationName}</bdi> },
              { header: 'Customer', className: 'px-4 py-3 text-sm text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.customerName}</bdi> },
              { header: 'Item', className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.itemName}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: 'Quantity', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: 'Unit cost', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.unitCostCents) },
              { header: 'Value at cost', align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.valueCents) },
            ]}
          />
        </div>
      )}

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
            void loadWorkspaceStockMoves(workspaceId).then(setLoadedMoves).catch(() => undefined);
          }
        }}
      />

      {legacyRows.length > 0 && !legacyPromptDismissed && (
        <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--warn-line)]/60 bg-[var(--warn)]/10 p-4 text-xs text-[var(--text)]">
          <div>
            <strong>Legacy item-level consignment detected ({legacyRows.length} item{legacyRows.length === 1 ? '' : 's'}):</strong>{' '}
            consignment is now tracked per Location label (held at a customer or held from a supplier) so mixed owned and consigned stock stay separate. Move these units to a marked Location above, then edit the item to clear its legacy mark.
          </div>
          <button
            type="button"
            onClick={() => {
              setLegacyPromptDismissed(true);
              try { window.localStorage?.setItem(dismissKey, '1'); } catch { /* ignore */ }
            }}
            className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 font-semibold text-[var(--text)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {legacyRows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label="Consignment stock rows" tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>Consignment stock: item, direction, quantity and value at cost</>}
            rows={legacyRows}
            rowKey={row => row.id}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            footer={
              <tr className="border-t border-[var(--line)]">
                <th scope="row" colSpan={4} className="px-4 py-3 text-right text-xs font-black uppercase tracking-widest text-[var(--muted)]">
                  Total at cost
                </th>
                <td className="px-4 py-3 text-sm text-right tabular-nums font-black">{money(legacySummary.totalCents)}</td>
              </tr>
            }
            columns={[
              { header: 'Item', className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.name}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: 'Direction', className: 'px-4 py-3 text-xs font-semibold text-[var(--muted)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.directionLabel },
              { header: 'Quantity', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: 'Unit cost', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.unitCostCents) },
              { header: 'Value at cost', align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => money(row.valueCents) },
            ]}
          />
        </div>
      )}
    </section>
  );
}
