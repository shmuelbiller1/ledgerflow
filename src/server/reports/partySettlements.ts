import type { DocumentData, Firestore } from '../db/firestore';
import type { PartySettlements } from '../../lib/partySettlements';

const cents = (value: unknown) => Number(value) || 0;
const day = (value: unknown) => String(value || '').slice(0, 10);

/** What a refund took off the credit in the books: the line on the receivable (the first) or on the payable (after the bank's). */
export function takenByRefund(entry: DocumentData): number {
  // the entry keeps what it took; the place of its lines says it only for older ones (a rounding cent moves them)
  const kept = entry.metadata?.clearedParts as Array<{ base?: number }> | undefined;
  if (Array.isArray(kept) && kept.length && kept.every(part => Number.isSafeInteger(part?.base))) return Math.abs(kept.reduce((sum, part) => sum + part.base!, 0));
  const lines = (Array.isArray(entry.lines) ? entry.lines : []) as Array<{ accountId?: string; amountCents?: number }>;
  const control = lines[entry.metadata?.creditKind === 'customer' ? 0 : 1]?.accountId;
  return Math.abs(lines.filter(l => l.accountId === control).reduce((sum, l) => sum + cents(l.amountCents), 0));
}

/** The settlements of a workspace's payments and credits, for `computeCustomerBalanceSummary` and the supplier's. */
export async function loadPartySettlements(db: Firestore, workspaceId: string, credits: ReadonlyArray<{ id: string }>): Promise<PartySettlements> {
  const of = (collection: string) => db.collection(collection).where('workspaceId', '==', workspaceId);
  const [rows, entries] = await Promise.all([of('paymentAllocations').get(), of('transactions').where('metadata.type', '==', 'credit-refund').get()]);
  // a refund that was taken back is no longer on its credit
  const standing = new Set(credits.flatMap(c => ((c as { refundTransactionIds?: unknown[] }).refundTransactionIds || []).map(String)));
  const settled: PartySettlements = { credits: [], payments: [], refunds: [] };
  for (const row of rows.docs.map(d => d.data() || {})) {
    const both = { sourceId: String(row.sourceId || ''), date: day(row.date) }, cleared = cents(row.baseClearedCents);
    if (row.sourceType === 'payment') settled.payments.push({ ...both, cents: cents(row.amountCents), cleared });
    else if ((row.sourceType === 'creditNote' || row.sourceType === 'vendorCredit') && cleared !== cents(row.baseSettledCents)) settled.credits.push({ ...both, difference: cleared - cents(row.baseSettledCents) });
  }
  for (const doc of entries.docs) {
    const entry = doc.data() || {}, taken = takenByRefund(entry);
    if (standing.has(doc.id)) settled.refunds.push({ sourceId: String(entry.metadata?.refundOfCreditId || ''), date: day(entry.date), cents: cents(entry.metadata?.documentAmountCents ?? taken), taken });
  }
  return settled;
}
