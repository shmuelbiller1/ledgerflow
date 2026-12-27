import type { Transaction as DbTransaction } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import type { Transaction } from '../../types';
import { ledgerMark } from './ledgerDoor';

/**
 * An entry taken back on its own day never was, so the bank lines matched to it wait again, however they were matched: their
 * money would be matched to nothing. Reversed on a later day both days count and the lines stay as they are. An entry agreed
 * in a finished bank reconciliation keeps its lines, or that statement would no longer add up.
 * Reads now; the returned function writes.
 */
export async function freeBankLinesOf(db: Firestore, t: DbTransaction, workspaceId: string, entries: ReadonlyArray<Transaction & { isReconciled?: boolean; reconciled?: boolean }>): Promise<() => void> {
  if (entries.length === 0 || entries.some(entry => entry.isReconciled === true || entry.reconciled === true)) return () => undefined;
  const lines = (await t.get(db.collection('bankLines').where('workspaceId', '==', workspaceId).where('matchedTransactionId', 'in', entries.map(entry => entry.id)))).docs
    .filter(line => line.data().status === 'matched');
  return () => {
    const updatedAt = new Date().toISOString();
    for (const line of lines) t.update(line.ref, { status: 'pending', matchedTransactionId: null, matchedPaymentId: null, updatedAt });
    // a match by hand marks its entry reconciled; without the match it is an ordinary entry
    for (const entry of entries) if (entry.status === 'reconciled') ledgerMark(t, db.collection('transactions').doc(entry.id), { status: 'completed' });
  };
}
