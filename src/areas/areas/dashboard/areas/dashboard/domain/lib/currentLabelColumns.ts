/** EU-E9: the export columns of the workspace open now: one for each label, then one for each own field of an entry (OR-3). */
import type { Transaction } from '../types';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { customFieldColumns, customFieldCsvRow, storedCustomFields, type CustomFieldDef } from './customFields';
import { labelExportColumns } from './labelQueryFilter';

export function currentLabelColumns() {
  const books = useAuthStore.getState().getCurrentWorkspace();
  const labels = labelExportColumns(books?.dimensions || [], useLedgerStore.getState().dimensionNodes || []);
  const fields = (books?.customFields || []) as CustomFieldDef[];
  return {
    headers: [...labels.headers, ...customFieldColumns(fields, 'journal').map(field => field.label)],
    cells: (tx: Transaction) => [...labels.cells(tx), ...customFieldCsvRow(fields, 'journal', storedCustomFields(tx))],
  };
}
