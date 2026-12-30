/**
 * Selling below zero (W-06) on Inventory. By default a sale of more than is on hand is recorded and
 * stock goes below zero, with a warning. An owner can turn on "Refuse sales beyond stock": then an
 * invoice that would take an item below zero is not saved. The server decides and enforces it
 * (src/server/services/stockPolicyService.ts, cogsStockService.ts); others see when it is on.
 *
 * BF-08 step 2: the owner also chooses when stock leaves: with the invoice (the default), or with a
 * delivery from the order (src/lib/deliveries.ts). Others see when it is deliveries.
 */
import React, { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { isStockMovesAccount } from '../../../lib/stockMoves';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { goodsLeaveWith, type GoodsLeaveWith } from '../../../lib/deliveries';
import { runCommand, type CommandBody } from '../../../lib/runCommand';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

export default function StockPolicySwitch() {
  const t = useArea(inventoryWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const accounts = useLedgerStore(s => s.accounts);
  const isOwner = useCurrentRole() === 'owner';
  const [saving, setSaving] = useState(false);
  if (!workspace) return null;
  const refuse = workspace.refuseNegativeStock === true;
  const leaves = goodsLeaveWith(workspace);
  const movesThrough = accounts.find(a => a.id === workspace.stockMovesAccountId);
  if (!isOwner) {
    return (
      <>
        {refuse && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.salesBeyondStockRefusedRecord')}</p>}
        {movesThrough && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.movingStockMovesItsValue', { name: movesThrough.name })}</p>}
        {leaves === 'delivery' && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.stockLeavesDeliveriesDeliverFrom')}</p>}
        {leaves === 'delivery' && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.deliverOnInvoiceHint')}</p>}
      </>
    );
  }

  const save = async (body: { refuseNegativeStock: boolean } | { goodsLeaveWith: GoodsLeaveWith } | { stockMovesAccountId: string | null }, done: string) => {
    setSaving(true);
    try {
      await runCommand<CommandBody>({ path: '/api/v1/inventory/stock-policy', method: 'PUT', body: { workspaceId: workspace.id, ...body } });
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, ...body } : w)));
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  const change = (next: boolean) => save({ refuseNegativeStock: next }, next ? t('stockPolicySwitch.salesBeyondStockNowRefused') : t('stockPolicySwitch.salesMayTakeStockBelow'));
  const leaveWith = (next: GoodsLeaveWith) => save({ goodsLeaveWith: next }, next === 'delivery' ? t('stockPolicySwitch.stockNowLeavesDeliveriesFrom') : t('stockPolicySwitch.stockLeavesInvoiceAgain'));

  const moveValue = (id: string) => save({ stockMovesAccountId: id || null }, id ? t('stockPolicySwitch.movingStockNowMovesValue') : t('stockPolicySwitch.movingStockMovesUnitsOnly'));

  return (
    <div className="space-y-2 max-w-md">
      <label className="flex items-start gap-2 text-xs text-[var(--text)]">
        <input type="checkbox" className="mt-0.5" checked={refuse} disabled={saving} onChange={e => void change(e.target.checked)} />
        <span>{t('stockPolicySwitch.refuseSalesBeyondStock')} <span className="text-[var(--muted)]">{t('stockPolicySwitch.invoiceWouldTakeItemBelow')}</span></span>
      </label>
      <fieldset disabled={saving} className="text-xs text-[var(--text)]">
        <legend className="font-semibold">{t('stockPolicySwitch.stockLeaves')}</legend>
        <label className="flex items-start gap-2">
          <input type="radio" name="goods-leave-with" className="mt-0.5" checked={leaves === 'invoice'} onChange={() => void leaveWith('invoice')} />
          <span>{t('stockPolicySwitch.invoice')} <span className="text-[var(--muted)]">{t('stockPolicySwitch.invoicingItemLowersStockBooks')}</span></span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name="goods-leave-with" className="mt-0.5" checked={leaves === 'delivery'} onChange={() => void leaveWith('delivery')} />
          <span>{t('stockPolicySwitch.deliveryFromOrder')} <span className="text-[var(--muted)]">{t('stockPolicySwitch.deliverOrderLowersStockBooks')}</span></span>
        </label>
      </fieldset>
      {leaves === 'delivery' && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.deliverOnInvoiceHint')}</p>}
      <label className="block text-xs text-[var(--text)]">
        <span className="font-semibold">{t('stockPolicySwitch.whenStockMovesBetweenLocations')}</span>
        <select className="input-field mt-1 w-full px-2 py-1" value={workspace.stockMovesAccountId || ''} disabled={saving} onChange={e => void moveValue(e.target.value)}>
          <option value="">{t('stockPolicySwitch.onlyUnitsMove')}</option>
          {accounts.filter(a => isStockMovesAccount(a) || a.id === workspace.stockMovesAccountId).map(a => <option key={a.id} value={a.id}>{t('stockPolicySwitch.valueMovesTooThrough', { name: a.name })}</option>)}
        </select>
        <span className="text-[var(--muted)]">{t('stockPolicySwitch.chooseAccountIfEachLocation')}</span>
      </label>
    </div>
  );
}
