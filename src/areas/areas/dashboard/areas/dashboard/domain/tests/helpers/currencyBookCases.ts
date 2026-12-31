/** Hand-number screen cases, run even by the default USD suite. Never call the product formatter here. */
export const currencyBookCases = [
  { currency: 'JPY', input: '12345', money: '¥12,345' },
  { currency: 'KWD', input: '12.345', money: 'KWD\u00a012.345' },
] as const;
