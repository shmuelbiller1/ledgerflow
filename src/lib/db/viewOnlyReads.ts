/**
 * #1029: a view-only member may not read full vendor rows (bank account numbers). The database gives them the same
 * vendors in `vendorDirectory`, with the number reduced to its last four characters. Every browser read goes through
 * `readForRole`, so no screen has to know.
 */
const VIEW_ONLY_TABLE: Readonly<Record<string, string>> = { vendors: 'vendorDirectory' };

let viewOnly: () => boolean = () => false;
/** Set by src/hooks/useCurrentRole.ts: whether the signed-in person can only view the open workspace. */
export function registerViewOnly(check: () => boolean): void { viewOnly = check; }

interface Answer { data: unknown; error: { code?: string; message?: string } | null }

/** Ask the table this person may read. Before the migration is applied there is only the table itself, so ask that. */
export async function readForRole<T extends Answer>(table: string, ask: (source: string) => PromiseLike<T>): Promise<T> {
  const source = (viewOnly() && VIEW_ONLY_TABLE[table]) || table;
  const answer = await ask(source);
  const missing = source !== table && (answer.error?.code === 'PGRST205' || answer.error?.code === '42P01');
  return missing ? ask(table) : answer;
}
