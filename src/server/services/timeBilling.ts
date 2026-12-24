import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
import { TIME_KIND, type TimeEntry } from '../../lib/timeEntries';

/** Raised when an invoice cannot come back because its time is on another one now. */
export class TimeOnAnotherInvoice extends Error {}

type Stored = Record<string, unknown> | undefined;
type Hours = Omit<TimeEntry, 'id'>;

const bills = (invoice: Stored) => Boolean(invoice) && !['void', 'cancelled'].includes(String(invoice?.status || ''));
const timeOnLines = (invoice: Stored) => new Set((Array.isArray(invoice?.items) ? invoice.items as Array<{ metadata?: { timeEntryId?: unknown } }> : [])
  .map(line => line?.metadata?.timeEntryId).filter((id): id is string => typeof id === 'string'));

/**
 * V-06: time stays locked to an invoice only while that invoice bills it. An invoice voided or deleted gives its time
 * back as approved time, and so does a line taken off it; a voided invoice made live again takes its time again, unless
 * another invoice has billed it since (then it stays void). Reads now, in the invoice's own transaction, and answers
 * the write to make with it.
 */
export async function timeFollowsInvoice(
  db: Firestore, t: FirestoreTransaction, input: { workspaceId: string; invoiceId: string; before: Stored; after: Stored },
): Promise<(() => void) | undefined> {
  const { workspaceId, invoiceId, before, after } = input;
  const was = bills(before), is = bills(after);
  if (!before || (!was && !is)) return undefined;
  const entriesWhere = async (field: 'invoiceId' | 'releasedFrom') => (await t.get(db.collection('documents')
    .where('workspaceId', '==', workspaceId).where('kind', '==', TIME_KIND).where(field, '==', invoiceId))).docs
    .map(d => ({ ref: d.ref, entry: d.data() as Hours & { releasedFrom?: string } }));

  if (!was) {
    const own = await entriesWhere('releasedFrom');
    const taken = own.find(({ entry }) => entry.invoiceId || entry.status !== 'approved');
    if (taken) throw new TimeOnAnotherInvoice(`The time of ${taken.entry.date} on this invoice was billed or changed since it was voided. Make a new invoice for what is left.`);
    return own.length ? () => own.forEach(({ ref, entry: { releasedFrom: _from, ...entry } }) => t.set(ref, { ...entry, status: 'invoiced', invoiceId })) : undefined;
  }
  const [had, has] = [timeOnLines(before), timeOnLines(after)];
  if (is && [...had].every(id => has.has(id))) return undefined;
  const freed = (await entriesWhere('invoiceId')).filter(({ ref }) => !is || (had.has(ref.id) && !has.has(ref.id)));
  if (!freed.length) return undefined;
  return () => freed.forEach(({ ref, entry: { invoiceId: _invoice, ...entry } }) => t.set(ref, { ...entry, status: 'approved', ...(!is && after ? { releasedFrom: invoiceId } : {}) }));
}
