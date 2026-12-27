/**
 * The lines of a new quote while it is being written (BF-08): quantity and price as typed, the
 * cents worked out from them, and the stock item a line is linked to. The form is
 * src/components/sales/EstimateLinesEditor.tsx; orders built from these lines are invoiced by
 * quantity (src/lib/salesOrders.ts).
 */
import type { InvoiceLineDraft } from './invoiceLines';
import { readAmountCents } from './utils';
import type { Estimate } from '../types';
import { tradeWords } from '../locales/areas/trade-words';

export interface EstimateLineDraft extends InvoiceLineDraft {
  quantityText: string;
  priceText: string;
  /** the price came with a picked item and nobody typed another: it follows the price list */
  catalogued?: boolean;
}

let made = 0;
/** MU-01: `currency` scales the typed price by its own minor units (¥ whole, KWD three decimals). */
export function blankEstimateLine(description = '', priceText = '', currency?: string): EstimateLineDraft {
  made += 1;
  const rateCents = readAmountCents(priceText, { currency }) ?? (priceText.trim() ? -1 : 0);
  return { id: `line-${Date.now().toString(36)}-${made}`, description, quantity: 1, quantityText: '1', rateCents, priceText, amountCents: rateCents, accountId: '' };
}

const hundredths = (n: number) => Math.round(n * 100) / 100;

/** Why these lines cannot be saved, or null. MU-01: prices are read in `currency`'s minor units. `optional`: extras beside the quote, which may all be free. */
export function estimateLinesProblem(lines: EstimateLineDraft[], currency?: string, optional = false): string | null {
  for (const [i, line] of lines.entries()) {
    const which = line.description.trim() || tradeWords.t('estimateLines.line', { i: i + 1 });
    if (!line.description.trim()) return tradeWords.t('estimateLines.describeLine', { i: i + 1 });
    if (!Number.isFinite(line.quantity) || line.quantity <= 0 || hundredths(line.quantity) !== line.quantity) return tradeWords.t('estimateLines.enterHowManyMoreThan', { which });
    if (line.priceText.trim() === '' || line.rateCents < 0 || readAmountCents(line.priceText, { currency }) === null) return tradeWords.t('estimateLines.enterPrice', { which });
  }
  if (!optional && lines.reduce((s, l) => s + l.amountCents, 0) <= 0) return tradeWords.t('estimateLines.quoteMustComeMoreThan');
  return null;
}

/** The lines as they are saved on the quote. */
export function toEstimateLines(lines: EstimateLineDraft[]): Estimate['lines'] {
  return lines.map(l => ({
    ...(l.itemId ? { itemId: l.itemId } : {}),
    description: l.description.trim(),
    quantity: l.quantity,
    unitPriceCents: l.rateCents,
    amountCents: l.amountCents,
  }));
}
