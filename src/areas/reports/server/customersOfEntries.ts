import type { Firestore } from '../../../server/db/firestore';
import type { Customer, Transaction } from '../../../types';
import type { Papers } from '../domain/partyOfEntry';

const DOCUMENTS = { invoiceId: 'invoices', creditNoteId: 'creditNotes' } as const;

/** The customers of a set of books, and the invoices and credit notes of those entries that do not name their customer themselves. */
export async function customersOfEntries(db: Firestore, workspaceId: string, entries: readonly Transaction[]): Promise<Papers> {
  const documentsFor = async (key: keyof typeof DOCUMENTS) => {
    const ids = new Set<string>();
    for (const { metadata } of entries) {
      const id = metadata?.[key];
      if (typeof id === 'string' && id && !metadata?.customerId) ids.add(id);
    }
    if (!ids.size) return [];
    const found = await db.getAll(...[...ids].map(id => db.collection(DOCUMENTS[key]).doc(id)));
    return found.flatMap(snap => (snap.exists && snap.data()?.workspaceId === workspaceId ? [{ ...snap.data(), id: snap.id }] : []));
  };
  const [people, invoices, creditNotes] = await Promise.all([
    db.collection('customers').where('workspaceId', '==', workspaceId).get(), documentsFor('invoiceId'), documentsFor('creditNoteId'),
  ]);
  return { customers: people.docs.map(d => ({ ...(d.data() as Customer), id: d.id })), invoices, creditNotes };
}
