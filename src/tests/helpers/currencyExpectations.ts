/** Independent display/input expectations for the USD / yen / dinar suite.
 * Amounts passed here are the fixture's integer minor units, never dollar amounts.
 * Keep this oracle separate from the application's money formatting/conversion helpers.
 */
import { TEST_CURRENCY } from './testCurrency';

export const TEST_DIGITS = TEST_CURRENCY === 'JPY' ? 0 : TEST_CURRENCY === 'KWD' ? 3 : 2;
export const TEST_SCALE = 10 ** TEST_DIGITS;

export function expectedMoney(minor: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: TEST_CURRENCY,
    minimumFractionDigits: TEST_DIGITS, maximumFractionDigits: TEST_DIGITS,
  }).format(minor / TEST_SCALE);
}

/** Match exact digits/sign/symbol while allowing DOM whitespace normalization (KWD uses NBSP). */
function escapedMoney(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
}

export function moneyPattern(minor: number): string {
  return escapedMoney(expectedMoney(minor));
}

/** Testing Library normalizes NBSP before comparing; keep string-equality expectations untouched. */
export function moneyMatcher(text: string): RegExp {
  return new RegExp(`^${escapedMoney(text)}$`);
}

/** Exact input text for a fixed minor-unit fixture, including the currency's precision. */
export function inputMoney(minor: number): string {
  return (minor / TEST_SCALE).toFixed(TEST_DIGITS);
}
