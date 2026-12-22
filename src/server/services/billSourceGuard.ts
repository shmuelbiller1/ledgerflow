import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
import { BulkRefusal } from './ledgerBulkCommit';

/** An invoice, bill or credit in one of these states has nothing in the ledger. */
export const UNPOSTED_DOCUMENT_STATUSES = new Set(['draft', 'void', 'cancelled', 'rejected']);

type Row = Record<string, unknown> & { id: string };

const text = (value: unknown) => String(value ?? '').trim();
const plain = (value: unknown) => text(value).toLowerCase().replace(/\s+/g, '');
/** False for an entry that is void or was reversed: it adds nothing to the books. */
export const entryCounts = (entry: Record<string, unknown>) => text(entry.status) !== 'void' && !text(entry.reversalEventId);
const issued = (row: Record<string, unknown>) => !UNPOSTED_DOCUMENT_STATUSES.has(text(row.status));

/**
 * One file is one expense, however many drafts were made from it (#1470 D04). Flo keeps the file a prepared bill came
 * from in `metadata.evidenceDocumentId`; a person's own bill has the file linked to it. When both exist for one file,
 * only the first can be issued. A file that really holds several bills is fine: they differ in number and amount.
 * A journal entry recorded straight from the file in the Vault counts as its expense too, until it is reversed.
 *
 * Read inside the commit, so two people issuing the two bills at the same moment cannot both succeed.
 */
export async function refuseSecondBillFromFile(db: Firestore, t: FirestoreTransaction, bill: Record<string, unknown>, workspace: Record<string, unknown> | undefined): Promise<void> {
  const { workspaceId } = bill;
  const billId = text(bill.id);
  const mine = (row: Record<string, unknown> | undefined) => row?.workspaceId === workspaceId;
  const bills = db.collection('bills');
  const files = (await t.get(db.collection('documents').where('workspaceId', '==', workspaceId).where('linkedId', '==', billId))).docs
    .map(row => ({ ...row.data(), id: row.id }) as Row).filter(file => file.linkedCollection === 'bills');
  const source = text((bill.metadata as Record<string, unknown> | undefined)?.evidenceDocumentId);
  const currency = (row: Record<string, unknown>) => text(row.currency || workspace?.currency).toUpperCase();
  const others: Row[] = [];
  if (source && !files.some(file => file.id === source)) {
    const file = (await t.get(db.collection('documents').doc(source))).data();
    if (file && mine(file)) files.push({ ...file, id: source });
    if (mine(file) && file?.linkedCollection === 'bills' && text(file.linkedId)) {
      const linked = (await t.get(bills.doc(text(file.linkedId)))).data();
      if (linked && mine(linked)) others.push({ ...linked, id: text(file.linkedId) });
    }
  }
  for (const file of files) {
    const entryId = text(file.linkedTransactionId);
    if (!entryId) continue;
    const entry = (await t.get(db.collection('transactions').doc(entryId))).data();
    if (entry && mine(entry) && entryCounts(entry) && (entry.metadata as Record<string, unknown> | undefined)?.vaultDocId === file.id
      && entry.totalAmountCents === bill.amountCents && currency(entry) === currency(bill)) {
      throw new BulkRefusal(409, { error: 'The file for this bill is already recorded in the books as a journal entry. Issuing the bill would count it twice. Delete this draft, or reverse the entry first.' });
    }
  }
  for (const fileId of new Set([...files.map(file => file.id), ...(source ? [source] : [])])) {
    const prepared = await t.get(bills.where('workspaceId', '==', workspaceId).where('metadata.evidenceDocumentId', '==', fileId));
    others.push(...prepared.docs.map(row => ({ ...row.data(), id: row.id }) as Row));
  }
  const same = others.find(other => other.id !== billId && issued(other) && currency(other) === currency(bill)
    && (other.amountCents === bill.amountCents || (plain(other.number) !== '' && plain(other.number) === plain(bill.number))));
  if (same) {
    throw new BulkRefusal(409, { error: `The file for this bill is already in the books as bill ${text(same.number) || same.id}. Issuing both would count it twice. Delete this draft, or unlink the file if it belongs to a different bill.` });
  }
}
