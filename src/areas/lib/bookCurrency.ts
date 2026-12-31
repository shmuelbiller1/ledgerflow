import { UNNAMED_BOOKS_CURRENCY } from './currencyMinorUnits';

/**
 * The books' currency (CUR-1b), as the workspace stores it, or `undefined` for a workspace that
 * never set one. A money report or a document cannot be built without knowing what its amounts are
 * in, and a dollar is the one answer that is never a safe guess: callers either refuse or say so.
 */
export function bookCurrencyFrom(workspace: { currency?: unknown } | undefined | null): string | undefined {
  const code = workspace?.currency;
  return typeof code === 'string' && code.trim() ? code.trim().toUpperCase() : undefined;
}

/** The books' currency where nothing may be refused: books from before a currency was asked for are in the one default. */
export function booksCurrency(workspace: { currency?: unknown } | undefined | null): string {
  return bookCurrencyFrom(workspace) ?? UNNAMED_BOOKS_CURRENCY;
}

/** The currency a document's amounts are in: its own, or its books' when it names none. */
export function documentCurrency(document: { currency?: unknown } | undefined | null, workspace: { currency?: unknown } | undefined | null): string {
  return bookCurrencyFrom(document) ?? booksCurrency(workspace);
}

/** The same, for the places that must refuse: the message names what the person has to set. */
export const BOOK_CURRENCY_MISSING = 'Set the workspace currency before this report or document is built: its amounts are kept in it.';

/**
 * The refusal as an error a route can recognise: a book with no currency cannot answer in money, which
 * is a state the caller must fix, not a server fault. Routes map it to 409 instead of a 500.
 */
export class BookCurrencyMissingError extends Error {
  readonly status = 409;
  constructor(readonly detail = BOOK_CURRENCY_MISSING) {
    super(detail);
    this.name = 'BookCurrencyMissingError';
  }
}

/** Whether a thrown value is this refusal, whatever module instance raised it. */
export function isBookCurrencyMissing(error: unknown): error is BookCurrencyMissingError {
  return error instanceof BookCurrencyMissingError
    || (error instanceof Error && error.name === 'BookCurrencyMissingError');
}

/** The books' currency, or the 409 refusal. Every money path that must stop goes through this. */
export function requireBookCurrency(workspace: { currency?: unknown } | undefined | null, detail?: string): string {
  const code = bookCurrencyFrom(workspace);
  if (!code) throw new BookCurrencyMissingError(detail);
  return code;
}
