/**
 * What a new invoice or bill copied from an older one leaves behind: everything that happened to the old one. A repeating
 * invoice or bill, "duplicate" and "record the expected bill" all copy through here, so a field added for something that
 * happens to a document has one place to be named. A copy that kept these said it was paid, spread over months, approved
 * or already seen by the customer before anybody had touched it.
 */
export const HAPPENED_TO_THE_ORIGINAL = [
  // whose record it is, and when it was made
  'id', 'uid', 'workspaceId', 'number', 'status', 'date', 'issueDate', 'dueDate', 'createdAt', 'updatedAt', 'openedAs', 'recurrenceOccurrenceKey',
  // paid, settled, written off
  'amountPaidCents', 'settledByRecordsCents', 'settledByRecordsBaseCents', 'depositCents', 'paymentDate', 'paidAt', 'writtenOffCents', 'paidExcludesWriteOff', 'writtenOffBaseCents', 'writeOffTransactionId', 'writeOffReason', 'writtenOffAt', 'writeOffReversalTransactionId',
  // its entries in the books
  'posted', 'isLocked', 'lockedAt', 'reversalEventId', 'revenueSchedule', 'prepaidSchedule',
  // signed off, sent and seen
  'approval', 'paymentToken', 'viewedAt', 'lastViewedAt', 'viewCount',
  // the supplier's own paper, and notes the program keeps on one document
  'receiptUrl', 'metadata',
  // the day's rate was that day's
  'exchangeRate',
] as const;
type Left = (typeof HAPPENED_TO_THE_ORIGINAL)[number];
const LEFT = new Set<string>(HAPPENED_TO_THE_ORIGINAL);

/** The hours a line bills are billed once, by the original: the copy keeps its words and its price. */
function withoutHours(line: unknown): unknown {
  const metadata = (line as { metadata?: Record<string, unknown> } | null)?.metadata;
  if (!metadata || typeof metadata !== 'object' || !('timeEntryId' in metadata)) return line;
  const { timeEntryId: _hours, minutes: _minutes, ...kept } = metadata;
  return { ...(line as object), metadata: kept };
}

export function freshCopy<T extends object>(document: T): Omit<T, Left> {
  return Object.fromEntries(Object.entries(document).filter(([field]) => !LEFT.has(field))
    .map(([field, value]) => [field, field === 'items' && Array.isArray(value) ? value.map(withoutHours) : value])) as Omit<T, Left>;
}
