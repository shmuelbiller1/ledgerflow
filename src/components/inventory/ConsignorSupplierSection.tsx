/**
 * BF-05 phases 2 & 3: Supplier-owned consignment locations (`from-supplier`),
 * non-posting receive/return movements (`inventory.consignmentMove`), and
 * vendor settlement draft generation (`bill.create` with `status: 'draft'`).
 */
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { downloadCsv } from '../../lib/csvExport';
import { amountStep, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { runNamedCommand } from '../../lib/commandByName';
import { commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import {
  CONSIGNOR_LOCATION_CSV_HEADERS,
  buildConsignmentSettlementDraftBill,
  consignorLocationCsvRows,
  consignorLocationRows,
  isConsignorLocationNode,
  unsettledConsignmentSales,
  type ConsignmentItem,
} from '../../lib/consignmentStock';
import type { StockMove } from '../../lib/stockMoves';
import type { Bill, DimensionNode, Transaction } from '../../types';
import { RowTable } from '../ui/RowTable';

export interface ConsignorSupplierSectionProps {
  workspaceId: string | null;
  baseCurrency: string;
  canEdit: boolean;
  items: ConsignmentItem[];
  locationNodes: DimensionNode[];
  allNodes: DimensionNode[];
  vendors: Array<{ id: string; name?: string }>;
  moves: StockMove[];
  transactions: Transaction[];
  bills: Bill[];
  onNodesChanged?: (updater: (prev: DimensionNode[]) => DimensionNode[]) => void;
  onMovesChanged?: () => void;
}

export default function ConsignorSupplierSection({
  workspaceId,
  baseCurrency,
  canEdit,
  items,
  locationNodes,
  allNodes,
  vendors,
  moves,
  transactions,
  bills,
  onNodesChanged,
  onMovesChanged,
}: ConsignorSupplierSectionProps) {
  const consignorNodes = useMemo(
    () => locationNodes.filter(isConsignorLocationNode),
    [locationNodes],
  );
  const rows = useMemo(
    () => consignorLocationRows({ items, moves, nodes: allNodes, vendors, baseCurrency }),
    [items, moves, allNodes, vendors, baseCurrency],
  );
  const unsettledByLoc = useMemo(() => {
    const map = new Map<string, ReturnType<typeof unsettledConsignmentSales>>();
    for (const cn of consignorNodes) {
      const list = unsettledConsignmentSales({ transactions, bills, locationId: cn.id });
      if (list.length > 0) map.set(cn.id, list);
    }
    return map;
  }, [consignorNodes, transactions, bills]);

  const [locId, setLocId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [agreedCostMajor, setAgreedCostMajor] = useState('');
  const [costCurrency, setCostCurrency] = useState(baseCurrency);

  const [moveDir, setMoveDir] = useState<'receive' | 'return'>('receive');
  const [moveLocId, setMoveLocId] = useState('');
  const [moveItemId, setMoveItemId] = useState('');
  const [moveQty, setMoveQty] = useState('1');
  const [busy, setBusy] = useState(false);

  const saveConsignorMark = async (targetLocId: string, nextVendorId: string | null) => {
    if (!workspaceId || !targetLocId) return;
    setBusy(true);
    try {
      const ccy = (costCurrency || baseCurrency).toUpperCase();
      const parsedCost = agreedCostMajor.trim() !== ''
        ? { cents: Math.round(Number(agreedCostMajor) * 10 ** currencyDigits(ccy)), currency: ccy }
        : undefined;
      const nextMark = nextVendorId
        ? { kind: 'from-supplier' as const, vendorId: nextVendorId, ...(parsedCost ? { unitCost: parsedCost } : {}) }
        : null;
      await runNamedCommand(
        'workspace.dimensionnode',
        { dimensionId: 'location', nodeId: targetLocId, fields: { consignment: nextMark } },
        { workspaceId },
      );
      onNodesChanged?.(prev =>
        prev.map(n => (n.dimensionId === 'location' && n.id === targetLocId ? { ...n, consignment: nextMark } : n)),
      );
      toast.success(nextVendorId ? 'Saved supplier consignment location' : 'Cleared supplier consignment mark');
      setLocId('');
      setVendorId('');
      setAgreedCostMajor('');
      return true;
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitConsignmentMove = async () => {
    if (!workspaceId || !moveLocId || !moveItemId) return;
    const qty = Number(moveQty);
    if (!Number.isInteger(qty) || qty <= 0) {
      toast.error('Enter a whole quantity greater than zero.');
      return;
    }
    setBusy(true);
    try {
      await runNamedCommand(
        'inventory.consignmentmove',
        {
          direction: moveDir,
          itemId: moveItemId,
          locationId: moveLocId,
          quantity: qty,
          date: getLocalDateISO(),
        },
        { workspaceId },
      );
      toast.success(moveDir === 'receive' ? 'Consigned stock received' : 'Consigned stock returned to supplier');
      onMovesChanged?.();
      return true;
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const createSettlementDraft = async (node: DimensionNode) => {
    if (!workspaceId) return;
    const sales = unsettledByLoc.get(node.id) || [];
    if (!sales.length) return;
    setBusy(true);
    try {
      const today = getLocalDateISO();
      const vendorName = isConsignorLocationNode(node)
        ? vendors.find(v => v.id === node.consignment.vendorId)?.name
        : undefined;
      const draft = buildConsignmentSettlementDraftBill({
        workspaceId,
        location: node,
        unsettledSales: sales,
        date: today,
        dueDate: today,
        baseCurrency,
        vendorName,
      });
      await runNamedCommand('bill.create', { bill: draft }, { workspaceId });
      toast.success(`Drafted consignment settlement bill (${draft.number})`);
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!rows.length && !consignorNodes.length && !(canEdit && locationNodes.length > 0 && vendors.length > 0)) {
    return null;
  }

  return (
    <div className="space-y-4">
      {rows.length > 0 && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => downloadCsv('consignor-supplier-stock.csv', CONSIGNOR_LOCATION_CSV_HEADERS, consignorLocationCsvRows(rows))}
            className="px-4 py-2 rounded-2xl border border-[var(--line)] text-xs font-black uppercase tracking-widest text-[var(--text)]"
          >
            Download supplier consignment CSV
          </button>
        </div>
      )}

      {canEdit && locationNodes.length > 0 && vendors.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Consignor location
            <select
              aria-label="Consignor location"
              value={locId}
              onChange={e => setLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose a location…</option>
              {locationNodes.map(loc => (
                <option key={loc.id} value={loc.id}>{loc.description || loc.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Owned by supplier
            <select
              aria-label="Owned by supplier"
              value={vendorId}
              onChange={e => setVendorId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose a supplier…</option>
              {vendors.map(v => (
                <option key={v.id} value={v.id}>{v.name || v.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Agreed unit cost ({costCurrency})
            <input
              type="number"
              min="0"
              step={amountStep(costCurrency)}
              aria-label="Agreed unit cost"
              value={agreedCostMajor}
              onChange={e => setAgreedCostMajor(e.target.value)}
              placeholder="Optional"
              className="input-field min-h-9 w-28 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Currency
            <input
              type="text"
              maxLength={3}
              aria-label="Agreed cost currency"
              value={costCurrency}
              onChange={e => setCostCurrency(e.target.value.toUpperCase())}
              className="input-field min-h-9 w-16 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 uppercase text-[var(--text)]"
            />
          </label>
          <button
            type="button"
            disabled={busy || !locId || !vendorId}
            onClick={() => void saveConsignorMark(locId, vendorId)}
            className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-50"
          >
            Mark as supplier consignment
          </button>
          {consignorNodes.map(cn => (
            <span key={cn.id} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[var(--text)]">
              <bdi>{cn.description || cn.id}</bdi>
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveConsignorMark(cn.id, null)}
                className="text-[var(--neg)] hover:underline"
              >
                Unmark<span className="sr-only"> {cn.description || cn.id}</span>
              </button>
            </span>
          ))}
        </div>
      )}

      {canEdit && consignorNodes.length > 0 && items.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Movement
            <select
              aria-label="Consignment movement direction"
              value={moveDir}
              onChange={e => setMoveDir(e.target.value as 'receive' | 'return')}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="receive">Consignment receive</option>
              <option value="return">Return unsold to supplier</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Location
            <select
              aria-label="Consignment movement location"
              value={moveLocId}
              onChange={e => setMoveLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose location…</option>
              {consignorNodes.map(cn => (
                <option key={cn.id} value={cn.id}>{cn.description || cn.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Item
            <select
              aria-label="Consignment movement item"
              value={moveItemId}
              onChange={e => setMoveItemId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">Choose item…</option>
              {items.map(it => (
                <option key={it.id} value={it.id}>{it.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            Units
            <input
              type="number"
              min="1"
              step="1"
              aria-label="Consignment movement units"
              value={moveQty}
              onChange={e => setMoveQty(e.target.value)}
              className="input-field min-h-9 w-20 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            />
          </label>
          <button
            type="button"
            disabled={busy || !moveLocId || !moveItemId}
            onClick={() => void submitConsignmentMove()}
            className="min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-50"
          >
            {moveDir === 'receive' ? 'Record receipt' : 'Record return'}
          </button>
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label="Consignor supplier stock rows" tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>Supplier-owned stock held here: location, supplier, item, quantity and agreed cost</>}
            rows={rows}
            rowKey={row => row.rowKey}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: 'Location', className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.locationName}</bdi> },
              { header: 'Supplier', className: 'px-4 py-3 text-sm text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.vendorName}</bdi> },
              { header: 'Item', className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.itemName}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: 'Quantity', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: 'Agreed unit cost', align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.unitCostMissing ? 'Not set' : formatCurrency(row.unitCostCents, row.costCurrency) },
              { header: 'Agreed value', align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.unitCostMissing ? '—' : formatCurrency(row.valueCents, row.costCurrency) },
            ]}
          />
        </div>
      )}

      {unsettledByLoc.size > 0 && (
        <div className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4 text-xs">
          <p className="font-bold text-[var(--text)]">Unsettled consigned sales (accrued to Consignment payable)</p>
          {consignorNodes.map(cn => {
            const list = unsettledByLoc.get(cn.id);
            if (!list?.length) return null;
            const totalUnits = list.reduce((s, u) => s + u.units, 0);
            const totalAccrued = list.reduce((s, u) => s + u.accruedBaseCents, 0);
            return (
              <div key={cn.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2">
                <span className="text-[var(--text)]">
                  <strong>{cn.description || cn.id}</strong>: {totalUnits} sold unit(s) across {list.length} sale(s) — accrued {formatCurrency(totalAccrued, baseCurrency)}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void createSettlementDraft(cn)}
                    className="rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-1.5 font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-50"
                  >
                    Draft settlement bill
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
