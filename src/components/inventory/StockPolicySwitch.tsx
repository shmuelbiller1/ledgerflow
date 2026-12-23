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
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { goodsLeaveWith, type GoodsLeaveWith } from '../../lib/deliveries';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { inventoryWords } from '../../locales/areas/inventory';
import { useArea } from '../../locales/useArea';

export default function StockPolicySwitch() {
  const t = useArea(inventoryWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const isOwner = useCurrentRole() === 'owner';
  const [saving, setSaving] = useState(false);
  if (!workspace) return null;
  const refuse = workspace.refuseNegativeStock === true;
  const leaves = goodsLeaveWith(workspace);
  if (!isOwner) {
    return (
      <>
        {refuse && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.salesBeyondStockRefusedRecord')}</p>}
        {leaves === 'delivery' && <p className="text-xs text-[var(--muted)]">{t('stockPolicySwitch.stockLeavesDeliveriesDeliverFrom')}</p>}
      </>
    );
  }

  const save = async (body: { refuseNegativeStock: boolean } | { goodsLeaveWith: GoodsLeaveWith }, done: string) => {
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
    </div>
  );
}
