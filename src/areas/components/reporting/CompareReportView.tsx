import PivotSheet from '../ledger/PivotSheet';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useReportText } from './useReportText';
import { CappedCollectionsNote } from '../common/LoadedEntriesOnlyNote';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { LoadingState } from '../ui/LoadingState';

/** EU-E8: Reports → Compare — the pivot over the workspace's entries, with saved layouts. */
export default function CompareReportView() {
  const reportText = useReportText();
  const transactions = useLedgerStore(s => s.transactions);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const { loading } = useLedgerCollections('transactions', 'accounts');
  const capped = (['transactions', 'accounts'] as const).filter(key => isCollectionCapped(truncated, key));
  return <section className="space-y-3">
    {loading
      ? <LoadingState label={reportText('r.loading', 'Loading…')} rows={3} />
      : <>
    <CappedCollectionsNote testId="compare-report-capped" keys={capped} what={reportText('r.this-comparison', 'this comparison')} />
    {!transactions?.length
      ? <p data-report-empty-state className="p-6 text-sm text-[var(--muted)]">{capped.length
          ? reportText('r.no-loaded-entries-comparison-incomplete', 'No entries are in the loaded preview. This comparison may be incomplete; retry the capped lists before treating it as empty.')
          : reportText('r.no-posted-entries-yet-record-or-import-some-then', 'No posted entries yet. Record or import some, then choose two labels to compare.')}</p>
      : <PivotSheet transactions={transactions} />}
    </>}
  </section>;
}
