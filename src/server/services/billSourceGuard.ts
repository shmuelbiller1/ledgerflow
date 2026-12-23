import type { Firestore, Transaction as FirestoreTransaction } from '../db/firestore';
import type { Transaction as LedgerTransaction } from '../../types';
import { isPostable } from '../../lib/txFilters';
import { HttpError } from '../auth/requestUser';
import { evidenceContentHash, evidenceSourceVersion, uploadIdentity } from '../integrations/evidenceIdentity';
import { BulkRefusal } from './ledgerBulkCommit';

/** An invoice, bill or credit in one of these states has nothing in the ledger. */
export const UNPOSTED_DOCUMENT_STATUSES = new Set(['draft', 'void', 'cancelled', 'rejected']);

type Row = Record<string, unknown> & { id: string };

const text = (value: unknown) => String(value ?? '').trim();
const plain = (value: unknown) => text(value).toLowerCase().replace(/\s+/g, '');
/** False for an entry that adds nothing to the books: a draft, a void or failed one, or one that was reversed. */
export const entryCounts = (entry: Record<string, unknown>) => isPostable(entry as unknown as LedgerTransaction) && !text(entry.reversalEventId);
/** The Vault file an entry was recorded from, and the id the Vault gives that entry (Vault.tsx). */
const fileOf = (entry: Record<string, unknown>) => text((entry.metadata as Record<string, unknown> | undefined)?.vaultDocId);
const vaultEntryId = (fileId: string) => `vault-receipt-${fileId}`.slice(0, 128);
/** The identity of an upload with the content it has now; '' for a file whose content is stored elsewhere. */
const currentIdentity = (id: string, file: Record<string, unknown>) => {
  try { return uploadIdentity(id, evidenceSourceVersion(evidenceContentHash({ fileUrl: file.fileUrl }))); } catch { return ''; }
};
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
  const recorded = [...files];
  // the same file may have been uploaded more than once: Flo keeps one of them, and remembers the others by their content
  const copies = await Promise.all(files.map(file => t.get(db.collection('externalEntityLinks').where('workspaceId', '==', workspaceId).where('entityType', '==', 'document').where('internalId', '==', file.id))));
  const uploads = new Set(copies.flatMap(rows => rows.docs.map(row => text(row.data().externalId))));
  for (const id of new Set([...uploads].map(upload => /^vault:([^:]+):/.exec(upload)?.[1] ?? ''))) {
    if (!id || files.some(file => file.id === id)) continue;
    const copy = (await t.get(db.collection('documents').doc(id))).data();
    // a copy whose content was replaced since is another expense
    if (copy && mine(copy) && uploads.has(currentIdentity(id, copy))) recorded.push({ ...copy, id });
  }
  for (const file of recorded) {
    // the Vault writes the entry first and its link on the file after it
    for (const entryId of new Set([text(file.linkedTransactionId), vaultEntryId(file.id)])) {
      const entry = entryId ? (await t.get(db.collection('transactions').doc(entryId))).data() : undefined;
      if (entry && mine(entry) && entryCounts(entry) && fileOf(entry) === file.id
        && entry.totalAmountCents === bill.amountCents && currency(entry) === currency(bill)) {
        throw new BulkRefusal(409, { error: 'The file for this bill is already recorded in the books as a journal entry. Issuing the bill would count it twice. Delete this draft, or reverse the entry first.' });
      }
    }
  }
  for (const fileId of new Set([...files.map(file => file.id), ...(source ? [source] : [])])) {
    const prepared = await t.get(bills.where('workspaceId', '==', workspaceId).where('metadata.evidenceDocumentId', '==', fileId));
    others.push(...prepared.docs.map(row => ({ ...row.data(), id: row.id }) as Row));
  }
  const subdocument = text((bill.metadata as Record<string, unknown> | undefined)?.evidenceSubdocumentId);
  const subdocumentOf = (row: Record<string, unknown>) => text((row.metadata as Record<string, unknown> | undefined)?.evidenceSubdocumentId);
  const same = others.find(other => {
    if (other.id === billId || !issued(other) || currency(other) !== currency(bill)) return false;
    const otherSubdocument = subdocumentOf(other);
    // One file can hold distinct subdocument bills: different stable subdocuments are not duplicates,
    // while the same subdocument is always one bill.
    if (subdocument && otherSubdocument && subdocument !== otherSubdocument) return false;
    if (subdocument && otherSubdocument && subdocument === otherSubdocument) return true;
    return other.amountCents === bill.amountCents || (plain(other.number) !== '' && plain(other.number) === plain(bill.number));
  });
  if (same) {
    throw new BulkRefusal(409, { error: `The file for this bill is already in the books as bill ${text(same.number) || same.id}. Issuing both would count it twice. Delete this draft, or unlink the file if it belongs to a different bill.` });
  }
}

/**
 * The other direction: an entry recorded straight from a Vault file whose expense already has a bill, a draft one
 * included. Read inside the entry's own save, because the Vault screen may have been open since before the bill.
 */
export async function refuseEntryFromBilledFile(db: Firestore, t: FirestoreTransaction, entry: Record<string, unknown>): Promise<void> {
  const fileId = fileOf(entry);
  if (!fileId) return;
  const { workspaceId } = entry;
  const file = (await t.get(db.collection('documents').doc(fileId))).data();
  if (!file || file.workspaceId !== workspaceId) return;
  const bills = db.collection('bills');
  const found: Array<Record<string, unknown> | undefined> = [];
  const lookAt = async (id: string, row: Record<string, unknown> | undefined) => {
    if (row?.workspaceId === workspaceId && row?.linkedCollection === 'bills' && text(row.linkedId)) found.push((await t.get(bills.doc(text(row.linkedId)))).data());
    found.push(...(await t.get(bills.where('workspaceId', '==', workspaceId).where('metadata.evidenceDocumentId', '==', id))).docs.map(doc => doc.data()));
  };
  await lookAt(fileId, file);
  const identity = currentIdentity(fileId, file);
  const kept = identity ? (await t.get(db.collection('externalEntityLinks').where('workspaceId', '==', workspaceId).where('entityType', '==', 'document').where('externalId', '==', identity))).docs : [];
  for (const id of new Set(kept.map(row => text(row.data().internalId)))) {
    if (id && id !== fileId) await lookAt(id, (await t.get(db.collection('documents').doc(id))).data());
  }
  const bill = found.find(row => row?.workspaceId === workspaceId && !['void', 'cancelled', 'rejected'].includes(text(row?.status)));
  if (bill) {
    throw Object.assign(new HttpError(`This file already belongs to bill ${text(bill.number) || 'without a number'}. Recording it here as well would count it twice.`, 409), { code: 'FILE_HAS_BILL' });
  }
}
