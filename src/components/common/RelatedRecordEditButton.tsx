import { useUIStore } from '../../stores/useUIStore';
import { useRecordDetailsStore } from '../../stores/useRecordDetailsStore';
import type { DetailTarget } from '../../lib/recordDetails';

/** Same words as the report table's `r.edit-details`. */
const LABEL = { en: 'Edit details', he: 'עריכת פרטים' } as const;

/**
 * "Edit details" beside a related record (receipts, bank lines, party links and the tax-record reports).
 * D-62: it carries its own two words, so these screens no longer download every report's strings just
 * for this button, and it lives apart from RecordDetailsLauncher, which the page shell loads.
 */
export function RelatedRecordEditButton({ target }: { target: DetailTarget }) {
  const language = useUIStore(state => state.language);
  return <button type="button" onClick={() => useRecordDetailsStore.getState().show(target)} className="min-h-11 px-3 underline">{language === 'he' ? LABEL.he : LABEL.en}</button>;
}
