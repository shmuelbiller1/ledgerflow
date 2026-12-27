import { RowTable } from '../ui/RowTable';
/**
 * The lines of a new quote (BF-08): what is sold, how many, and at what price. A line whose text is
 * a stock item's name or SKU is linked to that item (the same rule as invoice lines,
 * src/lib/invoiceLines.ts), so the order is later invoiced by quantity and each invoice lowers stock
 * and books the cost of exactly the units it bills. Any other text is a plain line with no stock.
 */
import React, { useEffect } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { findInventoryItem, lineAmountCents, setLineDescription } from '../../lib/invoiceLines';
import { cataloguePriceFinder } from '../../lib/cataloguePrice';
import { goodsCentsOf, isShippingMethod } from '../../areas/sales/domain/shippingPrice';
import { ShippingNote } from '../../areas/sales/ui/ShippingNote';
import { getLocalDateISO } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import { blankEstimateLine, type EstimateLineDraft } from '../../lib/estimateLines';
import { formatCurrency, formatDecimal, readAmountCents } from '../../lib/utils';
import { LineUnitNote } from '../common/LineUnitNote';
import { estimatesWords } from '../../locales/areas/estimates';
import { tradeWords } from '../../locales/areas/trade-words';
import { useItemRanking } from '../../hooks/useBestFirst';
import type { InventoryItem } from '../../types';
import { useArea } from '../../locales/useArea';

const input = 'w-full px-2 py-1.5 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]';

const EMPTY_ITEMS: InventoryItem[] = [];

export function EstimateLinesEditor({ lines, onChange, currency, customerId, caption, listId = 'estimate-line-items', ordered }: { lines: EstimateLineDraft[]; onChange: (lines: EstimateLineDraft[]) => void; currency: string; customerId?: string; /** another heading and list name, for a second set of lines on the same form */ caption?: string; listId?: string; /** for extras: the quote's own lines. Shipping is free by what is ordered in any case, not by other extras */ ordered?: EstimateLineDraft[] }) {
  const t = useArea(estimatesWords);
  useLedgerCollections('inventory');
  const items = useLedgerStore(s => s.inventory || EMPTY_ITEMS);
  const ranking = useItemRanking(items, customerId, lines);
  // M-11: the customer's price list, when they are on one
  const priceLists = useAuthStore(s => s.getCurrentWorkspace()?.priceLists);
  const finderFor = (all: EstimateLineDraft[], except?: string) => cataloguePriceFinder(priceLists, customerId, currency, { currency, rate: 1, date: getLocalDateISO(), goodsCents: goodsCentsOf(ordered ?? all, items, except) });
  const find = finderFor(lines);
  const pricer = (item: { id: string; unitPriceCents: number }, quantity?: number) => find(item, quantity).cents;
  const itemOf = (line: EstimateLineDraft) => (line.itemId ? items.find(item => item.id === line.itemId) : findInventoryItem(items, line.description));
  /** another quantity can have another price on a list; a price the person typed stays */
  const ofQuantity = (line: EstimateLineDraft, quantity: number): EstimateLineDraft => {
    const item = itemOf(line);
    if (!item || !line.catalogued) return line;
    const rateCents = pricer(item, quantity);
    return rateCents === pricer(item, line.quantity) ? line : { ...line, rateCents, priceText: formatDecimal(rateCents, currency) };
  };
  const listOf = (line: EstimateLineDraft) => {
    const item = itemOf(line), found = item && find(item, line.quantity);
    return found?.cents === line.rateCents ? found.list?.name : undefined;
  };
  /** a shipping line taken from the item list follows what the other lines come to: free from the method's own amount */
  const shipped = (next: EstimateLineDraft[]) => next.map(line => {
    const item = line.catalogued ? itemOf(line) : undefined;
    if (!item || !isShippingMethod(item)) return line;
    const rateCents = finderFor(next)(item, line.quantity).cents;
    return rateCents === line.rateCents ? line : { ...line, rateCents, priceText: formatDecimal(rateCents, currency), amountCents: lineAmountCents(line.quantity, rateCents) };
  });
  const save = (next: EstimateLineDraft[]) => onChange(shipped(next));
  // the quote's own lines changed: shipping among the extras follows them
  const followed = ordered ? shipped(lines) : lines;
  const moved = followed.some((line, i) => line !== lines[i]);
  useEffect(() => { if (moved) onChange(followed); });
  const change = (id: string, next: (line: EstimateLineDraft) => EstimateLineDraft) => save(lines.map(l => (l.id === id ? next(l) : l)));
  const total = lines.reduce((s, l) => s + l.amountCents, 0);

  return (
    <div className="space-y-2">
      <RowTable
caption={caption ?? t('estimateLinesEditor.lines')}
captionClassName={"text-left text-xs font-semibold text-[var(--text)] mb-1"}
tableClassName={"w-full text-xs"}
headRowClassName={''}
headerRowClassName={"text-[var(--muted)]"}
bodyClassName={''}
rows={lines.map((line, i) => ({ line, i }))}
rowKey={({ line }) => line.id}
rowHeaderClassName={'font-normal text-start'}
bodyEnd={<tr className="border-t border-[var(--line)] font-semibold">
            <td className="py-1" colSpan={3}>{t('estimateLinesEditor.total')}</td>
            <td className="py-1 px-1 text-right font-mono">{formatCurrency(total, currency)}</td>
            <td />
          </tr>}
columns={[
{ header: t('estimateLinesEditor.itemDescription'), headClassName: "text-left font-semibold py-1", className: "py-1 pr-2", cell: ({ line, i }) => (<><input aria-label={t('estimateLinesEditor.itemDescriptionLine', { i: i + 1 })} list={listId} value={line.description} className={['input-field', input].filter(Boolean).join(' ')}
                  onChange={e => change(line.id, l => {
                    const next = setLineDescription(l, e.target.value, items, pricer);
                    const picked = findInventoryItem(items, e.target.value);
                    // a picked item (a service is not linked) shows its price and follows it, also when the line happened to cost the same
                    return picked && next.rateCents === pricer(picked, l.quantity) ? { ...next, priceText: formatDecimal(next.rateCents, currency), catalogued: true } : next;
                  })} />
                {line.itemId && <span className="text-xs text-[var(--pos)] dark:text-[var(--pos)]">{t('estimateLinesEditor.stockItemInvoicedQuantity')}</span>}</>) },
{ header: t('estimateLinesEditor.quantity'), headClassName: "text-right font-semibold py-1 w-20", className: "py-1 px-1", cell: ({ line, i }) => (<><input aria-label={t('estimateLinesEditor.quantityLine', { i: i + 1 })} inputMode="decimal" value={line.quantityText} className={`input-field ${input} text-right font-mono`}
                  onChange={e => change(line.id, was => {
                    const quantity = Number(e.target.value), l = ofQuantity(was, quantity);
                    return { ...l, quantityText: e.target.value, quantity, amountCents: l.rateCents < 0 ? 0 : lineAmountCents(quantity, l.rateCents) };
                  })} />
                <LineUnitNote quantity={line.quantity} itemId={line.itemId} description={line.description} items={items} /></>) },
{ header: t('estimateLinesEditor.price'), headClassName: "text-right font-semibold py-1 w-28", className: "py-1 px-1", cell: ({ line, i }) => {
                const priceWrong = line.priceText.trim() !== '' && (line.rateCents < 0 || readAmountCents(line.priceText, { currency }) === null);
                const priceMessage = priceWrong ? tradeWords.t('estimateLines.enterPrice', { which: line.description.trim() || tradeWords.t('estimateLines.line', { i: i + 1 }) }) : '';
                return (<><input aria-label={t('estimateLinesEditor.priceLine', { i: i + 1, currency })} inputMode="decimal" value={line.priceText}
                  aria-invalid={priceWrong || undefined} aria-describedby={priceWrong ? `estimate-price-${line.id}-error` : undefined} className={`input-field ${input} text-right font-mono`}
                  onChange={e => change(line.id, l => {
                    // a half-typed or mistyped price ('1.2.3') is not a price yet: -1 keeps the line unsaveable, the box keeps typing
                    const rateCents = readAmountCents(e.target.value, { currency }) ?? -1; // MU-01: the estimate's minor units
                    return { ...l, catalogued: undefined, priceText: e.target.value, rateCents, amountCents: rateCents < 0 ? 0 : lineAmountCents(l.quantity, rateCents) };
                  })} />
                {priceWrong && <span id={`estimate-price-${line.id}-error`} role="alert" className="block text-end text-xs text-[var(--neg)]">{priceMessage}</span>}
                {listOf(line) && <span className="block text-end text-[var(--muted)]">{t('estimateLinesEditor.fromPriceList')} <bdi>{listOf(line)}</bdi></span>}
                <ShippingNote line={line} lines={ordered ?? lines} items={items} currency={currency} home={currency} rate={1} className="text-end text-[var(--muted)]" /></>); } },
{ header: t('estimateLinesEditor.amount'), headClassName: "text-right font-semibold py-1 w-28", className: "py-1 px-1 text-right font-mono", cell: ({ line }) => (formatCurrency(line.amountCents, currency)) },
{ header: <span className="sr-only">{t('estimateLinesEditor.remove')}</span>, headClassName: "w-16", className: "py-1 pl-1 text-right", cell: ({ line, i }) => (<button type="button" onClick={() => save(lines.filter(l => l.id !== line.id))} className="text-[var(--muted)] hover:underline">
                  {t('estimateLinesEditor.remove')}<span className="sr-only"> {t('estimateLinesEditor.line', { i: i + 1 })}</span>
                </button>) }
]}
/>
      <datalist id={listId}>
        {ranking.items.map(item => <option key={item.id} value={item.name} data-suggested={item.id === ranking.guessId ? 'true' : undefined}>{item.sku ? `[${item.sku}] ` : ''}{item.name} · {formatCurrency(item.unitPriceCents, currency)}</option>)}
      </datalist>
      <button type="button" onClick={() => onChange([...lines, blankEstimateLine()])} className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">
        {t('estimateLinesEditor.addLine')}
      </button>
    </div>
  );
}
