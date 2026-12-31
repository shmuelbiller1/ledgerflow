import { importCounts } from '../../../lib/importCounts';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

/** J-14: the sentence before an import (counts from src/lib/importCounts.ts). */
const rowsWord = (n: number) => n === 1 ? settingsImportWords.t('importCountsSummary.1Row') : settingsImportWords.t('importCountsSummary.rows', { n });

export default function ImportCountsSummary(props: Parameters<typeof importCounts>[0] & { noun: string }) {
  const t = useArea(settingsImportWords);
  const counts = importCounts(props);
  if (counts.fileRows === 0) return null;
  return (
    <p className="text-sm text-[var(--text)]" data-testid="import-counts">
      {counts.refused > 0 ? fillNodes(t('importCountsSummary.fileCanBeAddedOnce'), { rowsWord: rowsWord(counts.fileRows), added: <strong>{counts.added}</strong>, noun: props.noun }) : fillNodes(t('importCountsSummary.fileWillBeAdded'), { rowsWord: rowsWord(counts.fileRows), added: <strong>{counts.added}</strong>, noun: props.noun })}
      {counts.skipped !== null
        ? <>{counts.skipped === 1 ? t('importCountsSummary.1SkippedBecauseAlreadyHere') : fillNodes(t('importCountsSummary.skippedBecauseTheyAlreadyHere'), { skipped: <strong>{counts.skipped}</strong> })}</>
        : null}
      {fillNodes(t('importCountsSummary.refused'), { refused: <strong className={counts.refused > 0 ? 'text-[var(--neg)]' : undefined}>{counts.refused}</strong> })}{counts.refused > 0 ? ` ${t('importCountsSummary.refusedRowsListedTheirReason')}` : ''}{!counts.checked && counts.refused === 0 ? ` ${t('importCountsSummary.rowsAlreadyHereSkippedCheck')}` : ''}
    </p>
  );
}
