/**
 * The books' currency for this test run. Normally USD; CI runs the whole unit suite again with
 * `LF_TEST_CURRENCY=JPY` (no decimals) and `LF_TEST_CURRENCY=KWD` (three decimals), so any code that
 * assumes two decimals or USD fails loudly. Tests that are about USD on purpose (US tax forms, a USD
 * fixture) pass `currency: 'USD'` themselves.
 *
 * The former allowance list, `src/tests/currency-known-failures.json`, is empty and must stay
 * empty (checked by `currency-run-check.test.ts` and `scripts/currency-run-check.ts`).
 */
export const TEST_CURRENCY: string = (typeof process !== 'undefined' && process.env.LF_TEST_CURRENCY) || 'USD';
