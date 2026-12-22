import type { Firestore } from '../db/firestore';
import type { SettlementEvent } from '../../lib/aging';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';

interface LedgerRow { documentId?: unknown; documentType?: unknown; date?: unknown; amountCents?: unknown; baseClearedCents?: unknown; kind?: unknown; sourceType?: unknown; sourceId?: unknown }
interface PaymentRecord {
  id: string; status?: unknown; paymentDate?: unknown; date?: unknown; voidDate?: unknown; voidedAt?: unknown;
  currency?: unknown; exchangeRate?: unknown;
  allocations?: Array<{ documentId?: unknown; documentType?: unknown; amountCents?: unknown }>;
}

export function agingSettlementEvents(
  ledgerRows: LedgerRow[],
  payments: PaymentRecord[],
  documentType: 'invoice' | 'bill',
  baseCurrency: string,
): SettlementEvent[] {
  const events: SettlementEvent[] = [];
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
      amountCents: Number(r.baseClearedCents) || 0,
      ...(r.kind === undefined ? {} : { kind: String(r.kind) }),
    });
  }
  for (const p of payments) {
    const paidOn = String(p.paymentDate || p.date || '').slice(0, 10);
    if (!paidOn) continue;
    const rate = typeof p.exchangeRate === 'number' && p.exchangeRate > 0 ? p.exchangeRate : 1;
    const currency = typeof p.currency === 'string' && p.currency ? p.currency : baseCurrency;
    const voided = p.status === 'void';
    const voidOn = String(p.voidDate || p.voidedAt || '').slice(0, 10) || paidOn;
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
      events.push({ documentId, documentType, date: paidOn, amountCents: base, kind: 'payment' });
      if (voided) events.push({ documentId, documentType, date: voidOn, amountCents: -base, kind: 'reversal' });
    }
  }
  return events;
}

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
