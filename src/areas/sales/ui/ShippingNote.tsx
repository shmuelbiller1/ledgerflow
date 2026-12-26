import { findInventoryItem } from '../../../lib/invoiceLines';
import { formatMoney } from '../../../lib/moneyFormat';
import { estimatesWords } from '../../../locales/areas/estimates';
import { useArea } from '../../../locales/useArea';
import type { InventoryItem } from '../../../types';
import { goodsCentsOf, shippingPrice } from '../domain/shippingPrice';

/** Under a shipping line: why it is free, or that its price has to be typed in this currency. */
export function ShippingNote({ line, lines, items, currency, home, rate, className }: {
  line: { description: string; rateCents: number };
  lines: Array<{ id?: string; description?: string; amountCents: number }>;
  items: InventoryItem[]; currency: string; home: string; rate: number; className?: string;
}) {
  const t = useArea(estimatesWords);
  const item = line.rateCents === 0 ? findInventoryItem(items, line.description) : undefined;
  const price = item && shippingPrice(item, { currency, home, rate, goodsCents: goodsCentsOf(lines, items) });
  const text = price?.freeFromCents !== undefined ? t('shippingNote.free', { from: formatMoney(price.freeFromCents, currency) })
    : price?.pricedIn ? t('shippingNote.pricedIn', { own: price.pricedIn, currency }) : '';
  return text ? <p className={className}>{text}</p> : null;
}
