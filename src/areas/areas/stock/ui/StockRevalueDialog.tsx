import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import type { ChartAccount, InventoryItem } from '../../../types';
import { formatCurrency, formatDecimal, getLocalDateISO } from '../../../lib/utils';
import { exactUnitCostCents } from '../../../lib/averageCost';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import { defaultOffsetAccount, inventoryAccountsOf, offsetAccountChoices, revaluationValueCents } from '../domain/inventoryAccounts';
import { revalueStockRequest } from '../../../services/stockRequests';
import { StockAccountFields } from './StockAccountFields';
import { stockFieldClass, stockLabelClass } from './stockStyles';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { amountStep, openBooksCurrency } from '../../../lib/currencyMinorUnits';

interface StockRevalueDialogProps {
  item: InventoryItem;
  workspaceId: string;
  accounts: ChartAccount[];
  /** The workspace currency: stock is valued in it. */
  currency?: string;
  onClose: () => void;
}

/** One id per revaluation, kept while the dialog is open: a retry after a lost answer is applied once. */
const newRequestId = () => `reval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * ISS-130: changes the unit cost of stock on hand. The server posts the change in value (quantity × new cost less
 * quantity × old cost) to the Inventory account against the chosen account, and changes the cost in the same database
 * transaction (stockRevaluationService.ts). Owners and accountants.
 */
export default function StockRevalueDialog({ item, workspaceId, accounts, currency, onClose }: StockRevalueDialogProps) {
  const t = useArea(inventoryWords);
  const inventoryChoices = useMemo(() => inventoryAccountsOf(accounts), [accounts]);
  const offsetChoices = useMemo(() => offsetAccountChoices(accounts), [accounts]);
  const initialCost = formatDecimal(item.unitCostCents || 0, currency || openBooksCurrency());
  const initialInvId = inventoryChoices[0]?.id || '';
  const initialOffsetId = defaultOffsetAccount(accounts, 'adjustment')?.id || '';
  const [initialDate] = useState(getLocalDateISO);
  const [cost, setCost] = useState(initialCost);
  const [inventoryAccountId, setInventoryAccountId] = useState(initialInvId);
  const [offsetAccountId, setOffsetAccountId] = useState(initialOffsetId);
  const [date, setDate] = useState(initialDate);
  const [note, setNote] = useState('');
  const [requestId] = useState(newRequestId);
  const [saving, setSaving] = useState(false);
  const dirty = cost !== initialCost
    || inventoryAccountId !== initialInvId
    || offsetAccountId !== initialOffsetId
    || date !== initialDate
    || Boolean(note.trim());
  const guardedClose = useGuardedClose(dirty, t('stockRevalueDialog.stockRevaluation'), onClose);
  const requestClose = () => { if (saving) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const quantity = item.quantityAtHand || 0;
  const newCostCents = cost.trim() === '' ? Number.NaN : TruthEngine.parseAmountToCents(cost, currency || openBooksCurrency());
  const valueCents = Number.isFinite(newCostCents) ? revaluationValueCents(quantity, exactUnitCostCents(item), newCostCents) : 0;
  const problem = !inventoryAccountId ? t('stockAdjustDialog.addInventoryAccountChartAccounts')
    : !offsetAccountId ? t('stockRevalueDialog.chooseAccountDifferenceGoes')
    : !Number.isFinite(newCostCents) || newCostCents < 0 ? t('stockRevalueDialog.enterNewCostPerUnit')
    : newCostCents === (item.unitCostCents || 0) ? t('stockRevalueDialog.itsCostNow')
    : !note.trim() ? t('stockRevalueDialog.sayWhyCostChanges')
    : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    e.preventDefault();
    if (saving || problem) return;
    setSaving(true);
    try {
      const result = await revalueStockRequest({ workspaceId, itemId: item.id, newUnitCostCents: newCostCents, inventoryAccountId, offsetAccountId, date, reason: note.trim(), requestId });
      toast.success(t('stockRevalueDialog.unit', { name: item.name, amount: formatCurrency(result.newUnitCostCents, currency) }), { description: t('stockRevalueDialog.stockValueChanged', { amount: formatCurrency(result.valueCents, currency) }) });
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-lg w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('stockRevalueDialog.revalueStock')}</h2>
            <p className="text-xs text-[var(--muted)]">{t('stockRevalueDialog.hand', { name: item.name, value: item.sku ? ` (${item.sku})` : '', quantity: `${quantity}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}`, amount: formatCurrency(item.unitCostCents || 0, currency) })}</p>
          </div>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} aria-label={t('stockRevalueDialog.closeRevalueStock')} className="btn-quiet btn-icon min-h-11 min-w-11 rounded-lg p-1">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          <div>
            <label htmlFor="stock-revalue-cost" className={stockLabelClass}>{t('stockRevalueDialog.newCostPerUnit')}</label>
            <input id="stock-revalue-cost" type="number" min="0" step={amountStep(currency || openBooksCurrency())} required value={cost} onChange={e => setCost(e.target.value)} className={['input-field', stockFieldClass].filter(Boolean).join(' ')} />
          </div>
          <StockAccountFields
            inventoryChoices={inventoryChoices} offsetChoices={offsetChoices}
            inventoryAccountId={inventoryAccountId} offsetAccountId={offsetAccountId}
            onInventoryChange={setInventoryAccountId} onOffsetChange={setOffsetAccountId}
            offsetLabel={t('stockRevalueDialog.revaluationGainLossAccount')} noteLabel={t('stockRevalueDialog.reason')} noteRequired date={date} onDateChange={setDate} note={note} onNoteChange={setNote}
          />
          <div className="p-3 rounded-lg bg-[var(--ink)] border border-[var(--line)] text-sm flex justify-between" aria-live="polite">
            <span className="text-[var(--muted)]">{t('stockRevalueDialog.inventoryValueChange')}</span>
            <span className="font-mono tabular-nums text-[var(--text)]" data-testid="stock-revalue-value">{formatCurrency(valueCents, currency)}</span>
          </div>
          <p className="text-xs text-[var(--muted)]">{t('stockRevalueDialog.salesAlreadyPostedKeepCost')}</p>
          {problem && cost !== '' && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} className="btn-quiet py-2 text-sm font-normal">{t('stockAdjustDialog.cancel')}</button>
            <button type="submit" disabled={saving || !!problem} aria-busy={saving} className="btn-primary py-2 text-sm font-semibold">
              {saving ? t('itemImagePanel.saving') : t('stockRevalueDialog.saveRevaluation')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
