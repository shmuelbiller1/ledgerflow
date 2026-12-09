/**
 * The books' currency (CUR-1b), as the workspace stores it, or `undefined` for a workspace that
 * never set one. A money report or a document cannot be built without knowing what its amounts are
 * in, and a dollar is the one answer that is never a safe guess: callers either refuse or say so.
 */
export function bookCurrencyFrom(workspace: { currency?: unknown } | undefined | null): string | undefined {
  const code = workspace?.currency;
  return typeof code === 'string' && code.trim() ? code.trim().toUpperCase() : undefined;
}

/** The same, for the places that must refuse: the message names what the person has to set. */
export const BOOK_CURRENCY_MISSING = 'Set the workspace currency before this report or document is built: its amounts are kept in it.';
