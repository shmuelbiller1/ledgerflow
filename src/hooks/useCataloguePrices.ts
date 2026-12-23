import { useState } from 'react';
import { atCataloguePrice, cataloguePricer, type DocumentPricing } from '../lib/cataloguePrice';
import { findInventoryItem } from '../lib/invoiceLines';
import { useAuthStore } from '../stores/useAuthStore';

type Item = Parameters<typeof findInventoryItem>[0][number];

/** Which lines were priced from the catalogue, by line id. A price the person types is theirs and no longer follows. */
export type CatalogueLines = Record<string, string>;

/** Keeps lines picked from the catalogue at its price while the document's currency or rate changes. */
export function useCataloguePrices(items: Item[], { customerId, home, savedDraft }: {
  customerId: string | undefined; home: string;
  /** a draft opened again: its items with no price were waiting for a rate when it was saved */
  savedDraft: boolean;
}) {
  const [lines, setLines] = useState<CatalogueLines>({});
  return {
    lines,
    setLines,
    picked: (priced: CatalogueLines) => setLines(all => ({ ...all, ...priced })),
    typed: (lineId: string) => setLines(({ [lineId]: _own, ...rest }) => rest),
    /** the lines after a change; `others` says what becomes of a line that is not at its catalogue price */
    reprice: <L extends { id?: string; description?: string; quantity?: number; rateCents?: number; amountCents: number }>(list: L[], before: DocumentPricing, after: DocumentPricing, others: L[] = list): L[] => {
      const lists = useAuthStore.getState().getCurrentWorkspace()?.priceLists;
      const priceBefore = cataloguePricer(lists, customerId, home, before), priceAfter = cataloguePricer(lists, customerId, home, after);
      const itemOf = (line: L) => (line.id && lines[line.id] ? items.find(item => item.id === lines[line.id!])
        : savedDraft && before.rate === 0 && line.rateCents === 0 ? findInventoryItem(items, line.description || '') : undefined);
      return list.map((line, i) => atCataloguePrice(line, itemOf(line), priceBefore, priceAfter) ?? others[i]);
    },
  };
}
