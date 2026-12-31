import { useMemo } from 'react';
import { isUndepositedFundsAccount } from '../lib/accountUtils';
import { convertMinorUnits } from '../lib/currencyMinorUnits';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useLedgerCollections } from './useLedgerCollections';

type WaitingPayment = { id: string; number?: string; contactName?: string; date?: string; amountCents: number; currency: string; inBooks: number; holdingId: string };

/** The payments that wait in Undeposited Funds, for the screens that take them to the bank. */
export function usePaymentsWaiting(bookCurrency: string): WaitingPayment[] {
  const payments = useLedgerStore(s => s.payments);
  const accounts = useLedgerStore(s => s.accounts);
  useLedgerCollections('payments');
  const holdingIds = useMemo(() => new Set((accounts || []).filter(isUndepositedFundsAccount).map(a => a.id)), [accounts]);
  return useMemo(() => (payments || []).flatMap(p => {
    const raw = p as typeof p & { depositTransactionId?: string; cashAccountId?: string; entityName?: string };
    const holdingId = raw.depositAccountId || raw.cashAccountId || '';
    if (!holdingIds.has(holdingId) || raw.depositTransactionId || p.status === 'void' || p.direction === 'made') return [];
    // a foreign receipt is shown in its own currency; the total is in the books' currency, at the day's rate it came in at
    const currency = p.currency || bookCurrency;
    const rate = (p as { paymentExchangeRate?: number }).paymentExchangeRate || p.exchangeRate || 1;
    const inBooks = currency === bookCurrency ? p.amountCents : convertMinorUnits(p.amountCents, rate, currency, bookCurrency);
    return [{ id: p.id, number: p.number, contactName: p.contactName || raw.entityName, date: p.date, amountCents: p.amountCents, currency, inBooks, holdingId } as WaitingPayment];
  }), [payments, holdingIds, bookCurrency]);
}
