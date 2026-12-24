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
 * back as approved time, and so does a line taken off it; a voided invoice made live again takes its time again, the
 * time of the lines it has then, unless that was billed elsewhere, changed or deleted since (then it stays void). A line put back
 * on an invoice takes its time again too. Reads now, in the invoice's own transaction, and answers
 * the write to make with it.
 */
export async function timeFollowsInvoice(
  db: Firestore, t: FirestoreTransaction, input: { workspaceId: string; invoiceId: string; before: Stored; after: Stored },
): Promise<(() => void) | undefined> {
  const { workspaceId, invoiceId, before, after } = input;
  const was = bills(before), is = bills(after);
  if (!before || (!was && !is)) return undefined;
  const [had, has] = [was ? timeOnLines(before) : new Set<string>(), is ? timeOnLines(after) : new Set<string>()];
  const [gained, lost] = [[...has].filter(id => !had.has(id)), [...had].filter(id => !has.has(id))];

  const back = await Promise.all(gained.map(async id => {
    const ref = db.collection('documents').doc(id), entry = (await t.get(ref)).data() as Hours | undefined;
    return { ref, entry: entry?.workspaceId === workspaceId && entry.kind === TIME_KIND ? entry : undefined };
  }));
  for (const { entry } of back) {
    if (entry?.invoiceId === invoiceId) continue;
    if (entry && (entry.invoiceId || (!was && entry.status !== 'approved'))) throw new TimeOnAnotherInvoice(`The time of ${entry.date} on this invoice was billed or changed since it was voided. Make a new invoice for what is left.`);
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
