import { useState } from 'react';
import { atCataloguePrice, cataloguePricer, type DocumentPricing } from '../lib/cataloguePrice';
import type { ItemPricer } from '../lib/invoiceLines';
import { useAuthStore } from '../stores/useAuthStore';

type Item = Parameters<ItemPricer>[0];
type Line = { id?: string; quantity?: number; rateCents?: number; amountCents: number };

/** The lines that take their price from the catalogue: line id → item id. */
export type CatalogueLines = Record<string, string>;

/** Kept with a draft as pairs (metadata.catalogueLines): saving merges objects, so a line taken out of one would stay in it. */
const fromDraft = (document: { status?: string; metadata?: Record<string, unknown> } | undefined): CatalogueLines =>
  (document?.status === 'draft' && Array.isArray(document.metadata?.catalogueLines) ? Object.fromEntries(document.metadata.catalogueLines as Array<[string, string]>) : {});

/**
 * A line picked from the catalogue stays at the catalogue's price, for this customer and in this currency at this rate,
 * until the person types a price of their own. Only lines picked here are followed: a price that was saved, copied or
 * filled in by something else is never touched, and neither is a line that is free on purpose. Words added to the text
 * ("Desk, oak") do not stop it: the price is still the item's, and its number alone would be wrong in another currency.
 */
export function useCataloguePrices<L extends Line>({ items, customerId, home, pricing, document, isOpen, setLines }: {
  items: Item[]; customerId: string | undefined; home: string; pricing: DocumentPricing;
  /** what the form was opened with */
  document: { status?: string; metadata?: Record<string, unknown> } | undefined;
  isOpen: boolean;
  setLines: (update: (lines: L[]) => L[]) => void;
}) {
  const [followed, setFollowed] = useState<CatalogueLines>({});
  const [openedWith, setOpenedWith] = useState<typeof document>(undefined);
  // what the followed lines were last priced for; null takes the form as it was opened
  const [pricedFor, setPricedFor] = useState<string | null>(null);
  // lines a change could not price yet: the item list was still loading
  const [waiting, setWaiting] = useState<string[]>([]);
  const itemOf = (lineId: string | undefined) => items.find(item => item.id === followed[lineId || '']);
  const arrived = waiting.filter(lineId => itemOf(lineId));
  const price = (lineIds: string[]) => {
    const priceOf = cataloguePricer(useAuthStore.getState().getCurrentWorkspace()?.priceLists, customerId, home, pricing);
    setLines(lines => lines.map(line => (lineIds.includes(line.id || '') ? atCataloguePrice(line, itemOf(line.id), priceOf) : line)));
    setWaiting(all => [...new Set([...all, ...lineIds])].filter(lineId => followed[lineId] && !itemOf(lineId)));
  };
  const wanted = JSON.stringify([customerId, pricing.currency, pricing.rate]);
  if (document !== openedWith) {
    setOpenedWith(document);
    setFollowed(fromDraft(document)); setWaiting([]);
    setPricedFor(null);
  } else if (isOpen && wanted !== pricedFor) {
    setPricedFor(wanted);
    if (pricedFor !== null && Object.keys(followed).length > 0) price(Object.keys(followed));
  } else if (isOpen && arrived.length > 0) price(arrived);
  return {
    followed,
    /** what a draft keeps; nothing when no line follows */
    forDraft: Object.keys(followed).length > 0 ? Object.entries(followed) : undefined,
    picked: (lines: CatalogueLines) => setFollowed(all => ({ ...all, ...lines })),
    typed: (lineId: string) => setFollowed(({ [lineId]: _own, ...rest }) => rest),
    /** an unsaved form was taken back, with its prices */
    restored: (lines: CatalogueLines | undefined) => { setFollowed(lines ?? {}); setWaiting([]); setPricedFor(null); },
  };
}
