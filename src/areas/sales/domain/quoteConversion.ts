/**
 * Quote conversion line checks: the same meaningful fields and values as the line the quote converter derives,
 * accepting the quote's own line shape (unitPriceCents) as well as the canonical invoice shape (rateCents).
 */
export function canonicalConversionValue(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
    return Object.fromEntries(Object.entries(child as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  });
}

export function sameConversionValue(want: unknown, got: unknown): boolean {
  if (typeof want === 'number') return Number(got) === want;
  if (typeof want === 'string') return String(got ?? '') === want;
  return canonicalConversionValue(want) === canonicalConversionValue(got);
}

/** The quote's lines as saved, matching the lines the converter derives (also when a quote has no lines of its own). */
export function quoteConversionLines(est: Record<string, unknown> & { lines?: unknown; number?: unknown; amountCents?: unknown }): Array<Record<string, unknown>> {
  const lines = Array.isArray(est.lines) && est.lines.length
    ? est.lines
    : [{ description: `Estimate ${String(est.number ?? '')}`.trim(), quantity: 1, unitPriceCents: est.amountCents, amountCents: est.amountCents }];
  return lines as Array<Record<string, unknown>>;
}

/** Compare one invoice line with the line the converter derives, accepting the quote's own line shape or the canonical one. */
export function conversionLine(
  where: string,
  want: Record<string, unknown>,
  quoteLine: Record<string, unknown> | undefined,
  raw: unknown,
): { line?: Record<string, unknown>; problem?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { problem: `${where} is not a line` };
  const got = raw as Record<string, unknown>;
  const allowed = new Set([...Object.keys(want), 'unitPriceCents', 'dropShip']);
  for (const key of Object.keys(got)) if (!allowed.has(key)) return { problem: `${where} is not the quote's own line: has an extra field ${key}` };
  if (got.rateCents !== undefined && got.unitPriceCents !== undefined) return { problem: `${where} is not the quote's own line: has both rateCents and unitPriceCents` };
  if (got.dropShip !== undefined && (quoteLine?.dropShip !== true || got.dropShip !== true)) return { problem: `${where} is not the quote's own line: differs in dropShip` };
  if (got.id !== undefined && !sameConversionValue(want.id, got.id)) return { problem: `${where} is not the quote's own line: differs in id` };
  if (got.accountId !== undefined && !sameConversionValue(want.accountId, got.accountId)) return { problem: `${where} is not the quote's own line: differs in accountId` };
  if (want.itemId !== undefined) {
    if (!Object.hasOwn(got, 'itemId')) return { problem: `${where} is not the quote's own line: is missing the field itemId` };
    if (!sameConversionValue(want.itemId, got.itemId)) return { problem: `${where} is not the quote's own line: differs in itemId` };
  } else if (got.itemId !== undefined) {
    // a drop-ship quote line keeps its item for pricing, but the invoice line carries none
    const dropShipLine = quoteLine?.dropShip === true && got.dropShip === true && got.itemId === quoteLine.itemId;
    if (!dropShipLine) return { problem: `${where} is not the quote's own line: has an extra field itemId` };
  }
  for (const key of ['description', 'quantity', 'amountCents', 'dimensions']) {
    if (!Object.hasOwn(want, key)) continue;
    if (!Object.hasOwn(got, key)) return { problem: `${where} is not the quote's own line: is missing the field ${key}` };
    if (!sameConversionValue(want[key], got[key])) return { problem: `${where} is not the quote's own line: differs in ${key}` };
  }
  const usesUnitPrice = Object.hasOwn(got, 'unitPriceCents') && got.rateCents === undefined;
  const rateField = usesUnitPrice ? 'unitPriceCents' : 'rateCents';
  if (!Object.hasOwn(got, rateField)) return { problem: `${where} is not the quote's own line: is missing the field ${rateField}` };
  if (!sameConversionValue(want.rateCents, got[rateField])) return { problem: `${where} is not the quote's own line: differs in ${rateField}` };
  // exactly the line the converter derives from the quote: the same meaningful fields, the same values —
  // a smuggled tax rate, account, item, cost snapshot or dimension is a line the quote never wrote
  return { line: want };
}
