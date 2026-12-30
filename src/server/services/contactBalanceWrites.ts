import type { Firestore, Transaction } from '../db/firestore';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { isOpenBill, isOpenInvoice } from '../../lib/txFilters';
import { openBaseCents } from '../reports/partyReports';

/** One document as it will look after this transaction's writes (data null = deleted). */
export interface BalanceDocumentOverride {
  collection: 'invoices' | 'bills';
  id: string;
  data: Record<string, unknown> | null;
}

export interface PlannedContactBalanceWrites {
  /** Run after every read of the transaction and after its document writes. */
  write: () => void;
}

/**
 * Recalculates the stored balance of each customer/vendor touched by a write, from the same
 * definition as the contact balance command: open invoices (customers) or open bills (vendors)
 * in the books' currency. Reads inside the transaction; returns a write callback so callers can
 * finish their own reads first. `overrides` carry documents created, changed, deleted or moved.
 */
export async function planContactBalanceWrites(
  db: Firestore,
  tx: Pick<Transaction, 'get' | 'update'>,
  input: {
    workspaceId: string;
    workspace: Record<string, unknown>;
    customerIds?: Iterable<string>;
    vendorIds?: Iterable<string>;
    overrides?: readonly BalanceDocumentOverride[];
  },
): Promise<PlannedContactBalanceWrites> {
  const base = bookCurrencyFrom(input.workspace);
  const overrides = input.overrides ?? [];
  const updates: Array<() => void> = [];
  const now = new Date().toISOString();
  if (!base) return { write: () => {} };

  const asDoc = (id: string, data: Record<string, unknown>) => ({ id, ...data });

  for (const partyId of new Set(input.customerIds ?? [])) {
    if (!partyId) continue;
    const ref = db.collection('customers').doc(partyId);
    const snap = await tx.get(ref);
    const contact = snap.exists ? (snap.data() as Record<string, unknown>) : undefined;
    if (!contact || String(contact.workspaceId || '') !== input.workspaceId) continue;
    const existing = await tx.get(db.collection('invoices').where('workspaceId', '==', input.workspaceId).where('customerId', '==', partyId));
    const docs = new Map<string, Record<string, unknown>>();
    for (const d of existing.docs) docs.set(d.id, d.data() as Record<string, unknown>);
    for (const o of overrides) {
      if (o.collection !== 'invoices') continue;
      if (o.data === null) { docs.delete(o.id); continue; }
      if (String(o.data.workspaceId || '') !== input.workspaceId) { docs.delete(o.id); continue; }
      if (String(o.data.customerId || '') === partyId) docs.set(o.id, o.data);
      else docs.delete(o.id);
    }
    const balanceCents = [...docs.entries()].reduce((sum, [id, data]) => {
      const doc = asDoc(id, data) as { status?: string } & Parameters<typeof openBaseCents>[0];
      return isOpenInvoice(doc) ? sum + openBaseCents(doc, base) : sum;
    }, 0);
    updates.push(() => tx.update(ref, { balanceCents, updatedAt: now }));
  }

  for (const partyId of new Set(input.vendorIds ?? [])) {
    if (!partyId) continue;
    const ref = db.collection('vendors').doc(partyId);
    const snap = await tx.get(ref);
    const contact = snap.exists ? (snap.data() as Record<string, unknown>) : undefined;
    if (!contact || String(contact.workspaceId || '') !== input.workspaceId) continue;
    const existing = await tx.get(db.collection('bills').where('workspaceId', '==', input.workspaceId).where('vendorId', '==', partyId));
    const docs = new Map<string, Record<string, unknown>>();
    for (const d of existing.docs) docs.set(d.id, d.data() as Record<string, unknown>);
    for (const o of overrides) {
      if (o.collection !== 'bills') continue;
      if (o.data === null) { docs.delete(o.id); continue; }
      if (String(o.data.workspaceId || '') !== input.workspaceId) { docs.delete(o.id); continue; }
      if (String(o.data.vendorId || '') === partyId) docs.set(o.id, o.data);
      else docs.delete(o.id);
    }
    const balanceCents = [...docs.entries()].reduce((sum, [id, data]) => {
      const doc = asDoc(id, data) as { status?: string } & Parameters<typeof openBaseCents>[0];
      return isOpenBill(doc) ? sum + openBaseCents(doc, base) : sum;
    }, 0);
    updates.push(() => tx.update(ref, { balanceCents, updatedAt: now }));
  }

  return { write: () => { for (const update of updates) update(); } };
}
