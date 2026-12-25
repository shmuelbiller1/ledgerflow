/** What narrowed each list during this visit (`useKeptState`). In memory only: never on the device, never on the server. */
export const keptLists = new Map<string, string | null>();

/** Somebody else signs in, or nobody is signed in any more: nothing typed before is left behind. */
export function forgetKeptLists(): void {
  keptLists.clear();
}

/** Whose statement the Statements report shows; a customer's or vendor's own page sets it before going there. */
export const STATEMENT_SIDE = 'report.statement.type';
export const STATEMENT_CONTACT = 'report.statement.contact';
