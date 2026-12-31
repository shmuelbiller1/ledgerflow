import type { Firestore } from '../../../server/db/firestore';
import type { Transaction } from '../../../types';
import type { Papers } from '../domain/partyOfEntry';

const SIDES = {
  customer: { people: 'customers', papers: { invoiceId: 'invoices', creditNoteId: 'creditNotes' } },
  vendor: { people: 'vendors', papers: { billId: 'bills', vendorCreditId: 'vendorCredits' } },
} as const;

/** The people of one side of a set of books, and the documents and payments of those entries that do not name theirs themselves. */
async function sideOfEntries(db: Firestore, workspaceId: string, entries: readonly Transaction[], side: keyof typeof SIDES, papers: Readonly<Record<string, string>>): Promise<Papers> {
  const papersFor = async ([key, table]: [string, string]): Promise<[string, unknown[]]> => {
    const ids = new Set<string>();
    for (const { metadata } of entries) {
      const id = metadata?.[key];
      if (typeof id === 'string' && id && !metadata?.[`${side}Id`]) ids.add(id);
    }
    if (!ids.size) return [table, []];
    const found = await db.getAll(...[...ids].map(id => db.collection(table).doc(id)));
    return [table, found.flatMap(snap => (snap.exists && snap.data()?.workspaceId === workspaceId ? [{ ...snap.data(), id: snap.id }] : []))];
  };
  const { people } = SIDES[side];
  const [all, ...found] = await Promise.all([db.collection(people).where('workspaceId', '==', workspaceId).get(), ...Object.entries(papers).map(papersFor)]);
  return { [people]: all.docs.map(d => ({ ...d.data(), id: d.id })), ...Object.fromEntries(found) };
}

/** The customers of a set of books, and the invoices and credit notes of those entries that do not name their customer themselves. */
export const customersOfEntries = (db: Firestore, workspaceId: string, entries: readonly Transaction[]): Promise<Papers> =>
  sideOfEntries(db, workspaceId, entries, 'customer', SIDES.customer.papers);

/** Customers and suppliers both, by documents and by payments: what `namedParty` needs to say who each entry is with. */
export async function partiesOfEntries(db: Firestore, workspaceId: string, entries: readonly Transaction[]): Promise<Papers> {
  const [sold, bought] = await Promise.all((['customer', 'vendor'] as const).map(side => sideOfEntries(db, workspaceId, entries, side, { ...SIDES[side].papers, paymentId: 'payments' })));
  // each side read only the payments it still had to ask about
  return { ...sold, ...bought, payments: [...(sold.payments ?? []), ...(bought.payments ?? [])] };
}
