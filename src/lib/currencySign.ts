/** The sign that stands inside an amount field: "$", "€", "₪". A currency whose sign is a longer word gets none, because it would cover the number. */
export function currencySign(currency: string): string {
  const sign = new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(part => part.type === 'currency')?.value ?? '';
  return sign.length <= 2 ? sign : '';
}
