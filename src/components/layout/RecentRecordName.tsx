import { useScopedRecord } from '../../hooks/useScopedRecord';
import { workspaceActor } from '../../lib/guestActor';
import type { RecordRef, RecordType } from '../../lib/recordLinks';
import { useAuthStore } from '../../stores/useAuthStore';

// Read only individual records when the palette is visible, never start six full collections to
// name a handful of recents. Values are checked by the same scope/session boundary as record pages.
const names: Partial<Record<RecordType, { collection: string; fields: readonly string[]; prefix?: string }>> = {
  estimate: { collection: 'estimates', fields: ['number'], prefix: 'Estimate' },
  purchaseOrder: { collection: 'purchaseOrders', fields: ['poNumber'], prefix: 'Purchase order' },
  payment: { collection: 'payments', fields: ['number'], prefix: 'Payment' },
  creditNote: { collection: 'creditNotes', fields: ['number'], prefix: 'Credit note' },
  vendorCredit: { collection: 'vendorCredits', fields: ['number'], prefix: 'Vendor credit' },
  asset: { collection: 'fixedAssets', fields: ['name', 'assetTag'] },
  loan: { collection: 'loans', fields: ['lender', 'reference'] },
  journalEntry: { collection: 'journalEntries', fields: ['description'] },
  taxRate: { collection: 'taxRates', fields: ['name'], prefix: 'Tax code' },
  period: { collection: 'periods', fields: ['periodId'], prefix: 'Period' },
  document: { collection: 'documents', fields: ['name'] },
  reconciliation: { collection: 'reconciliations', fields: ['statementDate'], prefix: 'Reconciliation' },
  stockMove: { collection: 'stockMoves', fields: ['itemName'], prefix: 'Stock move' },
  budget: { collection: 'budgets', fields: ['period'], prefix: 'Budget' },
};
export function RecentRecordName({ record, fallback }: { record: RecordRef; fallback: string }) {
  const spec = names[record.type];
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const actor = useAuthStore(s => workspaceActor(s)?.uid || '');
  const direct = useScopedRecord<{ id: string; workspaceId?: string } & Record<string, unknown>>({
    enabled: Boolean(spec && workspaceId && actor), collection: spec?.collection || '', id: record.id, workspaceId, sessionKey: actor,
  });
  if (direct.status !== 'found' || !spec || !direct.record) return <>{fallback}</>;
  const value = spec.fields.map(field => direct.record?.[field]).find(value => typeof value === 'string' && value.trim());
  if (typeof value !== 'string') return <>{fallback}</>;
  const label = value.trim().slice(0, 120);
  return <>{spec.prefix ? `${spec.prefix} ${label}` : label}</>;
}
