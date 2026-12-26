/**
 * SF-14 (#1620): compare the header total a client sent with the sum of the document's own lines, in whole
 * minor units of the document currency (yen has no minor unit, so a JPY value is already whole units).
 *
 * The total may legitimately differ from the plain line sum through the document arithmetic the books already
 * use: a header discount, explicit tax added on top, or lines that already include tax (`pricesIncludeTax`).
 * A legacy inclusive document with no explicit tax amount keeps its gross lines. Retainage does not lower the
 * total owed. A rounding line is an ordinary line and counts in the line sum.
 *
 * Returns null when the document is not judged (no lines, or a line/header without a whole minor-unit amount).
 */
export interface DocumentHeaderTotalMismatch {
  /** The header total the app sent, in minor units. */
  totalCents: number;
  /** The plain sum of the document's lines, in minor units. */
  linesCents: number;
  /** totalCents - linesCents (positive when the total is above the lines). */
  differenceCents: number;
}

type DocumentWithLines = {
  [key: string]: unknown;
  amountCents?: unknown;
  items?: unknown;
  splits?: unknown;
  discountCents?: unknown;
  taxAmountCents?: unknown;
  taxCents?: unknown;
  salesTaxCents?: unknown;
  taxRate?: unknown;
  taxInclusive?: unknown;
  pricesIncludeTax?: unknown;
};

const wholeMinorUnits = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

function nonNegativeMinorUnits(value: unknown): number {
  return wholeMinorUnits(value) && value > 0 ? value : 0;
}

function explicitTaxCents(doc: DocumentWithLines): number | undefined {
  for (const value of [doc.taxAmountCents, doc.taxCents, doc.salesTaxCents]) {
    if (wholeMinorUnits(value)) return Math.max(0, value);
  }
  return undefined;
}

function taxFromRate(baseCents: number, rateValue: unknown): number {
  if (typeof rateValue !== 'number' || !Number.isFinite(rateValue) || rateValue <= 0) return 0;
  const rate = rateValue > 1 ? rateValue / 100 : rateValue;
  return Math.max(0, Math.round(baseCents * rate));
}

export function documentHeaderTotalMismatch(doc: DocumentWithLines, kind: 'invoice' | 'bill'): DocumentHeaderTotalMismatch | null {
  const lines = kind === 'bill' ? doc.splits : doc.items;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const amounts: bigint[] = [];
  for (const line of lines as Array<{ amountCents?: unknown }>) {
    if (!line || !wholeMinorUnits(line.amountCents)) return null;
    amounts.push(BigInt(line.amountCents));
  }
  if (!wholeMinorUnits(doc.amountCents)) return null;
  const totalCents = doc.amountCents;
  const linesSum = amounts.reduce((sum, cents) => sum + cents, 0n);
  if (linesSum < BigInt(Number.MIN_SAFE_INTEGER) || linesSum > BigInt(Number.MAX_SAFE_INTEGER)) return null;

  const discount = BigInt(nonNegativeMinorUnits(doc.discountCents));
  const lineCents = Number(linesSum);
  const base = linesSum > discount ? linesSum - discount : 0n;
  const tax = explicitTaxCents(doc);
  const inclusive = doc.pricesIncludeTax === true
    || (doc.pricesIncludeTax === undefined && doc.taxInclusive === true && tax === undefined);
  const taxCents = inclusive ? 0 : (tax ?? taxFromRate(Number(base), doc.taxRate));
  const expectedTotal = base + BigInt(taxCents);
  // Old tax-inclusive documents did not say whether their lines already held the tax; with an explicit
  // tax amount both shapes occur, so keep both real paths and still refuse any other difference.
  const grossLinesTotal = doc.pricesIncludeTax === undefined && doc.taxInclusive === true && tax !== undefined && !inclusive ? base : null;

  if (BigInt(totalCents) === expectedTotal || (grossLinesTotal !== null && BigInt(totalCents) === grossLinesTotal)) return null;
  return {
    totalCents,
    linesCents: lineCents,
    differenceCents: Number(BigInt(totalCents) - linesSum),
  };
}
