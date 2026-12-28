import { runCommand } from '../../../lib/runCommand';
import { commonWords } from '../../../locales/areas/common';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import type { ChartAccount, InventoryItem } from '../../../types';
import { formatCurrency } from '../../../lib/utils';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { inventoryAccountsOf } from '../domain/inventoryAccounts';
import { Labelled } from '../../../components/ui/Labelled';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { serverAnswer } from '../../../locales/serverAnswer';

interface CogsDialogProps {
  item: InventoryItem;
  workspaceId: string;
  accounts: ChartAccount[];
  currency?: string;
  onClose: () => void;
}

/**
 * Records the cost of items sold outside an invoice (DR Cost of Goods Sold, CR Inventory at the
 * item's cost). The server lowers the stock in the same database transaction.
 */
export default function CogsDialog({ item, workspaceId, accounts, currency, onClose }: CogsDialogProps) {
  const t = useArea(inventoryWords);
  const [quantity, setQuantity] = useState(1);
  const [posting, setPosting] = useState(false);
  const guardedClose = useGuardedClose(quantity !== 1, t('cogsDialog.costGoodsSoldEntry'), onClose);
  const requestClose = () => { if (posting) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  const inventoryAcc = inventoryAccountsOf(accounts)[0];
  const cogsAcc = accounts.find(a => !a.isArchived && resolveAccountRole(a) === 'cogs');
  const unitCost = item.unitCostCents || 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (posting || quantity <= 0) return;
    if (quantity > item.quantityAtHand) {
      toast.error(t('cogsDialog.cannotSellUnitsOnlyHand', { quantity, quantityAtHand: item.quantityAtHand }));
      return;
    }
    if (!inventoryAcc || !cogsAcc) {
      toast.error(t('cogsDialog.addInventoryAccountCostGoods'));
      return;
    }
    setPosting(true);
    try {
      const data = await runCommand<{ error?: string; totalCogsCents: number }>({
        path: '/api/v1/inventory/cogs',
        method: 'POST',
        body: { workspaceId, itemId: item.id, quantitySold: quantity, inventoryAccountId: inventoryAcc.id, cogsAccountId: cogsAcc.id },
      });
      if (data.error) throw new Error(serverAnswer(data.error));
      toast.success(t('cogsDialog.recordedCostUnits', { quantity, amount: formatCurrency(data.totalCogsCents, currency) }));
      onClose();
    } catch (err) {
      toast.error((err as Error).message || t('cogsDialog.failedRecordCostGoodsSold'));
    } finally {
      setPosting(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[200] flex items-center justify-center bg-[var(--surface)]/60 p-4">
      <div className="relative w-full max-w-md bg-[var(--surface)] rounded-xl shadow-2xl border border-[var(--line)] overflow-hidden">
        <div className="p-6 border-b border-[var(--line)] flex items-center justify-between">
          <div>
            <h2 id={titleId} className="text-lg font-black text-[var(--text)] tracking-tight">{t('cogsDialog.recognizeCogsRecordSale')}</h2>
            <p className="text-xs text-[var(--muted)] font-mono mt-0.5">{item.name} ({item.sku})</p>
          </div>
          <button type="button" aria-label={t('cogsDialog.closeCostGoodsSoldDialog')} onClick={requestClose} disabled={posting} aria-busy={false} className="dialog-close p-2 hover:bg-[var(--ink)] rounded-full transition-colors">
            <X aria-hidden="true" size={18} className="text-[var(--muted)]" />
          </button>
        </div>
        <form onSubmit={submit} className="p-6 space-y-4">
          <div className="p-4 bg-[var(--ink)] rounded-2xl border border-[var(--line)] text-xs space-y-1.5">
            <div className="flex justify-between">
              <span className="text-[var(--muted)]">{t('cogsDialog.availableStock')}</span>
              <span className="font-bold text-[var(--text)]">{t('cogsDialog.units', { quantityAtHand: `${item.quantityAtHand}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}` })}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted)]">{t('cogsDialog.unitCost')}</span>
              <span className="font-bold text-[var(--text)] tabular-nums">{unitCost > 0 ? formatCurrency(unitCost, currency) : t('cogsDialog.notSet')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[var(--muted)]">{t('cogsDialog.totalCostGoodsSold')}</span>
              <span className="font-bold text-[var(--pos)] font-mono tabular-nums">{formatCurrency(quantity * unitCost, currency)}</span>
            </div>
          </div>
          <Labelled labelClassName="text-xs font-bold text-[var(--muted)] uppercase tracking-widest" label={t('cogsDialog.unitsSoldDispatched')}>
            <input
              type="number" min="1" max={item.quantityAtHand} value={quantity} required
              onChange={(e) => setQuantity(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
              className="input-field w-full px-5 py-3 bg-[var(--ink)] border border-[var(--line)] rounded-2xl focus:outline-none focus:ring-2 focus:ring-[var(--line)] font-bold"
            />
          </Labelled>
          <button
            type="submit" disabled={posting || unitCost <= 0} aria-busy={posting} aria-label={unitCost <= 0 ? t('cogsDialog.setUnitCostFirst') : t('cogsDialog.postUnitsCogsLedger', { quantity })}
            className="w-full py-4 bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-2xl font-bold text-sm transition-all disabled:opacity-50"
           title={posting ? commonWords.t('loading') : undefined}>
            {posting ? t('cogsDialog.postingLedger') : unitCost <= 0 ? t('cogsDialog.setUnitCostFirst') : t('cogsDialog.postUnitsCogsLedger', { quantity })}
          </button>
        </form>
      </div>
    </div>
  );
}
