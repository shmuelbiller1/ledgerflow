import { importCounts } from '../../../lib/importCounts';

/** J-14: the sentence before an import (counts from src/lib/importCounts.ts). */
const rowsWord = (n: number) => `${n} row${n === 1 ? '' : 's'}`;

export default function ImportCountsSummary(props: Parameters<typeof importCounts>[0] & { noun: string }) {
  const counts = importCounts(props);
  if (counts.fileRows === 0) return null;
  return (
    <p className="text-sm text-[var(--text)]" data-testid="import-counts">
      {rowsWord(counts.fileRows)} in the file: <strong>{counts.added}</strong> {props.noun} {counts.refused > 0 ? 'can be added once the refused rows are fixed' : 'will be added'}
      {counts.skipped !== null
        ? <>, <strong>{counts.skipped}</strong> skipped because {counts.skipped === 1 ? 'it is' : 'they are'} already here</>
        : null}
      , <strong className={counts.refused > 0 ? 'text-[var(--neg)]' : undefined}>{counts.refused}</strong> refused.
      {counts.refused > 0 && ' Refused rows are listed with their reason; nothing is imported until they are fixed.'}
      {!counts.checked && counts.refused === 0 && ' Rows already here are skipped; Check shows how many before you import.'}
    </p>
  );
}
