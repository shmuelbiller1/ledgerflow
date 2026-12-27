import type { Firestore } from '../db/firestore';
import type { SettlementEvent } from '../../lib/aging';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { isPostable } from '../../lib/txFilters';
import type { OpenPart } from '../../lib/openParts';
import { partsOfRefund, takenByRefund } from './partySettlements';

export interface LedgerRow { documentId?: unknown; documentType?: unknown; date?: unknown; amountCents?: unknown; baseClearedCents?: unknown; kind?: unknown; sourceType?: unknown; sourceId?: unknown }
interface PaymentRecord {
  id: string; status?: unknown; paymentDate?: unknown; date?: unknown; voidDate?: unknown; voidedAt?: unknown;
  currency?: unknown; exchangeRate?: unknown;
  allocations?: Array<{ documentId?: unknown; documentType?: unknown; amountCents?: unknown }>;
}

/**
 * RP-01 (aging): every dated settlement event of one document kind, all-time (the aging itself applies the
 * cutoff, and needs the all-time total to spot history no event covers).
 *
 * The `paymentAllocations` ledger only holds settlements recorded since it was introduced. A payment
 * recorded before that has no ledger row, but its record still says what it settled and when, so it is
 * turned into dated events here: each allocation on the payment date (in base cents, at the payment's
 * rate and minor-unit scale), and — when the payment was voided — the same amounts reversed on the void
 * date. What the ledger already holds is never counted twice, and is matched per payment AND document by
 * amount: a pre-ledger payment whose leftover was later applied through the ledger (one row for that
 * payment, possibly on the same document) keeps a dated event for the part the ledger does not hold.
 */
export function agingSettlementEvents(
  ledgerRows: LedgerRow[],
  payments: PaymentRecord[],
  documentType: 'invoice' | 'bill',
  baseCurrency: string,
): SettlementEvent[] {
  const events: SettlementEvent[] = [];
  // the document-currency amount each payment has settled on each document through the ledger (its
  // settlements, not their reversals: a voided ledger row still accounts for that part of the payment)
  const inLedger = new Map<string, number>();
  const pair = (paymentId: string, documentId: string) => `${paymentId}|${documentId}`;
  for (const r of ledgerRows) {
    const fromPayment = r.sourceType === undefined || r.sourceType === 'payment';
    if (fromPayment && typeof r.sourceId === 'string' && r.sourceId && r.documentType === documentType && r.kind !== 'reversal') {
      const amount = Number(r.amountCents) || 0;
      if (amount > 0) inLedger.set(pair(r.sourceId, String(r.documentId)), (inLedger.get(pair(r.sourceId, String(r.documentId))) ?? 0) + amount);
    }
    if (r.documentType !== documentType || typeof r.date !== 'string') continue;
    events.push({
      documentId: String(r.documentId), documentType, date: r.date,
      // baseClearedCents is what the control account cleared (not the cash settlement value)
      amountCents: Number(r.baseClearedCents) || 0,
      ...(Number.isSafeInteger(r.amountCents) && Number.isSafeInteger(r.baseClearedCents) ? { documentCents: r.amountCents as number } : {}),
      ...(r.kind === undefined ? {} : { kind: String(r.kind) }),
    });
  }
  for (const p of payments) {
    const paidOn = String(p.paymentDate || p.date || '').slice(0, 10);
    if (!paidOn) continue;
    const rate = typeof p.exchangeRate === 'number' && p.exchangeRate > 0 ? p.exchangeRate : 1;
    const currency = typeof p.currency === 'string' && p.currency ? p.currency : baseCurrency;
    // without its rate the amount in the books is only a guess, and nothing is worked out from it
    const rated = currency === baseCurrency || (typeof p.exchangeRate === 'number' && p.exchangeRate > 0);
    const voided = p.status === 'void';
    const voidOn = String(p.voidDate || p.voidedAt || '').slice(0, 10) || paidOn;
    // the payment's allocations, per document, less what the ledger holds of them
    const legacy = new Map<string, number>();
    for (const a of Array.isArray(p.allocations) ? p.allocations : []) {
      const cents = Number(a.amountCents) || 0;
      if (a.documentType !== documentType || typeof a.documentId !== 'string' || cents <= 0) continue;
      legacy.set(a.documentId, (legacy.get(a.documentId) ?? 0) + cents);
    }
    for (const [documentId, allocated] of legacy) {
      const cents = allocated - (inLedger.get(pair(p.id, documentId)) ?? 0);
      if (cents <= 0) continue;
      const base = convertMinorUnits(cents, rate, currency, baseCurrency);
      events.push({ documentId, documentType, date: paidOn, amountCents: base, ...(rated ? { documentCents: cents } : {}), kind: 'payment' });
      if (voided) events.push({ documentId, documentType, date: voidOn, amountCents: -base, ...(rated ? { documentCents: -cents } : {}), kind: 'reversal' });
    }
  }
  return events;
}

/** One dated use of a credit on an invoice (bill), or one dated refund of it (and by label), in base cents. */
export interface CreditOpenSettlements {
  uses: Array<{ creditId: string; date: string; baseSettledCents: number }>;
  refunds: Array<{ creditId: string; date: string; cents: number; baseTakenCents: number; entryId: string; parts: OpenPart[] }>;
}

/** What one refund entry took off its credit, and when. */
const asRefund = (doc: { id: string; data(): unknown }) => {
  const entry = doc.data() as Record<string, unknown>;
  const meta = (entry.metadata || {}) as Record<string, unknown>;
  const taken = takenByRefund(entry);
  return { creditId: String(meta.refundOfCreditId || ''), date: String(entry.date || '').slice(0, 10), cents: Number(meta.documentAmountCents ?? taken) || 0, baseTakenCents: taken, entryId: doc.id, parts: partsOfRefund(entry) };
};

/**
 * What each credit of one side was used for and paid back, all-time, so the aging can say what was still open on a day.
 * Uses come from the `paymentAllocations` ledger (a reversal row is negative and dated with the reversal, as for
 * payments); refunds are the entries the credit still lists, as in `loadPartySettlements`.
 */
export async function loadCreditOpenSettlements(
  db: Firestore,
  workspaceId: string,
  kind: 'customer' | 'vendor',
  credits: ReadonlyArray<{ id: string; refundTransactionIds?: unknown }>,
): Promise<CreditOpenSettlements> {
  const sourceType = kind === 'customer' ? 'creditNote' : 'vendorCredit';
  const of = (collection: string) => db.collection(collection).where('workspaceId', '==', workspaceId);
  const [rows, refundDocs] = await Promise.all([
    of('paymentAllocations').get(),
    of('transactions').where('metadata.type', '==', 'credit-refund').get(),
  ]);
  const uses = rows.docs.map(d => d.data() as Record<string, unknown>)
    .filter(r => r.sourceType === sourceType && typeof r.sourceId === 'string' && r.sourceId && typeof r.date === 'string' && r.date)
    .map(r => ({ creditId: String(r.sourceId), date: String(r.date).slice(0, 10), baseSettledCents: Number(r.baseSettledCents) || 0 }));
  const standing = new Set(credits.flatMap(c => (Array.isArray(c.refundTransactionIds) ? c.refundTransactionIds : []).map(String)));
  // a refund that was taken back later was still paid on the days between: it counts until the day it was reversed
  const undone = refundDocs.docs.filter(d => !standing.has(d.id) && (d.data() as { reversalEventId?: unknown }).reversalEventId && isPostable(d.data() as never));
  const reversals = undone.length ? await db.getAll(...undone.map(d => db.collection('transactions').doc(String((d.data() as { reversalEventId?: unknown }).reversalEventId)))) : [];
  const takenBack = undone.flatMap((d, i) => {
    const reversal = reversals[i].data();
    if (!reversal || reversal.workspaceId !== workspaceId || !isPostable(reversal as never)) return [];
    const back = asRefund(d);
    return [back, { ...back, date: String(reversal.date || '').slice(0, 10), cents: -back.cents, baseTakenCents: -back.baseTakenCents }];
  });
  const refunds = [...refundDocs.docs.filter(d => standing.has(d.id)).map(asRefund), ...takenBack]
    .filter(r => r.creditId && r.date);
  return { uses, refunds };
}

/** Loads the ledger rows and payment records of a workspace and returns its aging settlement events. */
export async function loadAgingSettlements(db: Firestore, workspaceId: string, documentType: 'invoice' | 'bill', baseCurrency: string): Promise<SettlementEvent[]> {
  const [rows, payments] = await Promise.all([
    db.collection('paymentAllocations').where('workspaceId', '==', workspaceId).get(),
    db.collection('payments').where('workspaceId', '==', workspaceId).get(),
  ]);
  return agingSettlementEvents(
    rows.docs.map(d => d.data() as LedgerRow),
    payments.docs.map(d => ({ ...(d.data() as Omit<PaymentRecord, 'id'>), id: d.id })),
    documentType, baseCurrency,
  );
}
