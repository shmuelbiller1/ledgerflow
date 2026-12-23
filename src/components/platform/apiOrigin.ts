/**
 * The web address the API examples show: the site the person has open, so a copied example reaches these books.
 * A fixed address would send the reader's API key to whoever owns that domain.
 */
export const apiOrigin = (): string => (typeof window === 'undefined' ? '' : window.location.origin);
