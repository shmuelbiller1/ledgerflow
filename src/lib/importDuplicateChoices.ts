import { importWords } from '../locales/areas/import-words';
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
  if (res.updated && res.skipped.length) return importWords.t('importDuplicateChoices.importedUpdatedExisted', { created: res.created, noun, updated: res.updated, skipped: res.skipped.length });
  if (res.updated) return importWords.t('importDuplicateChoices.importedUpdated', { created: res.created, noun, updated: res.updated });
  return res.skipped.length ? importWords.t('importDuplicateChoices.importedExisted', { created: res.created, noun, skipped: res.skipped.length }) : importWords.t('importDuplicateChoices.imported', { created: res.created, noun });
}

export function undoDoneMessage(res: { removed: number; kept: readonly string[]; restored?: number; changedSince?: readonly string[] }): string {
  const changedSince = res.changedSince || [];
  const done = [
    res.removed === 1 ? importWords.t('importDuplicateChoices.removed1ImportedRecord') : importWords.t('importDuplicateChoices.removedImportedRecords', { removed: res.removed }),
    res.kept.length ? importWords.t('importDuplicateChoices.keptAlreadyUse', { count: res.kept.length, firstThree: firstThree(res.kept) }) : '',
    res.restored ? importWords.t('importDuplicateChoices.putBackUpdated', { restored: res.restored }) : '',
  ].filter(Boolean).join('; ');
  return changedSince.length ? `${done} ${importWords.t('importDuplicateChoices.changesMadeSinceKept', { firstThree: firstThree(changedSince) })}.` : `${done}.`;
}
