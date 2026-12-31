/**
 * TB-3 + TB-24: money received (paid) that no invoice (bill) was named for yet, held on a receivable
 * (payable) control account. It is a credit to that customer (supplier), not an old invoice.
 *
 * The same rule serves the aging reports (openByDocument) and the Data Health control-balance check: a
 * payment whose `advanceAccountId` or `offsetAccountId` is a control account of its side holds its
 * unapplied part there; a payment waiting in a deposits/prepayments account is not on the control account
 * and is left out. With the payment entries and the payment ledger the amount is rebuilt as of a day
 * (the entries through the day on the control accounts, less what the allocations cleared by then);
 * without them (the browser's Data Health) the saved unapplied base amount is used.
 */
import { convertMinorUnits } from '../../../lib/currencyMinorUnits';
import { isPostable, lineAmount } from '../../../lib/txFilters';

export interface UnappliedPaymentRecord {
  id: string;
  direction?: unknown; status?: unknown; paymentDate?: unknown; date?: unknown; voidDate?: unknown; voidedAt?: unknown;
  customerId?: unknown; vendorId?: unknown; contactId?: unknown;
  advanceAccountId?: unknown; offsetAccountId?: unknown;
  unappliedCents?: unknown; unappliedBaseCents?: unknown;
  currency?: unknown; exchangeRate?: unknown; paymentExchangeRate?: unknown;
  amountCents?: unknown;
  allocations?: unknown;
}

export interface UnappliedAllocationRow {
  sourceType?: unknown; sourceId?: unknown; documentId?: unknown; documentType?: unknown; kind?: unknown; date?: unknown;
  amountCents?: unknown; baseClearedCents?: unknown;
}

export interface UnappliedTransaction {
  id?: unknown; date?: unknown; status?: unknown;
  metadata?: Record<string, unknown>;
  lines?: Array<{ accountId?: unknown; amountCents?: unknown }>;
  currency?: unknown; exchangeRate?: unknown;
}

export interface UnappliedCredit { paymentId: string; partyId: string; cents: number }

const day = (value: unknown) => String(value || '').slice(0, 10);
const rateOf = (value: unknown): number | undefined => (typeof value === 'number' && value > 0 ? value : undefined);

export function unappliedPaymentCredits(opts: {
  side: 'ar' | 'ap';
  baseCurrency: string;
  asOf: string;
  controlAccountIds: ReadonlySet<string>;
  payments: readonly UnappliedPaymentRecord[];
  /** Present when the caller read the ledger: the entries let the amount be rebuilt as of the day. */
  transactions?: readonly UnappliedTransaction[];
  /** Present when the caller read the payment ledger rows. */
  allocations?: readonly UnappliedAllocationRow[];
}): UnappliedCredit[] {
  const { side, baseCurrency, asOf, controlAccountIds, payments, transactions, allocations } = opts;
  const docType = side === 'ar' ? 'invoice' : 'bill';
  const sign = side === 'ar' ? -1 : 1;
  const wantDirection = side === 'ar' ? 'received' : 'made';
  const rowsOf = new Map<string, UnappliedAllocationRow[]>();
  for (const row of allocations || []) {
    const fromPayment = row.sourceType === undefined || row.sourceType === 'payment';
    if (fromPayment && typeof row.sourceId === 'string' && row.sourceId) rowsOf.set(row.sourceId, [...(rowsOf.get(row.sourceId) || []), row]);
  }
  const entriesOf = new Map<string, UnappliedTransaction[]>();
  for (const tx of transactions || []) {
    const paymentId = tx.metadata?.paymentId;
    if (typeof paymentId === 'string' && paymentId && isPostable(tx as never) && day(tx.date) <= asOf) {
      entriesOf.set(paymentId, [...(entriesOf.get(paymentId) || []), tx]);
    }
  }
  const savedBase = (p: UnappliedPaymentRecord): number => {
    if (typeof p.unappliedBaseCents === 'number' && Number.isSafeInteger(p.unappliedBaseCents) && p.unappliedBaseCents >= 0) return p.unappliedBaseCents;
    const cents = Number(p.unappliedCents);
    if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
    const currency = typeof p.currency === 'string' && p.currency ? p.currency : baseCurrency;
    return convertMinorUnits(cents, rateOf(p.paymentExchangeRate) ?? rateOf(p.exchangeRate) ?? 1, currency, baseCurrency);
  };
  const found: UnappliedCredit[] = [];
  for (const p of payments) {
    const direction = typeof p.direction === 'string' && p.direction ? p.direction : p.customerId ? 'received' : p.vendorId ? 'made' : undefined;
    if (direction && direction !== wantDirection) continue;
    if (p.status === 'draft') continue;
    const paidOn = day(p.paymentDate || p.date);
    if (!paidOn || paidOn > asOf) continue;
    const voidOn = day(p.voidDate || p.voidedAt);
    if (p.status === 'void' && (!voidOn || voidOn <= asOf)) continue;
    const heldIn = String(p.advanceAccountId || p.offsetAccountId || '');
    if (!heldIn || !controlAccountIds.has(heldIn)) continue;
    const partyId = String((side === 'ar' ? (p.customerId || p.contactId) : (p.vendorId || p.contactId)) || 'unassigned');
    let cents: number;
    if (transactions !== undefined && allocations !== undefined) {
      const entries = entriesOf.get(p.id) || [];
      if (entries.length === 0) {
        cents = savedBase(p);
      } else {
        let controlSum = 0;
        for (const tx of entries) for (const line of tx.lines || []) {
          if (controlAccountIds.has(String(line.accountId || ''))) controlSum += lineAmount(line as never, tx as never, baseCurrency);
        }
        const put = sign * controlSum;
        const rows = rowsOf.get(p.id) || [];
        // ledger rows through the day clear the control account (reversal rows are negative)
        let cleared = rows.filter(row => row.documentType === docType && day(row.date) !== '' && day(row.date) <= asOf)
          .reduce((sum, row) => sum + (Number(row.baseClearedCents) || 0), 0);
        // a payment from before the payment ledger still lists what it settled in its saved allocations.
        // Match them to ledger rows per document, as agingSettlementEvents does, so a ledger row never
        // hides an older saved allocation on another document or the uncovered part of the same one.
        const booked = rateOf(p.exchangeRate) ?? 1;
        const currency = typeof p.currency === 'string' && p.currency ? p.currency : baseCurrency;
        const inLedger = new Map<string, number>();
        for (const row of rows) {
          const fromPayment = row.sourceType === undefined || row.sourceType === 'payment';
          if (fromPayment && row.documentType === docType && row.kind !== 'reversal' && typeof row.documentId === 'string' && row.documentId) {
            const amount = Number(row.amountCents) || 0;
            if (amount > 0) inLedger.set(row.documentId, (inLedger.get(row.documentId) ?? 0) + amount);
          }
        }
        const saved = new Map<string, number>();
        for (const raw of Array.isArray(p.allocations) ? p.allocations : []) {
          const a = raw as { documentId?: unknown; documentType?: unknown; amountCents?: unknown };
          const amount = Number(a.amountCents) || 0;
          if (a.documentType !== docType || amount <= 0) continue;
          const key = typeof a.documentId === 'string' && a.documentId ? a.documentId : '';
          saved.set(key, (saved.get(key) ?? 0) + amount);
        }
        let legacy = 0;
        for (const [documentId, allocated] of saved) {
          const remaining = Math.max(0, allocated - (documentId ? (inLedger.get(documentId) ?? 0) : 0));
          if (remaining > 0) legacy += convertMinorUnits(remaining, booked, currency, baseCurrency);
        }
        cleared += legacy;
        cents = Math.max(0, put - cleared);
      }
    } else {
      cents = savedBase(p);
    }
    if (cents > 0) found.push({ paymentId: p.id, partyId, cents });
  }
  return found;
}
