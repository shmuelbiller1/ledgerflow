/** What narrowed each list during this visit (`useKeptState`). In memory only: never on the device, never on the server. */
export const keptLists = new Map<string, string | null>();

/** Somebody else signs in, or nobody is signed in any more: nothing typed before is left behind. */
export function forgetKeptLists(): void {
  keptLists.clear();
}
