import type { DuplicateOutcome } from '../../../lib/importDuplicateChoices';
import type { ImportIssue, ImportKind } from '../../../lib/recordImport';
import { settingsImportWords } from '../../../locales/areas/settings-import';

/** What one import did, as the server answered it (Settings → Import data). */
export interface ImportResult extends DuplicateOutcome {
  batchId: string | null;
  /** every batch id when the file imported as several chunks, oldest first */
  batchIds?: string[];
  created: number;
  skipped: ImportIssue[];
  openingStockCents: number;
  dryRun: boolean;
  /** rows refused by any chunk's server check, with their file row numbers */
  errors?: ImportIssue[];
}

/** What each kind of list can hold, under its name. */
export const KIND_HELP: Record<ImportKind, string> = {
  get customers() { return settingsImportWords.t('importSettings.nameEmailPhoneAddressTax'); },
  get vendors() { return settingsImportWords.t('importSettings.nameEmailPhoneCategory1099'); },
  get items() { return settingsImportWords.t('importSettings.nameSkuPriceCostQuantity'); },
  get accounts() { return settingsImportWords.t('importSettings.nameCodeType'); },
};
