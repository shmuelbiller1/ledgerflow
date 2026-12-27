import { useRecordDetailsStore } from '../../stores/useRecordDetailsStore';
import { shellWords } from '../../locales/areas/shell-words';
import { useArea } from '../../locales/useArea';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import type { DetailTarget } from '../../lib/recordDetails';

/**
 * "Edit details" beside a related record (receipts, bank lines, party links and the tax-record reports).
 * D-62: its words are a row of the small `common` area, so these screens no longer download every report's strings just
 * for this button, and it lives apart from RecordDetailsLauncher, which the page shell loads.
 */
export function RelatedRecordEditButton({ target }: { target: DetailTarget }) {
  const t = useArea(shellWords);
  const role = useCurrentRole();
  if (role === 'viewer') return null;
  return <button type="button" onClick={() => useRecordDetailsStore.getState().show(target)} className="min-h-11 px-3 underline">{t('relatedRecordEditButton.editDetails')}</button>;
}
