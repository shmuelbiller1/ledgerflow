import type { ReactNode } from 'react';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { workspaceActor } from '../../lib/guestActor';
import { getIsoCurrency } from '../../lib/isoCurrencyReference';
import { formatMoneyCode } from '../../lib/moneyFormat';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useScreenText } from '../../lib/i18n/screenText';
import { LINKED_RECORD_TEXT } from '../../lib/i18n/screens/linkedRecordText';
import { commonWords } from '../../locales/areas/common';

// The screen shows only direct, non-sensitive scalar fields of the live record. Derived balances,
// related document state and actions are deliberately absent: the corresponding lists may be capped.
const records = {
  estimate: { collection: 'estimates', get fields() { return [[commonWords.t('linkedRecordPage.number'), 'number'], [commonWords.t('linkedRecordPage.customer'), 'customerName'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.expires'), 'expiryDate'], [commonWords.t('linkedRecordPage.status'), 'status']]; } },
  purchaseOrder: { collection: 'purchaseOrders', get fields() { return [[commonWords.t('linkedRecordPage.number'), 'poNumber'], [commonWords.t('linkedRecordPage.vendor'), 'vendorName'], [commonWords.t('linkedRecordPage.issued'), 'issueDate'], [commonWords.t('linkedRecordPage.expected'), 'expectedDeliveryDate'], [commonWords.t('linkedRecordPage.status'), 'status']]; } },
  payment: { collection: 'payments', get fields() { return [[commonWords.t('linkedRecordPage.number'), 'number'], [commonWords.t('linkedRecordPage.contact'), 'contactName'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.direction'), 'direction'], [commonWords.t('linkedRecordPage.method'), 'method'], [commonWords.t('linkedRecordPage.status'), 'status'], [commonWords.t('linkedRecordPage.reference'), 'reference']]; } },
  creditNote: { collection: 'creditNotes', get fields() { return [[commonWords.t('linkedRecordPage.number'), 'number'], [commonWords.t('linkedRecordPage.customer'), 'customerName'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.status'), 'status'], [commonWords.t('linkedRecordPage.reason'), 'reason']]; } },
  vendorCredit: { collection: 'vendorCredits', get fields() { return [[commonWords.t('linkedRecordPage.number'), 'number'], [commonWords.t('linkedRecordPage.vendor'), 'vendorName'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.status'), 'status'], [commonWords.t('linkedRecordPage.reason'), 'reason']]; } },
  asset: { collection: 'fixedAssets', get fields() { return [[commonWords.t('linkedRecordPage.name'), 'name'], [commonWords.t('linkedRecordPage.tag'), 'assetTag'], [commonWords.t('linkedRecordPage.purchased'), 'purchaseDate'], [commonWords.t('linkedRecordPage.location'), 'location'], [commonWords.t('linkedRecordPage.status'), 'status']]; } },
  loan: { collection: 'loans', get fields() { return [[commonWords.t('linkedRecordPage.lender'), 'lender'], [commonWords.t('linkedRecordPage.reference'), 'reference'], [commonWords.t('linkedRecordPage.startDate'), 'startDate']]; } },
  journalEntry: { collection: 'journalEntries', get fields() { return [[commonWords.t('documentLineEditor.description'), 'description'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.reference'), 'reference']]; } },
  period: { collection: 'periods', get fields() { return [[commonWords.t('linkedRecordPage.period'), 'periodId'], [commonWords.t('linkedRecordPage.start'), 'startDate'], [commonWords.t('linkedRecordPage.end'), 'endDate'], [commonWords.t('linkedRecordPage.recordedStatus'), 'status']]; } },
  document: { collection: 'documents', get fields() { return [[commonWords.t('linkedRecordPage.name'), 'name'], [commonWords.t('linkedRecordPage.fileType'), 'mimeType'], [commonWords.t('linkedRecordPage.created'), 'createdAt']]; } },
  reconciliation: { collection: 'reconciliations', get fields() { return [[commonWords.t('linkedRecordPage.statementDate'), 'statementDate'], [commonWords.t('linkedRecordPage.recordedStatus'), 'status'], [commonWords.t('linkedRecordPage.created'), 'createdAt']]; } },
  stockMove: { collection: 'stockMoves', get fields() { return [[commonWords.t('linkedRecordPage.item'), 'itemName'], [commonWords.t('linkedRecordPage.date'), 'date'], [commonWords.t('linkedRecordPage.kind'), 'kind'], [commonWords.t('linkedRecordPage.purpose'), 'purpose']]; } },
  budget: { collection: 'budgets', get fields() { return [[commonWords.t('linkedRecordPage.targetType'), 'targetType'], [commonWords.t('linkedRecordPage.target'), 'targetId'], [commonWords.t('linkedRecordPage.period'), 'period']]; } },
  taxRate: { collection: 'taxRates', get fields() { return [[commonWords.t('linkedRecordPage.name'), 'name'], [commonWords.t('linkedRecordPage.type'), 'type'], [commonWords.t('linkedRecordPage.treatment'), 'treatment'], [commonWords.t('linkedRecordPage.jurisdiction'), 'jurisdiction'], [commonWords.t('linkedRecordPage.applies'), 'appliesTo']]; } },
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
  const linkedText = useScreenText(LINKED_RECORD_TEXT);
  const { collection, fields } = records[type];
  const typeName: Record<SimpleType, string> = {
    estimate: linkedText('linked.type.estimate', 'estimate'),
    purchaseOrder: linkedText('linked.type.purchaseOrder', 'purchase order'),
    payment: linkedText('linked.type.payment', 'payment'),
    creditNote: linkedText('linked.type.creditNote', 'credit note'),
    vendorCredit: linkedText('linked.type.vendorCredit', 'vendor credit'),
    asset: linkedText('linked.type.asset', 'asset'),
    loan: linkedText('linked.type.loan', 'loan'),
    journalEntry: linkedText('linked.type.journalEntry', 'journal entry'),
    period: linkedText('linked.type.period', 'period'),
    document: linkedText('linked.type.document', 'document'),
    reconciliation: linkedText('linked.type.reconciliation', 'reconciliation'),
    stockMove: linkedText('linked.type.stockMove', 'stock move'),
    budget: linkedText('linked.type.budget', 'budget'),
    taxRate: linkedText('linked.type.taxRate', 'tax code'),
  };
  const fieldLabel: Record<string, string> = {
    'Number': linkedText('linked.field.Number', 'Number'),
    'Customer': linkedText('linked.field.Customer', 'Customer'),
    'Date': linkedText('linked.field.Date', 'Date'),
    'Expires': linkedText('linked.field.Expires', 'Expires'),
    'Status': linkedText('linked.field.Status', 'Status'),
    'Vendor': linkedText('linked.field.Vendor', 'Vendor'),
    'Issued': linkedText('linked.field.Issued', 'Issued'),
    'Expected': linkedText('linked.field.Expected', 'Expected'),
    'Contact': linkedText('linked.field.Contact', 'Contact'),
    'Direction': linkedText('linked.field.Direction', 'Direction'),
    'Method': linkedText('linked.field.Method', 'Method'),
    'Reference': linkedText('linked.field.Reference', 'Reference'),
    'Reason': linkedText('linked.field.Reason', 'Reason'),
    'Name': linkedText('linked.field.Name', 'Name'),
    'Tag': linkedText('linked.field.Tag', 'Tag'),
    'Purchased': linkedText('linked.field.Purchased', 'Purchased'),
    'Location': linkedText('linked.field.Location', 'Location'),
    'Lender': linkedText('linked.field.Lender', 'Lender'),
    'Start date': linkedText('linked.field.StartDate', 'Start date'),
    'Description': linkedText('linked.field.Description', 'Description'),
    'Period': linkedText('linked.field.Period', 'Period'),
    'Start': linkedText('linked.field.Start', 'Start'),
    'End': linkedText('linked.field.End', 'End'),
    'Recorded status': linkedText('linked.field.RecordedStatus', 'Recorded status'),
    'File type': linkedText('linked.field.FileType', 'File type'),
    'Created': linkedText('linked.field.Created', 'Created'),
    'Statement date': linkedText('linked.field.StatementDate', 'Statement date'),
    'Item': linkedText('linked.field.Item', 'Item'),
    'Kind': linkedText('linked.field.Kind', 'Kind'),
    'Purpose': linkedText('linked.field.Purpose', 'Purpose'),
    'Target type': linkedText('linked.field.TargetType', 'Target type'),
    'Target': linkedText('linked.field.Target', 'Target'),
    'Type': linkedText('linked.field.Type', 'Type'),
    'Treatment': linkedText('linked.field.Treatment', 'Treatment'),
    'Jurisdiction': linkedText('linked.field.Jurisdiction', 'Jurisdiction'),
    'Applies to': linkedText('linked.field.AppliesTo', 'Applies to'),
    'Recorded total': linkedText('linked.field.RecordedTotal', 'Recorded total'),
    'Recorded amount': linkedText('linked.field.RecordedAmount', 'Recorded amount'),
    'Recorded principal': linkedText('linked.field.RecordedPrincipal', 'Recorded principal'),
  };
  const name = typeName[type];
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
  return <section className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6" aria-label={linkedText('linked.region', 'Linked {name}', { name: name })}>
    <button type="button" onClick={clear} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">{linkedText('linked.back', 'Back to list')}</button>
    {(!workspaceId || !actor || direct.status === 'loading') && <p role="status">{linkedText('linked.loading', 'Loading the linked {name}…', { name: name })}</p>}
    {direct.status === 'missing' && <p role="status">{linkedText('linked.missing', 'That {name} was not found in these books.', { name: name })}</p>}
    {direct.status === 'error' && <div role="status">{linkedText('linked.error', 'The linked {name} could not be checked.', { name: name })} <button type="button" onClick={direct.retry} className="min-h-11 underline">{linkedText('linked.retry', 'Try again')}</button></div>}
    {record && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5" aria-current="true">
      <h1 className="text-2xl font-bold">{linkedText('linked.region', 'Linked {name}', { name: name })}</h1>
      <dl className="mt-4 space-y-2">{fields.map(([label, key]) => {
        const value = record[key];
        return typeof value === 'string' && value.trim() ? <div key={key}><dt className="text-sm text-[var(--muted)]">{fieldLabel[label] ?? label}</dt><dd className="whitespace-pre-wrap break-words"><bdi>{value}</bdi></dd></div> : null;
      })}{canShowAmount && amountFields[type].map(([label, key]) => {
        const value = record[key];
        return typeof value === 'number' && Number.isSafeInteger(value) ? <div key={key}><dt className="text-sm text-[var(--muted)]">{fieldLabel[label] ?? label}</dt><dd><bdi>{formatMoneyCode(value, code)}</bdi></dd></div> : null;
      })}</dl>
      {type === 'taxRate' && <p className="mt-4 text-sm text-[var(--muted)]">{linkedText('linked.taxNote', 'Rates may change over time or have multiple components. Return to the tax screen to review them.')}</p>}
      <p className="mt-4 text-sm text-[var(--muted)]">{linkedText('linked.readOnly', 'This is a read-only live record. Amounts are saved values and are omitted when their currency is missing or unrecognized. Related records, derived balances and actions are not shown here; return to the list to work with them.')}</p>
    </div>}
  </section>;
}

