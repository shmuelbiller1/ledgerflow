import { useScopedRecord } from '../../hooks/useScopedRecord';
import { workspaceActor } from '../../lib/guestActor';
import type { RecordRef, RecordType } from '../../lib/recordLinks';
import { useAuthStore } from '../../stores/useAuthStore';
import { layoutWords } from '../../locales/areas/layout';

// Read only individual records when the palette is visible, never start six full collections to
// name a handful of recents. Values are checked by the same scope/session boundary as record pages.
const names: Partial<Record<RecordType, { collection: string; fields: readonly string[]; prefix?: string }>> = {
  estimate: { collection: 'estimates', fields: ['number'], get prefix() { return layoutWords.t('recentRecordName.estimate'); } },
  purchaseOrder: { collection: 'purchaseOrders', fields: ['poNumber'], get prefix() { return layoutWords.t('recentRecordName.purchaseOrder'); } },
  payment: { collection: 'payments', fields: ['number'], get prefix() { return layoutWords.t('recentRecordName.payment'); } },
  creditNote: { collection: 'creditNotes', fields: ['number'], get prefix() { return layoutWords.t('recentRecordName.creditNote'); } },
  vendorCredit: { collection: 'vendorCredits', fields: ['number'], get prefix() { return layoutWords.t('recentRecordName.vendorCredit'); } },
  asset: { collection: 'fixedAssets', fields: ['name', 'assetTag'] },
  loan: { collection: 'loans', fields: ['lender', 'reference'] },
  journalEntry: { collection: 'journalEntries', fields: ['description'] },
  taxRate: { collection: 'taxRates', fields: ['name'], get prefix() { return layoutWords.t('recentRecordName.taxCode'); } },
  period: { collection: 'periods', fields: ['periodId'], get prefix() { return layoutWords.t('recentRecordName.period'); } },
  document: { collection: 'documents', fields: ['name'] },
  reconciliation: { collection: 'reconciliations', fields: ['statementDate'], get prefix() { return layoutWords.t('recentRecordName.reconciliation'); } },
  stockMove: { collection: 'stockMoves', fields: ['itemName'], get prefix() { return layoutWords.t('recentRecordName.stockMove'); } },
  budget: { collection: 'budgets', fields: ['period'], get prefix() { return layoutWords.t('recentRecordName.budget'); } },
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
