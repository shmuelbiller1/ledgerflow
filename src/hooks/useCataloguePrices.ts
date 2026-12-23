import { useState } from 'react';
import { atCataloguePrice, cataloguePricer, type DocumentPricing } from '../lib/cataloguePrice';
import type { ItemPricer } from '../lib/invoiceLines';
import { useAuthStore } from '../stores/useAuthStore';

type Item = Parameters<ItemPricer>[0];
type Line = { id?: string; quantity?: number; rateCents?: number; amountCents: number };

/** The lines that take their price from the catalogue: line id → item id. Kept with a draft (metadata.catalogueLines). */
export type CatalogueLines = Record<string, string>;

/**
 * A line picked from the catalogue stays at the catalogue's price, for this customer and in this currency at this rate,
 * until the person types a price of their own. Only lines picked here are followed: a price that was saved, copied or
 * filled in by something else is never touched, and neither is a line that is free on purpose.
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
  const wanted = JSON.stringify([customerId, pricing.currency, pricing.rate]);
  if (document !== openedWith) {
    setOpenedWith(document);
    setFollowed(document?.status === 'draft' ? (document.metadata?.catalogueLines as CatalogueLines | undefined) ?? {} : {});
    setPricedFor(null);
  } else if (isOpen && wanted !== pricedFor) {
    setPricedFor(wanted);
    if (pricedFor !== null && Object.keys(followed).length > 0) {
      const priceOf = cataloguePricer(useAuthStore.getState().getCurrentWorkspace()?.priceLists, customerId, home, pricing);
      setLines(lines => lines.map(line => atCataloguePrice(line, items.find(item => item.id === followed[line.id || '']), priceOf)));
    }
  }
  return {
    followed,
    picked: (lines: CatalogueLines) => setFollowed(all => ({ ...all, ...lines })),
    typed: (lineId: string) => setFollowed(({ [lineId]: _own, ...rest }) => rest),
    /** an unsaved form was taken back, with its prices */
    restored: (lines: CatalogueLines | undefined) => { setFollowed(lines ?? {}); setPricedFor(null); },
  };
}
