import type { DocumentData, Firestore, Transaction } from './firestore';

/** Runs `work` in the caller's transaction when there is one, else in its own. */
export const inOneSaving = <R>(db: Firestore, outer: Transaction | undefined, work: (t: Transaction) => Promise<R>): Promise<R> =>
  outer ? work(outer) : db.runTransaction(work);

/** The workspace as it stands inside the transaction that is about to write to its books. */
export const workspaceIn = async (db: Firestore, t: Transaction, workspaceId: string): Promise<DocumentData | undefined> =>
  (await t.get(db.collection('workspaces').doc(workspaceId))).data();
