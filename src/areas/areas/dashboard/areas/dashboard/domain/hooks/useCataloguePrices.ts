import { useState } from 'react';
import { goodsCentsOf, isShippingMethod } from '../areas/sales/domain/shippingPrice';
import { atCataloguePrice, cataloguePriceFinder, cataloguePricer, type DocumentPricing } from '../lib/cataloguePrice';
import { useAuthStore } from '../stores/useAuthStore';
import type { InventoryItem } from '../types';

type Item = InventoryItem;
type Line = { id?: string; description?: string; quantity?: number; rateCents?: number; amountCents: number };

/** The lines that take their price from the catalogue: line id → item id. */
export type CatalogueLines = Record<string, string>;

/** Kept with a draft as pairs (metadata.catalogueLines): saving merges objects, so a line taken out of one would stay in it. */
const fromDraft = (document: { status?: string; metadata?: Record<string, unknown> } | undefined): CatalogueLines =>
  (document?.status === 'draft' && Array.isArray(document.metadata?.catalogueLines) ? Object.fromEntries(document.metadata.catalogueLines as Array<[string, string]>) : {});

/** What a line's price also depends on: the day, a code, how many, and for shipping what the other lines come to. */
interface Basis { date?: string; code?: string; quantity: number; goodsCents: number }

/**
 * A line picked from the catalogue stays at the catalogue's price, for this customer and in this currency at this rate,
 * until the person types a price of their own. Only lines picked here are followed: a price that was saved, copied or
 * filled in by something else is never touched, and neither is a line that is free on purpose. Words added to the text
 * ("Desk, oak") do not stop it: the price is still the item's, and its number alone would be wrong in another currency.
 */
export function useCataloguePrices<L extends Line>({ items, customerId, home, pricing: asked, document, isOpen, lines, setLines }: {
  items: Item[]; customerId: string | undefined; home: string; pricing: DocumentPricing;
  /** what the form was opened with */
  document: { status?: string; metadata?: Record<string, unknown> } | undefined;
  isOpen: boolean;
  lines: L[];
  setLines: (update: (lines: L[]) => L[]) => void;
}) {
  const [followed, setFollowed] = useState<CatalogueLines>({});
  const [openedWith, setOpenedWith] = useState<typeof document>(undefined);
  // what the followed lines were last priced for; null takes the form as it was opened
  const [pricedFor, setPricedFor] = useState<string | null>(null);
  // lines a change could not price yet: the item list was still loading
  const [waiting, setWaiting] = useState<string[]>([]);
  // what each line was last priced for
  const [basis, setBasis] = useState<Record<string, Basis> | null>(null);
  const lists = useAuthStore(s => s.getCurrentWorkspace()?.priceLists);
  const goodsCents = goodsCentsOf(lines.map(({ id = '', description, amountCents }) => ({ id, itemId: followed[id], description, amountCents })), items);
  const pricing = { ...asked, goodsCents };
  const itemOf = (lineId: string | undefined) => items.find(item => item.id === followed[lineId || '']);
  const arrived = waiting.filter(lineId => itemOf(lineId));
  const price = (lineIds: string[]) => {
    const priceOf = cataloguePricer(useAuthStore.getState().getCurrentWorkspace()?.priceLists, customerId, home, pricing);
    setLines(lines => lines.map(line => (lineIds.includes(line.id || '') ? atCataloguePrice(line, itemOf(line.id), priceOf) : line)));
    setWaiting(all => [...new Set([...all, ...lineIds])].filter(lineId => followed[lineId] && !itemOf(lineId)));
  };
  // a line whose item is still loading keeps what it was priced for: the change is worked out when the item arrives
  const now: Record<string, Basis> = Object.fromEntries(lines.map(({ id = '', quantity = 0 }) =>
    [id, basis?.[id] && followed[id] && !itemOf(id) ? basis[id] : { date: pricing.date, code: pricing.code, quantity, goodsCents }]));
  // only where the day, the code or the quantity itself makes another price: opening an older draft changes nothing
  const pricedOtherwise = () => {
    if (!basis || (!lists?.length && !Object.values(followed).some(id => isShippingMethod(items.find(item => item.id === id))))) return [];
    const priceFor = (item: Item, { date, code, quantity, goodsCents }: Basis) => cataloguePricer(lists, customerId, home, { ...pricing, date, code, goodsCents })(item, quantity);
    return Object.keys(followed).filter(lineId => {
      const item = itemOf(lineId), before = basis[lineId], after = now[lineId];
      return item && before && after && JSON.stringify(before) !== JSON.stringify(after) && priceFor(item, before) !== priceFor(item, after);
    });
  };
  const wanted = JSON.stringify([customerId, pricing.currency, pricing.rate]);
  if (document !== openedWith) {
    setOpenedWith(document);
    setFollowed(fromDraft(document)); setWaiting([]);
    setPricedFor(null); setBasis(null);
  } else if (isOpen && wanted !== pricedFor) {
    setPricedFor(wanted);
    if (pricedFor !== null && Object.keys(followed).length > 0) price(Object.keys(followed));
  } else if (isOpen && arrived.length > 0) price(arrived);
  else if (isOpen && JSON.stringify(basis) !== JSON.stringify(now)) {
    const changed = pricedOtherwise();
    setBasis(now);
    if (changed.length) price(changed);
  }
  return {
    followed,
    /** what a draft keeps; nothing when no line follows */
    forDraft: Object.keys(followed).length > 0 ? Object.entries(followed) : undefined,
    picked: (lines: CatalogueLines) => setFollowed(all => ({ ...all, ...lines })),
    /** the price list a followed line takes its price from, if any */
    listOf: (line: L): string | undefined => {
      const item = itemOf(line.id);
      if (!item || !lists?.length) return undefined;
      const { cents, list } = cataloguePriceFinder(lists, customerId, home, pricing)(item, line.quantity);
      return cents === line.rateCents ? list?.name : undefined;
    },
    typed: (lineId: string) => setFollowed(({ [lineId]: _own, ...rest }) => rest),
    /** an unsaved form was taken back, with its prices */
    restored: (lines: CatalogueLines | undefined) => { setFollowed(lines ?? {}); setWaiting([]); setPricedFor(null); setBasis(null); },
  };
}
