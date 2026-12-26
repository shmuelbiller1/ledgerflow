import { useId, useState } from 'react';
import { X } from 'lucide-react';
import type { PurchaseOrder } from '../../types';
import { addOrderItem, changeOrderItem, removeOrderItem } from '../../lib/purchaseOrders';
import { inBackground } from '../../lib/inBackground';
import { amountStep, formatCurrency, formatDecimal, readAmountCents } from '../../lib/utils';
import InlineEdit from '../ui/InlineEdit';
import ReportSchedule from '../reporting/ReportSchedule';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';

/** An order's lines, editable in place while nothing was received or billed (I-22). */
export default function PurchaseOrderLines({ po, canEdit, suggestions, onSave }: {
  po: PurchaseOrder;
  canEdit: boolean;
  suggestions: string[];
  onSave: (po: PurchaseOrder, changes: Partial<PurchaseOrder>, message: string) => Promise<boolean>;
}) {
  const t = useArea(purchases);
  const ids = useId();
  const [desc, setDesc] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const positive = (x: string | number) => (Number(x) > 0 ? null : t('purchaseOrderLines.enterMoreThan0'));
  const add = async () => {
    const quantity = Number(qty);
    const unitPriceCents = readAmountCents(price, { currency: po.currency }) ?? 0; // MU-01: the order's minor units
    if (!desc.trim() || !(quantity > 0) || !(unitPriceCents > 0)) return;
    const saved = await onSave(po, addOrderItem(po, { id: crypto.randomUUID(), description: desc.trim(), quantity, unitPriceCents, receivedQuantity: 0 }), t('purchaseOrderLines.lineAdded'));
    if (saved) { setDesc(''); setQty('1'); setPrice(''); }
  };
  const cell = 'py-1.5 px-2';
  return (
    <ReportSchedule
      caption={<>{t('purchaseOrderLines.lines', { poNumber: po.poNumber })}</>}
      captionClassName="sr-only"
      tableClassName="w-full text-left text-xs mt-2"
      headRowClassName="text-[var(--muted)]"
      bodyClassName=""
      rows={po.items}
      rowKey={(item) => item.id}
      rowHeaderClassName="font-normal text-start"
      footer={
        canEdit && (
          <tr>
            <td className={cell}>
              <input
                aria-label={t('purchaseOrderLines.newLine', { poNumber: po.poNumber })}
                placeholder={t('purchaseOrderLines.addLine')}
                value={desc}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); inBackground(add()); } }}
                onChange={(e) => setDesc(e.target.value)}
                list={`${ids}-items`}
                className="input-field w-full p-1 bg-[var(--surface)] border border-[var(--line)] rounded-md"
              />
              <datalist id={`${ids}-items`}>
                {suggestions.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            </td>
            <td className={cell}>
              <input
                aria-label={t('purchaseOrderLines.quantityNewLine', { poNumber: po.poNumber })}
                type="number"
                min="0"
                step="any"
                value={qty}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); inBackground(add()); } }}
                onChange={(e) => setQty(e.target.value)}
                className="input-field w-full p-1 bg-[var(--surface)] border border-[var(--line)] rounded-md text-right"
              />
            </td>
            <td className={cell}>
              <input
                aria-label={t('purchaseOrderLines.unitPriceNewLine', { poNumber: po.poNumber })}
                type="number"
                min="0"
                step={amountStep(po.currency)}
                placeholder={formatDecimal(0, po.currency)}
                value={price}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); inBackground(add()); } }}
                onChange={(e) => setPrice(e.target.value)}
                className="input-field w-full p-1 bg-[var(--surface)] border border-[var(--line)] rounded-md text-right font-mono"
              />
            </td>
            <td colSpan={3} className={`${cell} text-[var(--muted)]`}>
              {t('purchaseOrderLines.enterAddsLine')}
            </td>
          </tr>
        )
      }
      columns={[
        {
          header: t('purchaseOrderLines.item'),
          headClassName: cell,
          className: cell,
          cell: (item) => (
            <InlineEdit
              value={item.description}
              label={t('purchaseOrderLines.item2', { poNumber: po.poNumber })}
              canEdit={canEdit}
              suggestions={suggestions}
              validate={(x) => (String(x).trim() ? null : t('purchaseOrderLines.describeItem'))}
              onSave={(x) => onSave(po, changeOrderItem(po, item.id, { description: String(x) }), t('purchaseOrderLines.lineSaved'))}
            />
          ),
        },
        {
          header: t('purchaseOrderLines.quantity'),
          headClassName: `${cell} text-right`,
          className: `${cell} text-right font-mono`,
          cell: (item) => (
            <InlineEdit
              kind="number"
              value={item.quantity}
              label={t('purchaseOrderLines.quantity2', { description: item.description })}
              canEdit={canEdit}
              validate={positive}
              onSave={(x) => onSave(po, changeOrderItem(po, item.id, { quantity: Number(x) }), t('purchaseOrderLines.quantitySaved'))}
            />
          ),
        },
        {
          header: t('purchaseOrderLines.unitPrice'),
          headClassName: `${cell} text-right`,
          className: `${cell} text-right font-mono`,
          cell: (item) => (
            <InlineEdit
              kind="money"
              value={item.unitPriceCents}
              currency={po.currency}
              display={formatCurrency(item.unitPriceCents, po.currency)}
              label={t('purchaseOrderLines.unitPrice2', { description: item.description })}
              canEdit={canEdit}
              validate={positive}
              onSave={(x) => onSave(po, changeOrderItem(po, item.id, { unitPriceCents: Number(x) }), t('purchaseOrderLines.priceSaved'))}
            />
          ),
        },
        { header: t('purchaseOrderLines.received'), headClassName: `${cell} text-right`, className: `${cell} text-right font-mono`, cell: (item) => item.receivedQuantity || 0 },
        {
          header: t('purchaseOrderLines.total'),
          headClassName: `${cell} text-right`,
          className: `${cell} text-right font-mono font-bold`,
          cell: (item) => formatCurrency(item.totalCents, po.currency),
        },
        {
          header: <span className="sr-only">{t('purchaseOrderLines.remove')}</span>,
          headClassName: cell,
          className: `${cell} text-right`,
          cell: (item) =>
            canEdit &&
            po.items.length > 1 && (
              <button
                type="button"
                onClick={() => onSave(po, removeOrderItem(po, item.id), t('purchaseOrderLines.lineRemoved'))}
                className="btn-quiet btn-icon"
                aria-label={t('purchaseOrderLines.remove2', { description: item.description })}
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ),
        },
      ]}
    />
  );
}
