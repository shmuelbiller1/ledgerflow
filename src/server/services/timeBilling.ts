import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
import { TIME_KIND, type TimeEntry } from '../../areas/work/domain/timeEntries';

/** Raised when an invoice cannot come back because its time is on another one now. */
export class TimeOnAnotherInvoice extends Error {}

type Stored = Record<string, unknown> | undefined;
type Hours = Omit<TimeEntry, 'id'>;

const bills = (invoice: Stored) => Boolean(invoice) && !['void', 'cancelled'].includes(String(invoice?.status || ''));
const linesOf = (invoice: Stored) => (Array.isArray(invoice?.items) ? invoice.items as Array<{ metadata?: { timeEntryId?: unknown; minutes?: unknown } }> : []);
const timeOnLines = (invoice: Stored) => new Set(linesOf(invoice).map(line => line?.metadata?.timeEntryId).filter((id): id is string => typeof id === 'string'));

/** Whether the invoice's line for this time was made for this many minutes (a line from before that was kept says nothing). */
export function billsThisLong(invoice: Stored, entryId: string, minutes: number): boolean {
  const made = linesOf(invoice).find(line => line?.metadata?.timeEntryId === entryId)?.metadata?.minutes;
  return made === undefined || made === minutes;
}

/** A draft made from time that is sent now: the moment its time is billed. A copy of such an invoice is not one. */
const goesOut = (before: Stored, after: Stored) =>
  before?.status === 'draft' && bills(after) && after?.status !== 'draft' && (before.metadata as { fromTime?: unknown } | undefined)?.fromTime === true;

/**
 * V-06: time stays locked to an invoice only while that invoice bills it. An invoice voided or deleted gives its time
 * back as approved time, and so does a line taken off it; a voided invoice made live again takes its time again, the
 * time of the lines it has then, unless that was billed elsewhere, changed or deleted since (then it stays void). A line put back
 * on an invoice takes its time again too. A draft whose time was never marked (the step after making it failed, or
 * somebody else billed the same time) takes it when it is sent, or is not sent. Reads now, in the invoice's own transaction, and answers
 * the write to make with it.
 */
export async function timeFollowsInvoice(
  db: Firestore, t: FirestoreTransaction, input: { workspaceId: string; invoiceId: string; before: Stored; after: Stored },
): Promise<(() => void) | undefined> {
  const { workspaceId, invoiceId, before, after } = input;
  const was = bills(before), is = bills(after);
  if (!before || (!was && !is)) return undefined;
  const [had, has] = [was ? timeOnLines(before) : new Set<string>(), is ? timeOnLines(after) : new Set<string>()];
  const [gained, lost] = [[...has].filter(id => !had.has(id) || goesOut(before, after)), [...had].filter(id => !has.has(id))];

  const back = await Promise.all(gained.map(async id => {
    const ref = db.collection('documents').doc(id), entry = (await t.get(ref)).data() as Hours | undefined;
    return { ref, entry: entry?.workspaceId === workspaceId && entry.kind === TIME_KIND ? entry : undefined };
  }));
  for (const { ref, entry } of back) {
    if (entry?.invoiceId === invoiceId) continue;
    if (entry && goesOut(before, after) && (entry.invoiceId || entry.status !== 'approved' || !billsThisLong(after, ref.id, entry.minutes))) {
      throw new TimeOnAnotherInvoice(`The time of ${entry.date} on this draft was billed or changed since it was made. Take its line off, or make a new invoice from the time.`);
    }
    if (entry && (entry.invoiceId || (!was && (entry.status !== 'approved' || !billsThisLong(after, ref.id, entry.minutes))))) throw new TimeOnAnotherInvoice(`The time of ${entry.date} on this invoice was billed or changed since it was voided. Make a new invoice for what is left.`);
    if (!entry && !was) throw new TimeOnAnotherInvoice('Time on this invoice was deleted since it was voided. Make a new invoice for what is left.');
  }
  const taken = back.filter(({ entry }) => entry?.status === 'approved' && !entry.invoiceId);
  const own = was && (!is || lost.length) ? (await t.get(db.collection('documents')
    .where('workspaceId', '==', workspaceId).where('kind', '==', TIME_KIND).where('invoiceId', '==', invoiceId))).docs : [];
  const freed = own.filter(d => !is || lost.includes(d.id));
  if (!taken.length && !freed.length) return undefined;
  return () => {
    for (const { ref, entry } of taken) t.set(ref, { ...entry, status: 'invoiced', invoiceId });
    for (const d of freed) {
      const { invoiceId: _invoice, ...entry } = d.data() as Hours;
      t.set(d.ref, { ...entry, status: 'approved' });
    }
  };
}
