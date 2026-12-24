import { useMemo } from 'react';
import { FileText } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCollection } from '../../hooks/useCollection';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency } from '../../lib/utils';
import type { RecordRef, RecordType } from '../../lib/recordLinks';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

/** A record people call by its number: an invoice, a bill, an order, a payment, a credit. */
export interface NumberedRecord { type: RecordType; id: string; number: string; kind: string; who?: string; amountCents?: number; currency?: string }

type Numbered = { id: string; number?: string; poNumber?: string; customerName?: string; vendorName?: string; contactName?: string; amountCents?: number; totalAmountCents?: number; currency?: string };

// an order keeps its total under another name than a document does
const amountOf = (row: Numbered, type: RecordType) => (type === 'purchaseOrder' ? row.totalAmountCents : row.amountCents);

const asRecords = (rows: readonly Numbered[] | undefined, type: RecordType, kind: string): NumberedRecord[] => (rows || []).flatMap(row => {
  const number = String(row.number || row.poNumber || '').trim();
  return number ? [{ type, id: row.id, number, kind, who: row.customerName || row.vendorName || row.contactName, amountCents: amountOf(row, type), currency: row.currency }] : [];
});

export function useNumberedRecords(): NumberedRecord[] {
  const t = useArea(layoutWords);
  // orders are not one of the shared collections: read once, not watched
  const { data: purchaseOrders } = useCollection<Numbered>('purchaseOrders', { live: false, limit: 500, orderByField: 'createdAt', orderDirection: 'desc' });
  // the palette is mounted only while it is open, so these are read the first time someone searches
  useLedgerCollections('invoices', 'bills', 'estimates', 'payments', 'creditNotes', 'vendorCredits');
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const estimates = useLedgerStore(s => s.estimates);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  return useMemo(() => [
    ...asRecords(invoices as Numbered[], 'invoice', t('quickCreateMenu.invoice')),
    ...asRecords(bills as Numbered[], 'bill', t('quickCreateMenu.bill')),
    ...asRecords(purchaseOrders, 'purchaseOrder', t('recentRecordName.purchaseOrder')),
    ...asRecords(estimates as Numbered[], 'estimate', t('recentRecordName.estimate')),
    ...asRecords(payments as Numbered[], 'payment', t('recentRecordName.payment')),
    ...asRecords(creditNotes as Numbered[], 'creditNote', t('recentRecordName.creditNote')),
    ...asRecords(vendorCredits as Numbered[], 'vendorCredit', t('recentRecordName.vendorCredit')),
  ], [invoices, bills, purchaseOrders, estimates, payments, creditNotes, vendorCredits, t]);
}

const plain = (text: string) => text.trim().replace(/^#\s*/, '').toLowerCase();

/** The records whose number is exactly what was typed. */
export function exactDocumentMatches(records: readonly NumberedRecord[], query: string): NumberedRecord[] {
  const typed = plain(query);
  if (typed.length < 2) return [];
  return records.filter(record => plain(record.number) === typed).slice(0, 5);
}

export function numberedResult(record: NumberedRecord, booksCurrency: string) {
  const ref: RecordRef = { type: record.type, id: record.id };
  return {
    id: `exact-${record.type}-${record.id}`,
    type: 'data',
    label: `${record.kind} ${record.number}${record.amountCents === undefined ? '' : ` - ${formatCurrency(record.amountCents, record.currency || booksCurrency)}`}`,
    category: layoutWords.t('paletteDocuments.exactMatch', { who: record.who || record.kind }),
    record: ref,
    icon: <FileText aria-hidden="true" size={16} className="text-[var(--brass-text)] shrink-0" />,
  };
}
