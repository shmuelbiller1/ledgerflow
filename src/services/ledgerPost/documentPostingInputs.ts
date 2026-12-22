export const DOCUMENT_JOURNAL_INPUTS = [
  'amountCents', 'discountCents', 'items', 'splits', 'lines', 'retainageCents', 'selfAssessedTaxCents',
  'taxAmountCents', 'taxRate', 'taxCents', 'salesTaxCents', 'taxInclusive', 'taxVersion',
  'taxBreakdown', 'taxCodeId', 'taxTreatment', 'metadata.customTaxSource',
  'currency', 'exchangeRate', 'metadata.rateUsed', 'date', 'issueDate',
  'metadata.consignmentSettlement',
] as const;

export const NOT_DOCUMENT_JOURNAL_INPUTS: Record<string, string> = {
  number: 'description text only',
  customerName: 'description text only',
  vendorName: 'description text only',
  customerId: 'stamps the receivable line with the party; no amount or account changes, so the deferral still matches',
  vendorId: 'stamps the payable line with the party; no amount or account changes, so the deferral still matches',
  status: 'posting or un-posting is decided separately (un-posting a spread document is refused)',
  paidAt: 'dates the separate "marked as paid" cash entry, not the document journal',
  paymentDate: 'dates the separate "marked as paid" cash entry, not the document journal',
  amountPaidCents: 'payments are their own entries',
  settledByRecordsCents: 'payments are their own entries',
  depositCents: 'the deposit is its own entry against the receivable',
  revenueSchedule: 'the schedule itself',
  prepaidSchedule: 'the schedule itself',
  metadata: 'nested journal-affecting fields are listed explicitly above; other keys are bookkeeping',
  'metadata.cogsPending': 'a flag the posting writes back; cost of goods is its own entry',
  'metadata.convertedFromEstimateId': 'BF-08: decides only whether the invoice books its own cost of goods (delivery mode), a separate entry; the document journal is the same',
};

const pathValue = (record: Record<string, unknown>, path: string): unknown =>
  path.split('.').reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), record);

export const sendsField = (incoming: Record<string, unknown>, path: string) => path.split('.')[0] in incoming;

export function changedJournalInputs(incoming: Record<string, unknown>, existing: Record<string, unknown>, same: (a: unknown, b: unknown) => boolean): string[] {
  return DOCUMENT_JOURNAL_INPUTS.filter(path => sendsField(incoming, path) && !same(pathValue(incoming, path), pathValue(existing, path)));
}
