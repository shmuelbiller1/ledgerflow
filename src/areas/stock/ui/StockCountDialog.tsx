import ReportSchedule from '../../../components/reporting/ReportSchedule';
import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import type { ChartAccount, InventoryItem } from '../../../types';
import { formatCurrency, getLocalDateISO } from '../../../lib/utils';
import { countDifferences, defaultOffsetAccount, inventoryAccountsOf, offsetAccountChoices } from '../domain/inventoryAccounts';
import { countStockRequest } from '../../../services/stockRequests';
import { StockAccountFields } from './StockAccountFields';
import { stockFieldClass } from './stockStyles';
import { inventoryWords } from '../../../locales/areas/inventory';
import { useArea } from '../../../locales/useArea';

interface StockCountDialogProps {
  items: InventoryItem[];
  workspaceId: string;
  accounts: ChartAccount[];
  currency?: string;
  onClose: () => void;
}

/**
 * A stock count (W-04 W-05): enter what is on the shelf; the differences go to the variance
 * account in one entry and the quantities become the counted ones. Blank rows are not counted.
 */
export default function StockCountDialog({ items, workspaceId, accounts, currency, onClose }: StockCountDialogProps) {
  const t = useArea(inventoryWords);
  const inventoryChoices = useMemo(() => inventoryAccountsOf(accounts), [accounts]);
  const offsetChoices = useMemo(() => offsetAccountChoices(accounts), [accounts]);
  const initialInvId = inventoryChoices[0]?.id || '';
  const initialOffsetId = defaultOffsetAccount(accounts, 'count')?.id || '';
  const [initialDate] = useState(getLocalDateISO);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const [inventoryAccountId, setInventoryAccountId] = useState(initialInvId);
  const [offsetAccountId, setOffsetAccountId] = useState(initialOffsetId);
  const [date, setDate] = useState(initialDate);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const dirty = Object.values(counted).some(v => v.trim() !== '')
    || inventoryAccountId !== initialInvId
    || offsetAccountId !== initialOffsetId
    || date !== initialDate
    || Boolean(note.trim());
  const guardedClose = useGuardedClose(dirty, t('stockCountDialog.stockCount'), onClose);
  const requestClose = () => { if (saving) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const differences = useMemo(() => countDifferences(items, counted), [items, counted]);
  const totalCents = differences.reduce((s, r) => s + r.valueCents, 0);
  const shown = items.filter(i => !filter || `${i.name} ${i.sku || ''} ${i.category || ''}`.toLowerCase().includes(filter.toLowerCase()));
  const problem = !inventoryAccountId ? t('stockAdjustDialog.addInventoryAccountChartAccounts')
    : !offsetAccountId ? t('stockCountDialog.chooseVarianceAccount')
    : differences.length === 0 ? t('stockCountDialog.enterCountedQuantitiesDifferFrom')
    : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || problem) return;
    setSaving(true);
    try {
      const result = await countStockRequest({
        workspaceId, inventoryAccountId, offsetAccountId, date,
        ...(note.trim() ? { reason: note.trim() } : {}),
        counts: differences.map(r => ({ itemId: r.item.id, counted: r.counted })),
      });
      toast.success(t(result.items.length === 1 ? 'stockCountDialog.stockCountSaved1Item' : 'stockCountDialog.stockCountSavedItemsChanged', { count: result.items.length, amount: formatCurrency(result.valueCents, currency) }));
      onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[210] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-3xl w-full max-h-[90vh] flex flex-col border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <div>
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('inventory.stockCount')}</h2>
            <p className="text-xs text-[var(--muted)]">{t('stockCountDialog.enterWhatYouCountedLeave')}</p>
          </div>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} aria-label={t('stockCountDialog.closeStockCount')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={submit} className="min-h-0 flex-1 flex flex-col">
          <div role="region" aria-labelledby={titleId} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
          <input aria-label={t('stockCountDialog.filterItemsCount')} placeholder={t('stockCountDialog.filterNameSkuCategory')} value={filter} onChange={e => setFilter(e.target.value)} className={['input-field', stockFieldClass].filter(Boolean).join(' ')} />
          <ReportSchedule
            caption={t('stockCountDialog.itemsCount')}
            captionClassName="sr-only"
            tableClassName="w-full text-sm"
            headRowClassName="text-left text-xs text-[var(--muted)] border-b border-[var(--line)]"
            bodyClassName=""
            rowClassName="border-b border-[var(--line)]/50"
            rows={shown.map((item) => {
              const row = differences.find((r) => r.item.id === item.id);
              return { item, row };
            })}
            rowKey={({ item }) => item.id}
            rowHeaderClassName="font-normal text-start"
            columns={[
              {
                header: t('consignmentStockPanel.item'),
                headClassName: 'py-2', className: 'py-1.5 text-[var(--text)]',
                cell: ({ item }) => (
                  <>
                    {item.name}
                    {item.sku ? <span className="text-[var(--muted)]"> · {item.sku}</span> : null}
                  </>
                ),
              },
              { header: t('stockCountDialog.books'), headClassName: 'py-2 text-right', className: 'py-1.5 text-right tabular-nums', cell: ({ item }) => <>{item.quantityAtHand}{item.measurementUnit ? ` ${item.measurementUnit}` : ''}</> },
              {
                header: t('stockCountDialog.counted'),
                headClassName: 'py-2 text-right', className: 'py-1.5 text-right',
                cell: ({ item }) => (
                  <input
                    aria-label={t('stockCountDialog.countedQuantity', { name: item.name })}
                    type="number"
                    min="0"
                    step="any"
                    value={counted[item.id] ?? ''}
                    onChange={(e) => setCounted((c) => ({ ...c, [item.id]: e.target.value }))}
                    className="input-field w-24 px-2 py-1 text-right bg-[var(--ink)] border border-[var(--line)] rounded-md tabular-nums"
                  />
                ),
              },
              {
                header: t('stockCountDialog.difference'),
                headClassName: 'py-2 text-right', className: 'py-1.5 text-right tabular-nums',
                cell: ({ row }) => (row ? `${row.difference > 0 ? '+' : ''}${row.difference}${row.item.measurementUnit ? ` ${row.item.measurementUnit}` : ''}` : ''),
              },
              {
                header: t('stockCountDialog.value'),
                headClassName: 'py-2 text-right', className: 'py-1.5 text-right tabular-nums',
                cell: ({ row }) => (row ? formatCurrency(row.valueCents, currency) : ''),
              },
            ]}
          />
          {shown.length === 0 && items.length > 0 && <p role="status" className="text-xs text-[var(--muted)]">{t('stockCountDialog.noItemsMatchFilter')}</p>}
          <StockAccountFields
            inventoryChoices={inventoryChoices} offsetChoices={offsetChoices}
            inventoryAccountId={inventoryAccountId} offsetAccountId={offsetAccountId}
            onInventoryChange={setInventoryAccountId} onOffsetChange={setOffsetAccountId}
            offsetLabel={t('stockCountDialog.varianceAccount')} date={date} onDateChange={setDate} note={note} onNoteChange={setNote}
          />
          <div className="p-3 rounded-lg bg-[var(--ink)] border border-[var(--line)] text-sm flex justify-between" aria-live="polite">
            <span className="text-[var(--muted)]">{differences.length === 1 ? t('stockCountDialog.1ItemDiffer') : t('stockCountDialog.itemsDiffer', { count: differences.length })}</span>
            <span className="font-mono tabular-nums text-[var(--text)]" data-testid="stock-count-total">{formatCurrency(totalCents, currency)}</span>
          </div>
          {problem && Object.keys(counted).length > 0 && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          </div>
          <div className="flex justify-end gap-3 p-5 pt-3 border-t border-[var(--line)]">
            <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)]">{t('stockAdjustDialog.cancel')}</button>
            <button type="submit" disabled={saving || !!problem} aria-busy={saving} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--pos)] text-[var(--on-pos)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {saving ? t('itemImagePanel.saving') : t('stockCountDialog.saveCount')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
