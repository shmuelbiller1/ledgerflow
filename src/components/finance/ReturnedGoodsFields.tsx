/**
 * Goods returned (BF-06), in the customer credit note form: for each stock line of the credited
 * invoice, how many came back. Shows what was sold and what earlier returns took back; more than is
 * left is refused before saving (src/lib/salesReturns.ts) and again by the server. Offers the credit
 * at the invoice's price for what came back; the amount stays the user's to change.
 */
import React from 'react';
import { formatCurrency } from '../../lib/utils';
import type { ReturnableLine } from '../../lib/salesReturns';
import { RowTable } from '../ui/RowTable';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';

export default function ReturnedGoodsFields({ lines, value, onChange, currency, onUsePrice }: {
  lines: ReturnableLine[];
  /** quantity typed per invoice line id */
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  currency: string;
  /** fill the credit amount with the price of what came back (cents) */
  onUsePrice: (cents: number) => void;
}) {
  const t = useArea(financeWords);
  if (lines.length === 0) return null;
  const priceCents = lines.reduce((s, l) => s + Math.round((Number(value[l.invoiceLineId]) || 0) * l.unitPriceCents), 0);
  return (
    <fieldset className="space-y-2 rounded-lg border border-[var(--line)] dark:border-[var(--line)] p-3">
      <legend className="px-1 text-sm font-medium text-[var(--text)]">{t('returnedGoodsFields.goodsReturned')}</legend>
      <p className="text-xs text-[var(--muted)]">{t('returnedGoodsFields.whatCameBackGoesBack')}</p>
      <RowTable
        rowHeaderColumn={false}
        caption={(<>{t('returnedGoodsFields.stockLinesCreditedInvoice')}</>)}
        rows={lines}
        rowKey={line => line.invoiceLineId}
        headRowClassName="text-[var(--muted)]"
        bodyClassName=""
        columns={[
          { header: t('returnedGoodsFields.item'), className: "py-1", headClassName: "text-left font-semibold py-1", cell: (line) => <bdi>{line.description}</bdi> },
          { header: t('returnedGoodsFields.sold'), align: 'right', className: "py-1 font-mono", headClassName: "font-semibold py-1", cell: (line) => line.sold },
          { header: t('returnedGoodsFields.alreadyBack'), align: 'right', className: "py-1 font-mono", headClassName: "font-semibold py-1", cell: (line) => line.returned },
          { header: t('returnedGoodsFields.cameBackNow'), className: "py-1 pl-2", headClassName: "text-right font-semibold py-1 w-24", cell: (line) => <input aria-label={t('returnedGoodsFields.howManyCameBack', { description: line.description })} inputMode="decimal" value={value[line.invoiceLineId] ?? ''} placeholder="0"
                  disabled={line.returnable <= 0}
                  onChange={e => onChange({ ...value, [line.invoiceLineId]: e.target.value })}
                  className="input-field w-full p-1.5 text-right font-mono bg-[var(--surface)] dark:bg-[var(--surface)] border border-[var(--line)] dark:border-[var(--line)] rounded-lg" /> },
        ]}
      />
      {priceCents > 0 && (
        <button type="button" onClick={() => onUsePrice(priceCents)} className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">
          {t('returnedGoodsFields.creditTheirPrice', { amount: formatCurrency(priceCents, currency) })}
        </button>
      )}
    </fieldset>
  );
}
