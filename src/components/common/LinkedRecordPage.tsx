import type { ReactNode } from 'react';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { workspaceActor } from '../../lib/guestActor';
import { getIsoCurrency } from '../../lib/isoCurrencyReference';
import { formatMoneyCode } from '../../lib/moneyFormat';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';

// The screen shows only direct, non-sensitive scalar fields of the live record. Derived balances,
// related document state and actions are deliberately absent: the corresponding lists may be capped.
const records = {
  estimate: { collection: 'estimates', name: 'estimate', fields: [['Number', 'number'], ['Customer', 'customerName'], ['Date', 'date'], ['Expires', 'expiryDate'], ['Status', 'status']] },
  purchaseOrder: { collection: 'purchaseOrders', name: 'purchase order', fields: [['Number', 'poNumber'], ['Vendor', 'vendorName'], ['Issued', 'issueDate'], ['Expected', 'expectedDeliveryDate'], ['Status', 'status']] },
  payment: { collection: 'payments', name: 'payment', fields: [['Number', 'number'], ['Contact', 'contactName'], ['Date', 'date'], ['Direction', 'direction'], ['Method', 'method'], ['Status', 'status'], ['Reference', 'reference']] },
  creditNote: { collection: 'creditNotes', name: 'credit note', fields: [['Number', 'number'], ['Customer', 'customerName'], ['Date', 'date'], ['Status', 'status'], ['Reason', 'reason']] },
  vendorCredit: { collection: 'vendorCredits', name: 'vendor credit', fields: [['Number', 'number'], ['Vendor', 'vendorName'], ['Date', 'date'], ['Status', 'status'], ['Reason', 'reason']] },
  asset: { collection: 'fixedAssets', name: 'asset', fields: [['Name', 'name'], ['Tag', 'assetTag'], ['Purchased', 'purchaseDate'], ['Location', 'location'], ['Status', 'status']] },
  loan: { collection: 'loans', name: 'loan', fields: [['Lender', 'lender'], ['Reference', 'reference'], ['Start date', 'startDate']] },
  journalEntry: { collection: 'journalEntries', name: 'journal entry', fields: [['Description', 'description'], ['Date', 'date'], ['Reference', 'reference']] },
  period: { collection: 'periods', name: 'period', fields: [['Period', 'periodId'], ['Start', 'startDate'], ['End', 'endDate'], ['Recorded status', 'status']] },
  document: { collection: 'documents', name: 'document', fields: [['Name', 'name'], ['File type', 'mimeType'], ['Created', 'createdAt']] },
  reconciliation: { collection: 'reconciliations', name: 'reconciliation', fields: [['Statement date', 'statementDate'], ['Recorded status', 'status'], ['Created', 'createdAt']] },
  stockMove: { collection: 'stockMoves', name: 'stock move', fields: [['Item', 'itemName'], ['Date', 'date'], ['Kind', 'kind'], ['Purpose', 'purpose']] },
  budget: { collection: 'budgets', name: 'budget', fields: [['Target type', 'targetType'], ['Target', 'targetId'], ['Period', 'period']] },
  taxRate: { collection: 'taxRates', name: 'tax code', fields: [['Name', 'name'], ['Type', 'type'], ['Treatment', 'treatment'], ['Jurisdiction', 'jurisdiction'], ['Applies to', 'appliesTo']] },
} as const;
const amountFields: Record<keyof typeof records, ReadonlyArray<readonly [string, string]>> = {
  estimate: [], purchaseOrder: [['Recorded total', 'totalAmountCents']],
  payment: [['Recorded amount', 'amountCents']], creditNote: [['Recorded amount', 'amountCents']],
  vendorCredit: [['Recorded amount', 'amountCents']],
  asset: [], loan: [['Recorded principal', 'principalCents']],
  journalEntry: [], period: [], document: [], reconciliation: [], stockMove: [], budget: [], taxRate: [],
};
type SimpleType = keyof typeof records;
type SimpleRecord = { id: string; workspaceId?: string } & Record<string, unknown>;

/** Wrap a screen without mounting its lists and action dialogs while a direct record is open. */
export function LinkedRecordBoundary({ types, children }: { types: readonly SimpleType[]; children: ReactNode }) {
  const focus = useUIStore(s => s.focusRecord);
  return focus && types.includes(focus.type as SimpleType)
    ? <LinkedRecordPage type={focus.type as SimpleType} id={focus.id} /> : children;
}

function LinkedRecordPage({ type, id }: { type: SimpleType; id: string }) {
  const { collection, name, fields } = records[type];
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const actor = useAuthStore(s => workspaceActor(s)?.uid || '');
  const clear = useUIStore(s => s.clearFocusRecord);
  const direct = useScopedRecord<SimpleRecord>({ enabled: Boolean(id && workspaceId && actor), collection, id, workspaceId, sessionKey: actor });
  const record = direct.status === 'found' ? direct.record : undefined;
  const code = typeof record?.currency === 'string' ? record.currency.trim().toUpperCase() : '';
  const currency = getIsoCurrency(code);
  // Recognize the code, then format using the app's fixed storage exponent (which can differ from ISO).
  // Do not infer a book currency for old/malformed records.
  const canShowAmount = Boolean(currency && currency.minorUnitDigits !== null);
  return <section className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6" aria-label={`Linked ${name}`}>
    <button type="button" onClick={clear} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">Back to list</button>
    {(!workspaceId || !actor || direct.status === 'loading') && <p role="status">Loading the linked {name}…</p>}
    {direct.status === 'missing' && <p role="status">That {name} was not found in these books.</p>}
    {direct.status === 'error' && <div role="status">The linked {name} could not be checked. <button type="button" onClick={direct.retry} className="min-h-11 underline">Try again</button></div>}
    {record && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5" aria-current="true">
      <h1 className="text-2xl font-bold">Linked {name}</h1>
      <dl className="mt-4 space-y-2">{fields.map(([label, key]) => {
        const value = record[key];
        return typeof value === 'string' && value.trim() ? <div key={key}><dt className="text-sm text-[var(--muted)]">{label}</dt><dd className="whitespace-pre-wrap break-words"><bdi>{value}</bdi></dd></div> : null;
      })}{canShowAmount && amountFields[type].map(([label, key]) => {
        const value = record[key];
        return typeof value === 'number' && Number.isSafeInteger(value) ? <div key={key}><dt className="text-sm text-[var(--muted)]">{label}</dt><dd><bdi>{formatMoneyCode(value, code)}</bdi></dd></div> : null;
      })}</dl>
      {type === 'taxRate' && <p className="mt-4 text-sm text-[var(--muted)]">Rates may change over time or have multiple components. Return to the tax screen to review them.</p>}
      <p className="mt-4 text-sm text-[var(--muted)]">This is a read-only live record. Amounts are saved values and are omitted when their currency is missing or unrecognized. Related records, derived balances and actions are not shown here; return to the list to work with them.</p>
    </div>}
  </section>;
}

