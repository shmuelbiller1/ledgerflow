import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import type { ChartAccount, InventoryItem } from '../../../types';
import { formatCurrency, formatDecimal, getLocalDateISO } from '../../../lib/utils';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import {
  STOCK_CHANGE_LABELS, defaultOffsetAccount, inventoryAccountsOf, offsetAccountChoices, stockChangeValueCents,
} from '../domain/inventoryAccounts';
import { adjustStockRequest } from '../../../services/stockRequests';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { StockAccountFields } from './StockAccountFields';
import { stockFieldClass, stockLabelClass } from './stockStyles';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';
import { amountStep, openBooksCurrency } from '../../../lib/currencyMinorUnits';

type AdjustKind = keyof typeof STOCK_CHANGE_LABELS;

interface StockAdjustDialogProps {
  item: InventoryItem;
  workspaceId: string;
  accounts: ChartAccount[];
  /** The workspace currency: stock is valued in it. */
  currency?: string;
  initialKind?: AdjustKind;
  initialQuantity?: number;
  onClose: () => void;
}

const OFFSET_LABEL: Record<AdjustKind, string> = {
  get adjustment() { return inventoryWords.t('stockAdjustDialog.lossGainAccount'); },
  get purchase() { return inventoryWords.t('stockAdjustDialog.paidFromAccountsPayable'); },
  get opening() { return inventoryWords.t('stockAdjustDialog.openingBalanceAccount'); },
};

/**
 * Adds or removes stock of one item with the books (K-13 BA-04): a correction (damaged, lost,
 * found), stock received, or opening stock. The server posts the entry at the item's cost and
 * changes the quantity in one database transaction (stockAdjustmentService.ts).
 */
export default function StockAdjustDialog({ item, workspaceId, accounts, currency, initialKind = 'adjustment', initialQuantity, onClose }: StockAdjustDialogProps) {
  const t = useArea(inventoryWords);
  const inventoryChoices = useMemo(() => inventoryAccountsOf(accounts), [accounts]);
  const offsetChoices = useMemo(() => offsetAccountChoices(accounts), [accounts]);
  const initialInvId = inventoryChoices[0]?.id || '';
  const initialOffsetId = defaultOffsetAccount(accounts, initialKind)?.id || '';
  const initialQty = initialQuantity ? String(initialQuantity) : '';
  const initialCost = item.unitCostCents ? formatDecimal(item.unitCostCents, currency || openBooksCurrency()) : '';
  const [initialDate] = useState(getLocalDateISO);
  const [kind, setKind] = useState<AdjustKind>(initialKind);
  const [direction, setDirection] = useState<'add' | 'remove'>('remove');
  const [quantity, setQuantity] = useState(initialQty);
  const [unitCost, setUnitCost] = useState(initialCost);
  const [inventoryAccountId, setInventoryAccountId] = useState(initialInvId);
  const [offsetAccountId, setOffsetAccountId] = useState(initialOffsetId);
  const [date, setDate] = useState(initialDate);
  const [note, setNote] = useState('');
  // W-01: where the units are added or taken from (optional)
  const [locationId, setLocationId] = useState('');
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const locations = (dimensionNodes || []).filter(n => n.dimensionId === 'location' && n.status !== 'archived');
  const [saving, setSaving] = useState(false);
  const dirty = kind !== initialKind
    || direction !== 'remove'
    || quantity !== initialQty
    || unitCost !== initialCost
    || inventoryAccountId !== initialInvId
    || offsetAccountId !== initialOffsetId
    || date !== initialDate
    || Boolean(note.trim() || locationId.trim());
  const guardedClose = useGuardedClose(dirty, t('stockAdjustDialog.stockAdjustment'), onClose);
  const requestClose = () => { if (saving) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const changeKind = (next: AdjustKind) => {
    setKind(next);
    setOffsetAccountId(defaultOffsetAccount(accounts, next)?.id || '');
    if (next !== 'adjustment') setDirection('add');
  };

  const amount = Number(quantity);
  const sign = kind === 'adjustment' && direction === 'remove' ? -1 : 1;
  const quantityChange = Number.isFinite(amount) && amount > 0 ? sign * amount : 0;
  const costCents = kind === 'purchase' ? TruthEngine.parseAmountToCents(unitCost || '0', currency || openBooksCurrency()) : item.unitCostCents || 0;
  const valueCents = stockChangeValueCents(quantityChange, costCents);
  const after = (item.quantityAtHand || 0) + quantityChange;
  const problem = !inventoryAccountId ? t('stockAdjustDialog.addInventoryAccountChartAccounts')
    : !offsetAccountId ? t('stockAdjustDialog.chooseOtherAccount')
    : quantityChange === 0 ? t('stockAdjustDialog.enterQuantity')
    : after < 0 ? t('stockAdjustDialog.onlyHand', { quantityAtHand: item.quantityAtHand })
    : costCents <= 0 ? (kind === 'purchase' ? t('stockAdjustDialog.enterCostPerUnit') : t('stockAdjustDialog.setItemsUnitCostFirst'))
    : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    e.preventDefault();
    if (problem) return;
    setSaving(true);
    try {
      const result = await adjustStockRequest({
        workspaceId, itemId: item.id, quantityChange, type: kind, inventoryAccountId, offsetAccountId, date,
        ...(note.trim() ? { reason: note.trim() } : {}),
        ...(locationId.trim() ? { locationId: locationId.trim() } : {}),
        ...(kind === 'purchase' ? { unitCostCents: costCents } : {}),
      });
      toast.success(t('stockAdjustDialog.stock', { name: item.name, newQuantity: result.newQuantity ?? after }));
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
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('inventoryItemDialog.adjustStock')}</h2>
            <p className="text-xs text-[var(--muted)]">{t('stockAdjustDialog.hand', { name: item.name, value: item.sku ? ` (${item.sku})` : '', quantityAtHand: `${item.quantityAtHand}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}` })}</p>
          </div>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} aria-label={t('stockAdjustDialog.closeAdjustStock')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="stock-adjust-kind" className={stockLabelClass}>{t('stockAdjustDialog.why')}</label>
              <select id="stock-adjust-kind" value={kind} onChange={e => changeKind(e.target.value as AdjustKind)} className={['input-field', stockFieldClass].filter(Boolean).join(' ')}>
                {(Object.keys(STOCK_CHANGE_LABELS) as AdjustKind[]).map(k => <option key={k} value={k}>{STOCK_CHANGE_LABELS[k]}</option>)}
              </select>
            </div>
            {kind === 'adjustment' && (
              <fieldset>
                <legend className={stockLabelClass}>{t('stockAdjustDialog.change')}</legend>
                <div className="flex gap-2">
                  {(['remove', 'add'] as const).map(d => (
                    <button key={d} type="button" aria-pressed={direction === d} onClick={() => setDirection(d)}
                      className="option-state flex-1 px-3 py-2 text-sm font-medium rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)]">
                      {d === 'remove' ? t('categoryManagerDialog.remove') : t('stockAdjustDialog.add')}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            <div>
              <label htmlFor="stock-adjust-qty" className={stockLabelClass}>{t('consignmentStockPanel.quantity')}</label>
              {item.measurementUnit && <span className="ms-1 text-xs text-[var(--muted)]">({item.measurementUnit})</span>}
              <input id="stock-adjust-qty" type="number" min="0" step="any" required value={quantity} onChange={e => setQuantity(e.target.value)} className={['input-field', stockFieldClass].filter(Boolean).join(' ')} />
            </div>
            {kind === 'purchase' && (
              <div>
                <label htmlFor="stock-adjust-cost" className={stockLabelClass}>{t('stockAdjustDialog.costPerUnit')}</label>
                <span className="ms-1 text-xs text-[var(--muted)]">({currency || openBooksCurrency()})</span>
                <input id="stock-adjust-cost" type="number" min="0" step={amountStep(currency || openBooksCurrency())} required value={unitCost} onChange={e => setUnitCost(e.target.value)} className={['input-field', stockFieldClass].filter(Boolean).join(' ')} />
              </div>
            )}
          </div>
          <StockAccountFields
            inventoryChoices={inventoryChoices} offsetChoices={offsetChoices}
            inventoryAccountId={inventoryAccountId} offsetAccountId={offsetAccountId}
            onInventoryChange={setInventoryAccountId} onOffsetChange={setOffsetAccountId}
            offsetLabel={OFFSET_LABEL[kind]} date={date} onDateChange={setDate} note={note} onNoteChange={setNote}
          />
          <div>
            <label htmlFor="stock-adjust-location" className={stockLabelClass}>{t('stockAdjustDialog.locationOptional')}</label>
            <input id="stock-adjust-location" list="stock-adjust-locations" value={locationId} onChange={e => setLocationId(e.target.value)} placeholder={t('stockAdjustDialog.whereUnits')} className={['input-field', stockFieldClass].filter(Boolean).join(' ')} />
            <datalist id="stock-adjust-locations">{locations.map(n => <option key={n.id} value={n.id}>{n.description}</option>)}</datalist>
          </div>
          <div className="p-3 rounded-lg bg-[var(--ink)] border border-[var(--line)] text-sm flex justify-between" aria-live="polite">
            <span className="text-[var(--muted)]">{t('stockAdjustDialog.stock2', { quantityAtHand: `${item.quantityAtHand}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}`, after: `${quantityChange ? after : item.quantityAtHand}${item.measurementUnit ? ` ${item.measurementUnit}` : ''}` })}</span>
            <span className="font-mono tabular-nums text-[var(--text)]" data-testid="stock-adjust-value">{formatCurrency(valueCents, currency)}</span>
          </div>
          {problem && (quantity !== '' || !inventoryAccountId) && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)]">{t('stockAdjustDialog.cancel')}</button>
            <button type="submit" disabled={saving || !!problem} aria-busy={saving} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--pos)] text-[var(--on-pos)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {saving ? t('itemImagePanel.saving') : t('stockAdjustDialog.saveAdjustment')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
