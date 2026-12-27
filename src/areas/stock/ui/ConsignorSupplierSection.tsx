/**
 * BF-05 phases 2 & 3: Supplier-owned consignment locations (`from-supplier`),
 * non-posting receive/return movements (`inventory.consignmentMove`), and
 * vendor settlement draft generation (`bill.create` with `status: 'draft'`).
 */
import React, { useMemo, useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { toast } from 'sonner';
import { downloadCsv } from '../../../lib/csvExport';
import { amountStep, formatCurrency, getLocalDateISO } from '../../../lib/utils';
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import { runNamedCommand } from '../../../lib/commandByName';
import { commandErrorMessage } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import {
  CONSIGNOR_LOCATION_CSV_HEADERS,
  buildConsignmentSettlementDraftBill,
  consignorLocationCsvRows,
  consignorLocationRows,
  isConsignorLocationNode,
  unsettledConsignmentSales,
  type ConsignmentItem,
} from '../../../lib/consignmentStock';
import type { StockMove } from '../../../lib/stockMoves';
import type { Bill, DimensionNode, Transaction } from '../../../types';
import { RowTable } from '../../../components/ui/RowTable';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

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
  const t = useArea(inventoryWords);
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
      toast.success(nextVendorId ? t('consignorSupplierSection.savedSupplierConsignmentLocation') : t('consignorSupplierSection.clearedSupplierConsignmentMark'));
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
      toast.error(t('consignorSupplierSection.enterWholeQuantityGreaterThan'));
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
      toast.success(moveDir === 'receive' ? t('consignorSupplierSection.consignedStockReceived') : t('consignorSupplierSection.consignedStockReturnedSupplier'));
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
      toast.success(t('consignorSupplierSection.draftedConsignmentSettlementBill', { number: String(draft.number) }));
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
            className="btn-tonal min-h-11 px-4 py-2 rounded-2xl text-xs font-black uppercase tracking-widest"
          >
            {t('consignorSupplierSection.downloadSupplierConsignmentCsv')}
          </button>
        </div>
      )}

      {canEdit && locationNodes.length > 0 && vendors.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.consignorLocation')}
            <select
              aria-label={t('consignorSupplierSection.consignorLocation')}
              value={locId}
              onChange={e => setLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignmentStockPanel.chooseLocation')}</option>
              {locationNodes.map(loc => (
                <option key={loc.id} value={loc.id}>{loc.description || loc.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.ownedSupplier')}
            <select
              aria-label={t('consignorSupplierSection.ownedSupplier')}
              value={vendorId}
              onChange={e => setVendorId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignorSupplierSection.chooseSupplier')}</option>
              {vendors.map(v => (
                <option key={v.id} value={v.id}>{v.name || v.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.agreedUnitCost', { costCurrency })}
            <input
              type="number"
              min="0"
              step={amountStep(costCurrency)}
              aria-label={t('consignorSupplierSection.agreedUnitCost2')}
              value={agreedCostMajor}
              onChange={e => setAgreedCostMajor(e.target.value)}
              placeholder={t('consignorSupplierSection.optional')}
              className="input-field min-h-9 w-28 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            />
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.currency')}
            <input
              type="text"
              maxLength={3}
              aria-label={t('consignorSupplierSection.agreedCostCurrency')}
              value={costCurrency}
              onChange={e => setCostCurrency(e.target.value.toUpperCase())}
              className="input-field min-h-9 w-16 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 uppercase text-[var(--text)]"
            />
          </label>
          <button
            type="button"
            disabled={busy || !locId || !vendorId}
            aria-busy={busy}
            onClick={() => void saveConsignorMark(locId, vendorId)}
            className="btn-tonal min-h-11 px-3 font-semibold"
          >
            {busy ? t('inventory.saving') : t('consignorSupplierSection.markAsSupplierConsignment')}
          </button>
          {consignorNodes.map(cn => (
            <span key={cn.id} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1 text-[var(--text)]">
              <bdi>{cn.description || cn.id}</bdi>
              <button
                type="button"
                disabled={busy}
                aria-busy={busy}
                onClick={() => void saveConsignorMark(cn.id, null)}
                className="btn-danger px-2 py-1 text-xs font-semibold link-affordance"
              >
                {busy ? t('inventory.removing') : t('consignmentStockPanel.unmark')}<span className="sr-only"> {cn.description || cn.id}</span>
              {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            </span>
          ))}
        </div>
      )}

      {canEdit && consignorNodes.length > 0 && items.length > 0 && (
        <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-3 text-xs">
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.movement')}
            <select
              aria-label={t('consignorSupplierSection.consignmentMovementDirection')}
              value={moveDir}
              onChange={e => setMoveDir(e.target.value as 'receive' | 'return')}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="receive">{t('consignorSupplierSection.consignmentReceive')}</option>
              <option value="return">{t('consignorSupplierSection.returnUnsoldSupplier')}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignmentStockPanel.location')}
            <select
              aria-label={t('consignorSupplierSection.consignmentMovementLocation')}
              value={moveLocId}
              onChange={e => setMoveLocId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignorSupplierSection.chooseLocation')}</option>
              {consignorNodes.map(cn => (
                <option key={cn.id} value={cn.id}>{cn.description || cn.id}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignmentStockPanel.item')}
            <select
              aria-label={t('consignorSupplierSection.consignmentMovementItem')}
              value={moveItemId}
              onChange={e => setMoveItemId(e.target.value)}
              className="input-field min-h-9 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            >
              <option value="">{t('consignorSupplierSection.chooseItem')}</option>
              {items.map(it => (
                <option key={it.id} value={it.id}>{it.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--muted)]">
            {t('consignorSupplierSection.units')}
            <input
              type="number"
              min="1"
              step="1"
              aria-label={t('consignorSupplierSection.consignmentMovementUnits')}
              value={moveQty}
              onChange={e => setMoveQty(e.target.value)}
              className="input-field min-h-9 w-20 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-[var(--text)]"
            />
          </label>
          <button
            type="button"
            disabled={busy || !moveLocId || !moveItemId}
            aria-busy={busy}
            onClick={() => void submitConsignmentMove()}
            className="btn-tonal min-h-11 px-3 font-semibold"
          >
            {busy ? t('inventory.moving') : moveDir === 'receive' ? t('consignorSupplierSection.recordReceipt') : t('consignorSupplierSection.recordReturn')}
          {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        </div>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto" role="region" aria-label={t('consignorSupplierSection.consignorSupplierStockRows')} tabIndex={0}>{/* NOSONAR: S6845 */}
          <RowTable
            rowHeaderColumn={false}
            caption={<>{t('consignorSupplierSection.supplierOwnedStockHeldHere')}</>}
            rows={rows}
            rowKey={row => row.rowKey}
            tableClassName="w-full text-left border-collapse"
            headRowClassName="border-b border-[var(--line)]"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: t('consignmentStockPanel.location'), className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.locationName}</bdi> },
              { header: t('consignorSupplierSection.supplier'), className: 'px-4 py-3 text-sm text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <bdi>{row.vendorName}</bdi> },
              { header: t('consignmentStockPanel.item'), className: 'px-4 py-3 text-sm font-semibold text-[var(--text)]', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.itemName}{row.sku ? <span className="text-[var(--muted)] font-mono text-xs"> · {row.sku}</span> : null}</> },
              { header: t('consignmentStockPanel.quantity'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => <>{row.quantity}{row.measurementUnit ? ` ${row.measurementUnit}` : ''}</> },
              { header: t('consignorSupplierSection.agreedUnitCost2'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.unitCostMissing ? t('cogsDialog.notSet') : formatCurrency(row.unitCostCents, row.costCurrency) },
              { header: t('consignorSupplierSection.agreedValue'), align: 'right', className: 'px-4 py-3 text-sm tabular-nums font-bold', headClassName: 'px-4 py-3 text-xs font-black text-[var(--faint)] uppercase tracking-widest', cell: row => row.unitCostMissing ? '—' : formatCurrency(row.valueCents, row.costCurrency) },
            ]}
          />
        </div>
      )}

      {unsettledByLoc.size > 0 && (
        <div className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-4 text-xs">
          <p className="font-bold text-[var(--text)]">{t('consignorSupplierSection.unsettledConsignedSalesAccruedConsignment')}</p>
          {consignorNodes.map(cn => {
            const list = unsettledByLoc.get(cn.id);
            if (!list?.length) return null;
            const totalUnits = list.reduce((s, u) => s + u.units, 0);
            const totalAccrued = list.reduce((s, u) => s + u.accruedBaseCents, 0);
            return (
              <div key={cn.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2">
                <span className="text-[var(--text)]">
                  {fillNodes(t('consignorSupplierSection.soldUnitSAcrossSale'), { description: <strong>{cn.description || cn.id}</strong>, totalUnits, count: list.length, amount: formatCurrency(totalAccrued, baseCurrency) })}
                </span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-busy={busy}
                    onClick={() => void createSettlementDraft(cn)}
                    className="btn-tonal px-3 py-1.5 font-semibold"
                  >
                    {busy ? t('inventory.working') : t('consignorSupplierSection.draftSettlementBill')}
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
