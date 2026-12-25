import type { Firestore, Transaction as DbTransaction } from '../db/firestore';

/**
 * The day a payment last came back from the bank, when its deposit was undone. Voided on an earlier day, Undeposited Funds would hold
 * less than nothing for as long as the money was in the bank.
 */
export async function backInDrawer(db: Firestore, t: DbTransaction, workspaceId: string, paymentId: string): Promise<string> {
  const undone = (await t.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', 'bank-deposit').where('reversalEventId', '>', ''))).docs
    .map(d => d.data() || {}).filter(deposit => ((deposit.metadata?.paymentIds || []) as string[]).includes(paymentId));
  if (!undone.length) return '';
  const reversals = await t.getAll(...undone.map(deposit => db.collection('transactions').doc(String(deposit.reversalEventId))));
  return reversals.map(r => String(r.data()?.date || '').slice(0, 10)).reduce((a, b) => (b > a ? b : a), '');
}
