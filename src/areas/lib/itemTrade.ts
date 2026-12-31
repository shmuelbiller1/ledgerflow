/**
 * T-11: an item's trade facts for Intrastat, kept in `metadata.trade` (commodity code and net mass
 * of one unit). The form takes the mass in kilograms; it is stored in grams. Blank fields are
 * left out, never guessed; the Intrastat report lists items that miss either.
 */
export interface ItemTrade {
  /** Combined Nomenclature code, 8 digits */
  commodityCode?: string;
  /** Net mass of one unit, in grams */
  netMassGrams?: number;
}

/** The trade facts from the two form fields; `null` when both are blank (the facts are taken away). */
export function itemTradeFromForm(commodityCode: unknown, netMassKg: unknown): ItemTrade | null {
  const code = String(commodityCode ?? '').replace(/\s/g, '');
  const kg = Number(String(netMassKg ?? '').trim().replace(',', '.'));
  const trade: ItemTrade = {
    ...(/^\d{8}$/.test(code) ? { commodityCode: code } : {}),
    ...(String(netMassKg ?? '').trim() && Number.isFinite(kg) && kg > 0 ? { netMassGrams: Math.round(kg * 1_000_000) / 1000 } : {}),
  };
  return Object.keys(trade).length ? trade : null;
}

/** The saved facts, for the form: the code and the mass in kilograms. */
export function itemTradeOf(item: { metadata?: Record<string, unknown> } | null | undefined): { commodityCode: string; netMassKg: string } {
  const trade = (item?.metadata?.trade || {}) as ItemTrade;
  const grams = Number(trade.netMassGrams);
  return {
    commodityCode: typeof trade.commodityCode === 'string' ? trade.commodityCode : '',
    netMassKg: Number.isFinite(grams) && grams > 0 ? String(grams / 1000) : '',
  };
}
