import { recordId, z } from '../../lib/validation';

import { writerRoleRequired } from './sharedRefusals';

import { isOpenBill, isOpenInvoice } from '../../lib/txFilters';
import { openBaseCents } from '../reports/partyReports';
import { HttpError } from '../auth/requestUser';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import type { CommandContext, CommandDefinition } from './types';
import { prepareCustomerBalanceRefresh } from '../../areas/accounting/server/contactBalanceRefresh';
import type { Firestore } from '../db/firestore';

/**
 * The balance a contact's row carries: what is still owed to a customer, or by us to a vendor.
 *
 * The browser computed it. It read every invoice (or bill) for the party with `getDocs`, filtered the open
 * ones, converted each to the base currency and wrote `balanceCents` back — so the number depended on rows the
 * open tab could see, and two tabs that synced a moment apart wrote different balances for the same party
 * without either being wrong. The rows are the workspace's record; the sum belongs with them.
 *
 * What this is *not*: a posting. Nothing here touches the ledger, an account, a tax figure or a document — it
 * replaces a cached total on one contact row with the total of that contact's own open documents.
 */
const idSchema = recordId;

export const contactBalanceInput = z.object({ id: idSchema }).strict();

const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
type BalanceInput = z.output<typeof contactBalanceInput>;
type BalanceResult = { id: string; balanceCents: number; openDocuments: number; baseCurrency: string };

interface ContactBalanceSpec {
  /** the command's name — `customer.balance`, `vendor.balance` */
  name: `${string}.${string}`;
  /** the collection the contact lives in */
  contacts: string;
  /** the documents that make up the balance, and the field that names the contact on them */
  documents: string;
  partyField: string;
  isOpen: (document: { status?: string } | null | undefined) => boolean;
  /** what the balance means, for the sentence the command describes itself with */
  meaning: string;
  example: Record<string, unknown>;
}

/**
 * One handler for both directions. A customer's balance is what they still owe us and a vendor's is what we
 * still owe them, but the arithmetic — open documents, amount due, converted to the base currency, summed — is
 * the same, and keeping it in one place is the point: two copies is how the browser's sum and a report's sum
 * started to differ.
 */
function balanceCommand(spec: ContactBalanceSpec): CommandDefinition<typeof contactBalanceInput, BalanceResult> {
  return {
    name: spec.name,
    input: contactBalanceInput,
    roles: ROLES,
    async handler(ctx: CommandContext, tx, input: BalanceInput) {
      const contactRef = ctx.db.collection(spec.contacts).doc(input.id);
      const snapshot = await tx.get(contactRef);
      const contact = snapshot.data();
      if (!snapshot.exists || contact?.workspaceId !== ctx.workspaceId) {
        throw Object.assign(new HttpError('This contact is not in the selected workspace.', 404), { code: 'NOT_FOUND' });
      }
      const documents = await tx.get(
        ctx.db.collection(spec.documents)
          .where('workspaceId', '==', ctx.workspaceId)
          .where(spec.partyField, '==', input.id),
      );
      const open = documents.docs.map(row => row.data()).filter(spec.isOpen);
      // the party's open balance is converted into the book's own currency: without one there is nothing to sum it in
      const base = bookCurrencyFrom(ctx.workspace);
      if (!base) throw new HttpError(BOOK_CURRENCY_MISSING, 409);
      const balanceCents = spec.contacts === 'customers'
        ? (await prepareCustomerBalanceRefresh(ctx.db, tx, ctx.workspaceId, input.id, {}, ctx.workspace))?.balanceCents ?? 0
        : open.reduce((sum, document) => sum
          + openBaseCents(document as Parameters<typeof openBaseCents>[0], base), 0);

      const now = new Date().toISOString();
      tx.update(contactRef, { balanceCents, updatedAt: now });
      return { id: input.id, balanceCents, openDocuments: open.length, baseCurrency: base };
    },
    async preview(ctx: CommandContext, input: BalanceInput) {
      const snapshot = await ctx.db.collection(spec.contacts).doc(input.id).get();
      if (!snapshot.exists || snapshot.data()?.workspaceId !== ctx.workspaceId) {
        throw new HttpError('This contact is not in the selected workspace.', 404);
      }
      const documents = await ctx.db.collection(spec.documents)
        .where('workspaceId', '==', ctx.workspaceId)
        .where(spec.partyField, '==', input.id)
        .get();
      const open = documents.docs.map(row => row.data()).filter(spec.isOpen);
      return {
        title: `Recalculate the balance of ${String(snapshot.data()?.name || input.id)}`,
        lines: [`${open.length} open document${open.length === 1 ? '' : 's'}`, 'No document is changed; one cached total is refreshed.'],
      };
    },
    audit(_input: BalanceInput, result: BalanceResult) {
      return {
        action: 'CONTACT_BALANCE_REFRESHED',
        entityType: spec.contacts,
        entityId: result.id,
        description: `Balance of ${spec.meaning}: ${result.balanceCents} ${result.baseCurrency} from ${result.openDocuments} open document(s)`,
        details: { balanceCents: result.balanceCents, openDocuments: result.openDocuments },
      };
    },
    inverse() { return null; },
    apiKeyScope: spec.documents === 'bills' ? 'write:vendors' : 'write:customers',
    risk: 'normal',
    describe: {
      sentence: `Recompute the stored balance of ${spec.meaning} from the open documents the workspace holds, so a cached total cannot disagree with the records; do not use it to post, pay or settle anything.`,
      example: spec.example,
      refusals: [
        { code: 'NOT_FOUND', when: 'The contact is not in the selected workspace.', next: 'Reload the contact list and choose a contact in this workspace.' },
        writerRoleRequired,
      ],
      // A vendor balance is followed by a bill, never a customer invoice.
      next: [spec.documents === 'bills'
        ? { command: 'bill.create', label: 'Record a bill' }
        : { command: 'invoice.create', label: 'New invoice' }],
    },
  };
}

/**
 * Refresh the stored balance of the contact a document or payment belongs to, outside a command's own
 * transaction (for example right after a payment is recorded). Returns null when the contact is gone or the
 * workspace has no book currency to sum the open documents in.
 */
export async function refreshStoredContactBalance(
  db: Firestore,
  workspaceId: string,
  kind: 'customer' | 'vendor',
  id: string,
): Promise<BalanceResult | null> {
  const spec = kind === 'customer'
    ? { contacts: 'customers', documents: 'invoices', partyField: 'customerId', isOpen: isOpenInvoice }
    : { contacts: 'vendors', documents: 'bills', partyField: 'vendorId', isOpen: isOpenBill };
  return db.runTransaction(async tx => {
    const contactRef = db.collection(spec.contacts).doc(id);
    const snapshot = await tx.get(contactRef);
    const contact = snapshot.data();
    if (!snapshot.exists || contact?.workspaceId !== workspaceId) return null;
    const documents = await tx.get(
      db.collection(spec.documents)
        .where('workspaceId', '==', workspaceId)
        .where(spec.partyField, '==', id),
    );
    const open = documents.docs.map(row => row.data()).filter(spec.isOpen);
    const workspace = (await tx.get(db.collection('workspaces').doc(workspaceId))).data();
    const base = bookCurrencyFrom(workspace);
    if (!base) return null;
    const balanceCents = open.reduce((sum, document) => sum
      + openBaseCents(document as Parameters<typeof openBaseCents>[0], base), 0);
    tx.update(contactRef, { balanceCents, updatedAt: new Date().toISOString() });
    return { id, balanceCents, openDocuments: open.length, baseCurrency: base };
  });
}

/** Refresh the stored balance of every contact a payment touches, including a party named only on its allocations. */
export async function refreshPaymentContactBalances(
  db: Firestore,
  workspaceId: string,
  payment: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (!payment) return;
  const refs = new Map<string, 'customer' | 'vendor'>();
  if (typeof payment.customerId === 'string' && payment.customerId) refs.set(`customer:${payment.customerId}`, 'customer');
  if (typeof payment.vendorId === 'string' && payment.vendorId) refs.set(`vendor:${payment.vendorId}`, 'vendor');
  if (!refs.size && Array.isArray(payment.allocations)) {
    for (const raw of payment.allocations) {
      const allocation = raw as { documentId?: unknown; documentType?: unknown };
      if (typeof allocation.documentId !== 'string' || !allocation.documentId) continue;
      const collection = allocation.documentType === 'invoice' ? 'invoices' : allocation.documentType === 'bill' ? 'bills' : '';
      if (!collection) continue;
      const document = (await db.collection(collection).doc(allocation.documentId).get()).data();
      if (document?.workspaceId !== workspaceId) continue;
      if (typeof document.customerId === 'string' && document.customerId) refs.set(`customer:${document.customerId}`, 'customer');
      if (typeof document.vendorId === 'string' && document.vendorId) refs.set(`vendor:${document.vendorId}`, 'vendor');
    }
  }
  // Customer balances are refreshed inside the payment's own transaction now; this follows suppliers only.
  await Promise.all([...refs.entries()].filter(([, kind]) => kind === 'vendor')
    .map(([key, kind]) => refreshStoredContactBalance(db, workspaceId, kind, key.slice(key.indexOf(':') + 1))));
}

export const customerBalanceCommand = balanceCommand({
  name: 'customer.balance',
  contacts: 'customers',
  documents: 'invoices',
  partyField: 'customerId',
  isOpen: isOpenInvoice,
  meaning: 'a customer (what they still owe)',
  example: { id: 'customer_123' },
});

export const vendorBalanceCommand = balanceCommand({
  name: 'vendor.balance',
  contacts: 'vendors',
  documents: 'bills',
  partyField: 'vendorId',
  isOpen: isOpenBill,
  meaning: 'a vendor (what we still owe)',
  example: { id: 'vendor_123' },
});
