/**
 * J-3: the pieces of the contact import's "already there" choices that are not the screen itself:
 * which choices are sent to the server, and the sentences shown when an import or its undo finishes.
 * The server (`recordImportService.ts`) skips every match it is not told otherwise about, so only the
 * rows changed away from Skip are sent.
 */
export type DuplicateChoice = 'skip' | 'update' | 'create';

export interface ImportMatch {
  row: number;
  label: string;
  existing: Array<{ id: string; name: string }>;
  on: Array<'name' | 'email' | 'taxId'>;
  choice: DuplicateChoice;
}

/** What the import response adds for customers and vendors: rows it updated, and every row found already there. */
export interface DuplicateOutcome {
  updated?: number;
  matches?: ImportMatch[];
}

/** The `duplicates` field of the import request, or undefined when nothing but Skip was chosen. */
export function duplicatesToSend(kind: string, choices: Readonly<Record<number, DuplicateChoice>>): Record<string, DuplicateChoice> | undefined {
  if (kind !== 'customers' && kind !== 'vendors') return undefined;
  const chosen = Object.entries(choices).filter(([, choice]) => choice !== 'skip');
  return chosen.length > 0 ? Object.fromEntries(chosen) : undefined;
}

const firstThree = (names: readonly string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;

export function importDoneMessage(res: { created: number; updated?: number; skipped: readonly unknown[] }, noun: string): string {
  return `Imported ${res.created} ${noun}${res.updated ? `, updated ${res.updated}` : ''}${res.skipped.length ? ` (${res.skipped.length} already existed)` : ''}.`;
}

export function undoDoneMessage(res: { removed: number; kept: readonly string[]; restored?: number; changedSince?: readonly string[] }): string {
  const changedSince = res.changedSince || [];
  return `Removed ${res.removed} imported record${res.removed === 1 ? '' : 's'}`
    + (res.kept.length ? `; kept ${res.kept.length} already in use (${firstThree(res.kept)})` : '')
    + (res.restored ? `; put back ${res.restored} updated` : '')
    + (changedSince.length ? ` (changes made since kept on ${firstThree(changedSince)})` : '')
    + '.';
}
