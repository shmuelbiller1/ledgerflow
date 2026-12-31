import type { Firestore, Transaction } from './firestore';

/**
 * Runs `work` in the caller's transaction when there is one (a command handler's, so a drafted sandbox step
 * and its replay at accept commit or roll back as one), otherwise in a transaction of its own.
 */
export function inTransaction<R>(db: Firestore, tx: Transaction | undefined, work: (t: Transaction) => Promise<R>): Promise<R> {
  return tx ? work(tx) : db.runTransaction(work);
}
