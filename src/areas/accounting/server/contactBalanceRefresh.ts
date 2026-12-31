import type { DocumentReference, Firestore, Transaction } from '../../../server/db/firestore';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { cashPostedWithDocumentCents, writtenOffBaseCents } from '../../../lib/documentMath';
import { isPostable } from '../../../lib/txFilters';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { computeCustomerBalanceSummary, toBaseCents } from '../../../server/reports/partyReports';
import { takenByRefund } from '../../../server/reports/partySettlements';
import type { PartySettlements } from '../../../lib/partySettlements';
import type { CreditNote, Customer, Invoice, Payment } from '../../../types';

/**
 * The stored customer balance is a cache of what the customer owes in the books. Money paths update it in the
 * same transaction as the document or ledger write, so no screen has to work it out and no path leaves it stale.
 *
 * It starts from the same summary as the Customer Balance Summary report (issued invoices less credits and
 * payments, including unused credits and unapplied payments, in the books' currency), then makes the two ledger
 * corrections the summary does not carry: written-off invoices and cash posted by "mark as paid" on the invoice
 * itself. Manual journal lines on an Accounts Receivable account that name the customer are added too, so a
 * journal adjustment and its reversal move the stored figure with the ledger.
 */
export interface BalanceOverlayDoc {
  id: string;
  data?: Record<string, unknown> | null;
  /** merge the fields into the stored row (default); false replaces the row */
  merge?: boolean;
}

export interface BalanceOverlayTransaction extends BalanceOverlayDoc {
  /** who the entry is with, for an entry that does not name its customer itself (a reversal) */
  customerId?: string;
}

export interface ContactBalanceOverlay {
  invoices?: BalanceOverlayDoc[];
  creditNotes?: BalanceOverlayDoc[];
  payments?: BalanceOverlayDoc[];
  transactions?: BalanceOverlayTransaction[];
  settlements?: Partial<PartySettlements>;
}

export interface ContactBalancePlan {
  customerId: string;
  ref: DocumentReference;
  balanceCents: number;
  previousBalanceCents: number;
  changed: boolean;
}

/** Lock the customer row before reading its documents, so a later payment cannot write an older total. */
async function lockCustomerRow(db: Firestore, tx: Transaction, contactRef: DocumentReference): Promise<void> {
  if (db.sandboxId) return; // drafts commit through the live command's own transaction and lock
  const reader = tx as unknown as { readRows?: (sql: string, params: unknown[]) => Promise<unknown[]> };
  if (typeof reader.readRows !== 'function') return; // the in-memory database runs each transaction alone
  // readRows goes through the transaction's failure state, so a serialization stop retries the whole save.
  await reader.readRows(`select id from ${db.tableSource('customers')} where id = $1 for update`, [contactRef.id]);
}

function applyOverlay<T extends { id?: string }>(rows: T[], overlays: BalanceOverlayDoc[] | undefined): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) byId.set(String(row.id || ''), { ...row });
  for (const overlay of overlays || []) {
    if (overlay.data === null || overlay.data === undefined) {
      byId.delete(overlay.id);
      continue;
    }
    const previous = overlay.merge === false ? {} : (byId.get(overlay.id) || {});
    byId.set(overlay.id, { ...previous, ...overlay.data, id: overlay.id } as T);
  }
  return [...byId.values()];
}

function rowData(doc: { id: string; data: () => Record<string, unknown> }): Record<string, unknown> {
  return { ...doc.data(), id: doc.id };
}

function lineBaseCents(line: Record<string, unknown>, tx: Record<string, unknown>, base: string): number {
  if (typeof line.baseAmountCents === 'number' && Number.isFinite(line.baseAmountCents)) return Math.round(line.baseAmountCents);
  const amount = Number(line.amountCents) || 0;
  const currency = typeof tx.currency === 'string' ? tx.currency : base;
  const rate = typeof tx.exchangeRate === 'number' && tx.exchangeRate > 0 ? tx.exchangeRate : 1;
  return toBaseCents(amount, rate, currency, base);
}

const DOC_LINK_KEYS = ['invoiceId', 'billId', 'paymentId', 'creditNoteId', 'vendorCreditId'] as const;
const hasDocumentLink = (metadata: Record<string, unknown>) => DOC_LINK_KEYS.some(key => typeof metadata[key] === 'string' && metadata[key] !== '');

/**
 * Read and work out one customer's stored balance without writing. Call it before the first write of the
 * transaction; stage the returned plan after the money writes, still in the same transaction.
 */
export async function prepareCustomerBalanceRefresh(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  customerId: string,
  overlay: ContactBalanceOverlay = {},
  workspace?: Record<string, unknown>,
): Promise<ContactBalancePlan | null> {
  if (!customerId) return null;
  const contactRef = db.collection('customers').doc(customerId);
  await lockCustomerRow(db, tx, contactRef);
  const contactSnap = await tx.get(contactRef);
  const contact = contactSnap.data() as Customer | undefined;
  if (!contact || contact.workspaceId !== workspaceId) return null;
  const ws = workspace || (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
  const base = bookCurrencyFrom(ws);
  if (!base) return null;

  const [invoiceSnap, creditSnap, paymentSnap, allocationSnap, refundSnap, manualSnap, accountSnap] = await Promise.all([
    tx.get(db.collection('invoices').where('workspaceId', '==', workspaceId).where('customerId', '==', customerId)),
    tx.get(db.collection('creditNotes').where('workspaceId', '==', workspaceId).where('customerId', '==', customerId)),
    tx.get(db.collection('payments').where('workspaceId', '==', workspaceId)),
    tx.get(db.collection('paymentAllocations').where('workspaceId', '==', workspaceId)),
    tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.type', '==', 'credit-refund')),
    tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where('metadata.customerId', '==', customerId)),
    tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId)),
  ]);

  const invoices = applyOverlay(invoiceSnap.docs.map(d => rowData(d) as unknown as Invoice), overlay.invoices);
  const creditNotes = applyOverlay(creditSnap.docs.map(d => rowData(d) as unknown as CreditNote), overlay.creditNotes);
  const payments = applyOverlay(paymentSnap.docs.map(d => rowData(d) as unknown as Payment), overlay.payments);
  const accounts = accountSnap.docs.map(d => rowData(d));

  const settlements: PartySettlements = { credits: [], payments: [], refunds: [] };
  for (const row of allocationSnap.docs.map(d => d.data() || {})) {
    const both = { sourceId: String(row.sourceId || ''), date: String(row.date || '').slice(0, 10) };
    const cleared = Number(row.baseClearedCents) || 0;
    if (row.sourceType === 'payment') settlements.payments.push({ ...both, cents: Number(row.amountCents) || 0, cleared });
    else if ((row.sourceType === 'creditNote' || row.sourceType === 'vendorCredit') && cleared !== (Number(row.baseSettledCents) || 0)) {
      settlements.credits.push({ ...both, difference: cleared - (Number(row.baseSettledCents) || 0) });
    }
  }
  const standingRefunds = new Set(creditNotes.flatMap(cn => (((cn as unknown as { refundTransactionIds?: unknown[] }).refundTransactionIds) || []).map(String)));
  for (const doc of refundSnap.docs) {
    if (!standingRefunds.has(doc.id)) continue;
    const entry = { ...doc.data(), id: doc.id } as Record<string, unknown> & { metadata?: Record<string, unknown>; date?: unknown };
    const taken = takenByRefund(entry);
    settlements.refunds.push({
      sourceId: String((entry.metadata as Record<string, unknown> | undefined)?.refundOfCreditId || ''),
      date: String(entry.date || '').slice(0, 10),
      cents: Number((entry.metadata as Record<string, unknown> | undefined)?.documentAmountCents ?? taken) || 0,
      taken,
    });
  }
  settlements.credits.push(...(overlay.settlements?.credits || []));
  settlements.payments.push(...(overlay.settlements?.payments || []));
  settlements.refunds.push(...(overlay.settlements?.refunds || []));

  const today = new Date().toISOString().slice(0, 10);
  const [summary] = computeCustomerBalanceSummary(
    [{ ...contact, id: customerId }],
    invoices,
    payments,
    creditNotes,
    base,
    today,
    undefined,
    undefined,
    settlements,
  );
  let balanceCents = summary?.balanceCents || 0;

  // The summary counts issued invoices at their full total. The ledger also removes what was written off and
  // what an invoice-marked-paid posting cleared without a payment record.
  for (const invoice of invoices) {
    if (String(invoice.status || '') === 'draft' || String(invoice.status || '') === 'rejected'
      || String(invoice.status || '') === 'void' || String(invoice.status || '') === 'cancelled') continue;
    balanceCents -= writtenOffBaseCents(invoice, base);
    const ownCash = cashPostedWithDocumentCents(invoice);
    if (ownCash > 0) balanceCents -= toBaseCents(ownCash, invoice.exchangeRate, invoice.currency, base);
  }

  // Manual journal lines on Accounts Receivable that name this customer move the same balance.
  const manual = new Map<string, Record<string, unknown>>();
  for (const doc of manualSnap.docs) manual.set(doc.id, { ...doc.data(), id: doc.id });
  for (const change of overlay.transactions || []) {
    if (change.data === null || change.data === undefined) {
      manual.delete(change.id);
      continue;
    }
    const meta = (change.data.metadata || {}) as Record<string, unknown>;
    const belongs = change.customerId ? change.customerId === customerId : meta.customerId === customerId;
    if (belongs) manual.set(change.id, { ...change.data, id: change.id });
    else manual.delete(change.id);
  }
  const reversalRefs = [...manual.values()]
    .map(entry => (entry.metadata as Record<string, unknown> | undefined)?.reversalEventId)
    .filter((id): id is string => typeof id === 'string' && id !== '' && !manual.has(id))
    .map(id => db.collection('transactions').doc(id));
  if (reversalRefs.length > 0) {
    const snaps = await tx.getAll(...reversalRefs);
    for (const snap of snaps) {
      if (snap.exists) manual.set(snap.id, { ...(snap.data() || {}), id: snap.id });
    }
  }
  const arAccounts = new Set(accounts.filter(account => resolveAccountRole(account as never) === 'ar').map(account => String(account.id)));
  for (const entry of manual.values()) {
    if (!isPostable(entry as never)) continue;
    const metadata = (entry.metadata || {}) as Record<string, unknown>;
    if (hasDocumentLink(metadata)) continue;
    const lines = Array.isArray(entry.lines) ? entry.lines as Array<Record<string, unknown>> : [];
    for (const line of lines) {
      if (!arAccounts.has(String(line.accountId || ''))) continue;
      balanceCents += lineBaseCents(line, entry, base);
    }
  }

  const previousBalanceCents = Number(contact.balanceCents) || 0;
  const next = Math.round(balanceCents);
  return {
    customerId,
    ref: contactRef as unknown as DocumentReference,
    balanceCents: next,
    previousBalanceCents,
    changed: next !== previousBalanceCents,
  };
}

/** Add the prepared cache updates to the same transaction that made the money change. */
export function stageCustomerBalanceRefresh(tx: Transaction, plans: Array<ContactBalancePlan | null | undefined>): void {
  const seen = new Set<string>();
  for (const plan of plans) {
    if (!plan || !plan.changed || seen.has(plan.customerId)) continue;
    seen.add(plan.customerId);
    tx.update(plan.ref as never, { balanceCents: plan.balanceCents, updatedAt: new Date().toISOString() });
  }
}

/** Prepare each customer once, combining overlays that belong to the same customer. */
export async function prepareCustomerBalanceRefreshes(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  targets: Array<{ customerId: string; overlay?: ContactBalanceOverlay }>,
  workspace?: Record<string, unknown>,
): Promise<ContactBalancePlan[]> {
  const combined = new Map<string, ContactBalanceOverlay>();
  for (const target of targets) {
    if (!target.customerId) continue;
    const current = combined.get(target.customerId) || {};
    const next: ContactBalanceOverlay = {
      invoices: [...(current.invoices || []), ...(target.overlay?.invoices || [])],
      creditNotes: [...(current.creditNotes || []), ...(target.overlay?.creditNotes || [])],
      payments: [...(current.payments || []), ...(target.overlay?.payments || [])],
      transactions: [...(current.transactions || []), ...(target.overlay?.transactions || [])],
      settlements: {
        credits: [...(current.settlements?.credits || []), ...(target.overlay?.settlements?.credits || [])],
        payments: [...(current.settlements?.payments || []), ...(target.overlay?.settlements?.payments || [])],
        refunds: [...(current.settlements?.refunds || []), ...(target.overlay?.settlements?.refunds || [])],
      },
    };
    combined.set(target.customerId, next);
  }
  const plans: ContactBalancePlan[] = [];
  for (const [customerId, overlay] of combined) {
    const plan = await prepareCustomerBalanceRefresh(db, tx, workspaceId, customerId, overlay, workspace);
    if (plan) plans.push(plan);
  }
  return plans;
}
