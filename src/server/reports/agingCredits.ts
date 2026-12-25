import type { DocumentData, Firestore } from '../db/firestore';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { toBaseCents } from './partyReports';

/**
 * The unapplied part of customer and supplier credits, in the books' currency.
 *
 * Aging settles an invoice or bill when a credit is applied. The credit itself is issued before that
 * application, so its unapplied remainder is not a row in the aging. Keep that remainder visible
 * without changing the gross document rows. Dates matter: an application or refund after an as-of
 * date must not change the earlier snapshot.
 */

export interface AgingCreditMovements {
  allocations: DocumentData[];
  transactions: DocumentData[];
}

interface Movement {
  /** YYYY-MM-DD, or empty for a legacy movement with no usable date. */
  date: string;
  /** Change to the credit's remaining amount in its own minor units. */
  documentDelta: number;
  /** Change to the credit's remaining amount in the books' minor units. */
  baseDelta: number;
}

const day = (value: unknown): string => (typeof value === 'string' ? value.slice(0, 10) : '');
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const metadataOf = (row: DocumentData): DocumentData => (row.metadata && typeof row.metadata === 'object' ? row.metadata : {});

function effectiveDate(row: DocumentData): string {
  return day(text(row.date) || text(row.issueDate));
}

function postable(row: DocumentData): boolean {
  return !['draft', 'void', 'failed'].includes(String(row.status || '')) && !row.deletedAt && !metadataOf(row).isGhost;
}

function creditCurrency(credit: DocumentData, baseCurrency: string): string {
  return text(credit.currency) || baseCurrency;
}

function creditRate(credit: DocumentData): number {
  const rate = number(credit.exchangeRate);
  return rate > 0 ? rate : 1;
}

function inBase(amount: number, credit: DocumentData, baseCurrency: string): number {
  return toBaseCents(amount, creditRate(credit), creditCurrency(credit, baseCurrency), baseCurrency);
}

/** The control-account part of a refund is the amount taken off the credit in the books. */
function refundTakenBase(entry: DocumentData, credit: DocumentData, baseCurrency: string, documentAmount: number): number {
  const lines = Array.isArray(entry.lines) ? entry.lines : [];
  const controlIndex = metadataOf(entry).creditKind === 'vendor' ? 1 : 0;
  const controlId = lines[controlIndex]?.accountId;
  const taken = controlId
    ? Math.abs(lines.filter(line => line?.accountId === controlId).reduce((sum, line) => sum + number(line?.amountCents), 0))
    : 0;
  if (taken > 0) return taken;
  return inBase(documentAmount, credit, baseCurrency);
}

function refundDocumentAmount(entry: DocumentData, credit: DocumentData, baseCurrency: string, takenBase: number): number {
  const stated = number(metadataOf(entry).documentAmountCents);
  if (stated > 0) return stated;
  const lines = Array.isArray(entry.lines) ? entry.lines : [];
  const controlIndex = metadataOf(entry).creditKind === 'vendor' ? 1 : 0;
  const controlId = lines[controlIndex]?.accountId;
  if (controlId && String(entry.currency || baseCurrency) === creditCurrency(credit, baseCurrency)) {
    const own = Math.abs(lines.filter(line => line?.accountId === controlId).reduce((sum, line) => sum + number(line?.amountCents), 0));
    if (own > 0) return own;
  }
  if (takenBase <= 0) return 0;
  // Foreign-currency legacy refunds normally carry documentAmountCents. If an old row does not,
  // this is only a consistency check for choosing the current-remainder fallback, not a posting.
  const rate = minorUnitRate(creditRate(credit), creditCurrency(credit, baseCurrency), baseCurrency);
  return rate > 0 ? Math.round(takenBase / rate) : 0;
}

function reversalIndex(transactions: readonly DocumentData[]): { byId: Map<string, DocumentData>; byTarget: Map<string, DocumentData> } {
  const byId = new Map<string, DocumentData>();
  const byTarget = new Map<string, DocumentData>();
  for (const row of transactions) byId.set(String(row.id || ''), row);
  for (const row of transactions) {
    const meta = metadataOf(row);
    const target = text(meta.reversesTxId) || text(meta.reversedTransactionId);
    if (!target || !meta.isReversal || !postable(row)) continue;
    const previous = byTarget.get(target);
    if (!previous || day(row.date) > day(previous.date)) byTarget.set(target, row);
  }
  return { byId, byTarget };
}

function creditWasIssuedAt(credit: DocumentData, side: 'ar' | 'ap', cutoff: string, transactions: readonly DocumentData[]): boolean {
  const idKey = side === 'ar' ? 'creditNoteId' : 'vendorCreditId';
  const issuanceType = side === 'ar' ? 'credit-note-issuance' : 'vendor-credit-issuance';
  const reversalType = side === 'ar' ? 'credit-note-reversal' : 'vendor-credit-reversal';
  const id = String(credit.id || '');
  const datedIssuances = transactions
    .filter(row => {
      const meta = metadataOf(row);
      return postable(row) && meta.type === issuanceType && String(meta[idKey] || '') === id
        && !meta.isReversal && !meta.reversesTxId && !row.reversalEventId && Boolean(day(row.date));
    })
    .map(row => day(row.date))
    .sort();
  // A legacy credit can have no document date; its own posting still supplies the issuance day.
  const issued = effectiveDate(credit) || datedIssuances[0] || '';
  if (issued && issued > cutoff) return false;
  const status = String(credit.status || '');
  if (!['draft', 'void', 'cancelled'].includes(status)) return true;
  const dates = transactions
    .filter(row => {
      const meta = metadataOf(row);
      return postable(row) && meta.type === reversalType && String(meta[idKey] || '') === id && Boolean(day(row.date));
    })
    .map(row => day(row.date));
  // Like documentVoidDates, an unknown reversal date cannot make a historic void look open.
  if (dates.length === 0) return false;
  return dates.sort().at(-1)! > cutoff;
}

function movementsFor(
  credit: DocumentData,
  side: 'ar' | 'ap',
  baseCurrency: string,
  allocations: readonly DocumentData[],
  transactions: readonly DocumentData[],
): Movement[] {
  const id = String(credit.id || '');
  const kind = side === 'ar' ? 'customer' : 'vendor';
  const sourceType = side === 'ar' ? 'creditNote' : 'vendorCredit';
  const movements: Movement[] = [];

  for (const row of allocations) {
    const meta = row;
    if (text(meta.sourceType) !== sourceType || String(meta.sourceId || '') !== id) continue;
    const amount = number(meta.amountCents);
    const settled = typeof meta.baseSettledCents === 'number' && Number.isFinite(meta.baseSettledCents)
      ? meta.baseSettledCents
      : toBaseCents(amount, number(meta.settlementRate) || 1, text(meta.currency) || creditCurrency(credit, baseCurrency), baseCurrency);
    // A positive allocation reduces what remains; a reversal row is already negative.
    movements.push({ date: day(row.date), documentDelta: -amount, baseDelta: -settled });
  }

  const { byId, byTarget } = reversalIndex(transactions);
  for (const entry of transactions) {
    const meta = metadataOf(entry);
    if (meta.type !== 'credit-refund' || String(meta.refundOfCreditId || '') !== id) continue;
    if (meta.creditKind && String(meta.creditKind) !== kind) continue;
    if (!postable(entry)) continue;
    const reversal = byId.get(String(entry.reversalEventId || '')) || byTarget.get(String(entry.id || ''));
    // A reversal pointer without its reversal is incomplete history; the current remainder is the
    // safer fallback than counting a refund that the credit no longer says is standing.
    if (entry.reversalEventId && !reversal) continue;
    const documentAmount = refundDocumentAmount(entry, credit, baseCurrency, refundTakenBase(entry, credit, baseCurrency, 0));
    const takenBase = refundTakenBase(entry, credit, baseCurrency, documentAmount);
    movements.push({ date: day(entry.date), documentDelta: -documentAmount, baseDelta: -takenBase });
    if (reversal && postable(reversal)) {
      movements.push({ date: day(reversal.date), documentDelta: documentAmount, baseDelta: takenBase });
    }
  }
  return movements;
}

/**
 * Open credits at `cutoff`, in the workspace's base currency. The current remainder is authoritative
 * for old records with no dated rows; when all movements are dated, their base amounts preserve the
 * credit's own issuance rate and any rounding in the actual refund.
 */
export function openAgingCreditsCents(
  credits: readonly DocumentData[],
  side: 'ar' | 'ap',
  cutoff: string,
  baseCurrency: string,
  allocations: readonly DocumentData[],
  transactions: readonly DocumentData[],
): number {
  const dayCutoff = day(cutoff);
  let total = 0;
  for (const credit of credits) {
    if (!creditWasIssuedAt(credit, side, dayCutoff, transactions)) continue;
    const amount = number(credit.amountCents);
    const storedRemaining = typeof credit.remainingCents === 'number' && Number.isFinite(credit.remainingCents)
      ? credit.remainingCents
      : undefined;
    const movements = movementsFor(credit, side, baseCurrency, allocations, transactions);
    const recordedRemaining = amount + movements.reduce((sum, movement) => sum + movement.documentDelta, 0);
    const recordedOpen = inBase(amount, credit, baseCurrency) + movements.reduce((sum, movement) => sum + movement.baseDelta, 0);
    // A missing remainder on an old record is inferred from its dated rows. If old applications or
    // refunds have no rows, a stored remainder cannot be explained by them; use that remainder as
    // the baseline instead of inventing a dated settlement.
    const currentRemaining = storedRemaining ?? recordedRemaining;
    const currentOpen = storedRemaining === undefined || recordedRemaining === currentRemaining
      ? recordedOpen
      : inBase(currentRemaining, credit, baseCurrency);
    const later = movements
      .filter(movement => Boolean(movement.date) && movement.date > dayCutoff)
      .reduce((sum, movement) => sum + movement.baseDelta, 0);
    total += Math.max(0, currentOpen - later);
  }
  return total;
}

/** Read the dated rows needed for the disclosure; the aging report applies the cutoff itself. */
export async function loadAgingCreditMovements(db: Firestore, workspaceId: string): Promise<AgingCreditMovements> {
  const [allocationSnap, transactionSnap] = await Promise.all([
    db.collection('paymentAllocations').where('workspaceId', '==', workspaceId).get(),
    db.collection('transactions').where('workspaceId', '==', workspaceId).get(),
  ]);
  return {
    allocations: allocationSnap.docs.map(doc => ({ ...doc.data(), id: doc.id })),
    transactions: transactionSnap.docs.map(doc => ({ ...doc.data(), id: doc.id })),
  };
}
