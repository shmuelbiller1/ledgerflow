/**
 * DR-02 (audit #1002, review #1062): what an invoice's or bill's own journal is built from. While a
 * revenue or prepaid schedule is active, its deferral entry was sized from that journal, so a change to
 * any of these would rebuild the journal and leave the schedule deferring the old amount.
 *
 * This list is not kept by hand alone: src/tests/document-posting-inputs-guard.test.ts reads every field
 * the posting builders (invoicePosting, billPosting, documentMath, taxLineStamp) use and fails when one is
 * neither here nor in NOT_DOCUMENT_JOURNAL_INPUTS with its reason. A dotted name is a nested field.
 */
export const DOCUMENT_JOURNAL_INPUTS = [
  // amounts and how they are split
  'amountCents', 'discountCents', 'items', 'splits', 'lines', 'retainageCents', 'selfAssessedTaxCents',
  // tax
  'taxAmountCents', 'taxRate', 'taxCents', 'salesTaxCents', 'taxInclusive', 'pricesIncludeTax', 'taxVersion',
  'taxBreakdown', 'taxCodeId', 'taxTreatment', 'metadata.customTaxSource',
  // currency, conversion and date
  'currency', 'exchangeRate', 'metadata.rateUsed', 'date', 'issueDate',
  // Changes accrual clearing, variance and payable lines, not just descriptive metadata.
  'metadata.consignmentSettlement',
] as const;

/** Fields the builders read that do not change the document's own journal, and why. */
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
  writtenOffCents: 'the write-off is its own entry (badDebtService), like a payment',
  settledByRecordsCents: 'payments are their own entries',
  paidExcludesWriteOff: 'a storage-shape marker for the paid/written-off split (TB-21); payments and the write-off are their own entries',
  writtenOffBaseCents: 'what the write-off cleared in the books currency, for balances; the write-off entry is badDebtService own',
  depositCents: 'the deposit is its own entry against the receivable',
  revenueSchedule: 'the schedule itself',
  prepaidSchedule: 'the schedule itself',
  metadata: 'nested journal-affecting fields are listed explicitly above; other keys are bookkeeping',
  'metadata.cogsPending': 'a flag the posting writes back; cost of goods is its own entry',
  'metadata.convertedFromEstimateId': 'BF-08: decides only whether the invoice books its own cost of goods (delivery mode), a separate entry; the document journal is the same',
};

const pathValue = (record: Record<string, unknown>, path: string): unknown =>
  path.split('.').reduce<unknown>((v, key) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), record);

/** Whether an update sends the field (a nested one counts when its parent is sent). */
export const sendsField = (incoming: Record<string, unknown>, path: string) => path.split('.')[0] in incoming;

/** The journal inputs an update would change, compared with `same` (by value, not key order). */
export function changedJournalInputs(incoming: Record<string, unknown>, existing: Record<string, unknown>, same: (a: unknown, b: unknown) => boolean): string[] {
  return DOCUMENT_JOURNAL_INPUTS.filter(path => sendsField(incoming, path) && !same(pathValue(incoming, path), pathValue(existing, path)));
}
