/** Exchange-rate precision helpers (no dependencies, safe for any screen). */

/**
 * A rate kept to 10 significant digits, never to fixed decimals: a fixed 4 decimals turned 1 IDR = 0.000063 USD
 * into 0.0001 (about 60% off) and 1 JPY = 0.00667 into 0.0067. Only the final amounts are rounded (currency rules).
 */
export const keepRate = (rate: number): number => Number(rate.toPrecision(10));

/** A rate for display: 6 significant digits, so a small rate still shows its value (0.000063, not 0.0001). */
export const formatRate = (rate: number): string => String(Number(rate.toPrecision(6)));
