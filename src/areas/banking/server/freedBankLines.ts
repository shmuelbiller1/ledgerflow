import type { DocumentData, Transaction as DbTransaction } from '../../../server/db/firestore';
import type { Firestore } from '../../../server/db/firestore';
import type { Transaction } from '../../../types';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../../lib/periodLock';
import { ledgerMark } from '../../../server/services/ledgerDoor';

export class FreedBankLineError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'FreedBankLineError';
  }
}

/**
 * An entry taken back on its own day never was, so the bank lines matched to it wait again, however they were matched: their
 * money would be matched to nothing. Reversed on a later day both days count and the lines stay as they are. An entry agreed
 * in a finished bank reconciliation keeps its lines, or that statement would no longer add up.
 * A line the bank corrected since goes back with the bank's corrected date, amount and description; a line the bank
 * withdrew is deleted and does not come back to To review. A corrected date in a closed period is refused before any
 * write, as reconciliation refuses it.
 * Reads now; the returned function writes.
 */
export async function freeBankLinesOf(db: Firestore, t: DbTransaction, workspaceId: string, entries: ReadonlyArray<Transaction & { isReconciled?: boolean; reconciled?: boolean }>, lock: { workspace: DocumentData; uid: string }): Promise<() => void> {
  if (entries.length === 0 || entries.some(entry => entry.isReconciled === true || entry.reconciled === true)) return () => undefined;
  const lines = (await t.get(db.collection('bankLines').where('workspaceId', '==', workspaceId).where('matchedTransactionId', 'in', entries.map(entry => entry.id)))).docs
    .filter(line => line.data().status === 'matched');
  for (const line of lines) {
    const data = line.data() || {};
    const source = data.bankCorrection;
    const correctedDate = data.bankChange === 'modified' && source && typeof source === 'object'
      ? (source as { date?: unknown }).date : undefined;
    if (typeof correctedDate !== 'string' || !correctedDate) continue;
    const periodLock = postingLock(correctedDate, lock.workspace as never, lock.uid, worldValuesOfEntry(data as never, lock.workspace as never));
    if (periodLock) throw new FreedBankLineError(409, lockMessage(correctedDate, periodLock));
  }
  return () => {
    const updatedAt = new Date().toISOString();
    for (const line of lines) {
      const data = line.data() || {};
      // the bank withdrew the line: the next sync will not send it again, so it is deleted with its match
      if (data.bankChange === 'removed') {
        t.delete(line.ref);
        continue;
      }
      const correctionSource = data.bankCorrection;
      const correction = data.bankChange === 'modified' && correctionSource && typeof correctionSource === 'object'
        ? {
          date: (correctionSource as { date?: unknown }).date,
          description: (correctionSource as { description?: unknown }).description,
          amountCents: (correctionSource as { amountCents?: unknown }).amountCents,
          currency: (correctionSource as { currency?: unknown }).currency,
          suggestion: null,
          bankChange: null,
          bankChangeAt: null,
          bankCorrection: null,
        }
        : {};
      t.update(line.ref, { status: 'pending', matchedTransactionId: null, matchedPaymentId: null, ...correction, updatedAt });
    }
    // a match by hand marks its entry reconciled; without the match it is an ordinary entry
    for (const entry of entries) if (entry.status === 'reconciled') ledgerMark(t, db.collection('transactions').doc(entry.id), { status: 'completed' });
  };
}
