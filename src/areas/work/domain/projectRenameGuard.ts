import type { Transaction } from '../../../types';
import { shellWords } from '../../../locales/areas/shell-words';
/** Older imports can link by name. Renaming must not strand those observed references. */
export function assertProjectRenameSafe(oldName: string, transactions: Transaction[], incomplete: boolean) {
  if (incomplete) throw new Error(shellWords.t('projectRenameGuard.loadCompleteProjectHistoryBefore'));
  if (oldName && transactions.some(tx => tx.project === oldName || tx.lines?.some(line => line.project === oldName || line.dimensions?.project === oldName))) throw new Error(shellWords.t('projectRenameGuard.olderEntriesUseProjectName'));
}
