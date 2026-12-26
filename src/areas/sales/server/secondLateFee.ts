import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import { BulkRefusal } from '../../../server/services/ledgerBulkCommit';
import { UNPOSTED_DOCUMENT_STATUSES } from '../../../server/services/billSourceGuard';
import { lateFeeMark, sameDaysCharged, type LateFeeDocument } from '../domain/lateFee';

/**
 * EASE P-2: two people can prepare a late fee for the same invoice at once, and a fee kept as a draft can be issued after
 * another one. The days are compared when a fee is issued, inside the SERIALIZABLE save, so a customer never pays twice for one day.
 */
export async function refuseSecondLateFee(db: Firestore, t: FirestoreTransaction, workspaceId: string, fee: LateFeeDocument, issuing: boolean): Promise<void> {
  const mark = lateFeeMark(fee);
  if (!mark) return;
  if (issuing) {
    const late = (await t.get(db.collection('invoices').doc(mark.invoiceId))).data();
    if (!late || late.workspaceId !== workspaceId || UNPOSTED_DOCUMENT_STATUSES.has(String(late.status))) {
      throw new BulkRefusal(409, { error: 'The invoice this late fee is for no longer stands, so the fee was not issued. Delete this draft.' });
    }
  }
  const others = await t.get(db.collection('invoices').where('workspaceId', '==', workspaceId).where('metadata.lateFee.invoiceId', '==', mark.invoiceId));
  const other = sameDaysCharged(fee, others.docs.map(doc => ({ ...doc.data(), id: doc.id }) as LateFeeDocument));
  if (other) throw new BulkRefusal(409, { error: `Late fee ${other.number || other.id} already charges some of these days for the same invoice, so nothing was saved. Make the fee again from the late invoice, or void the other one first.` });
}
