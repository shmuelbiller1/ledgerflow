import type { Firestore, Transaction as FirestoreTransaction } from '../../../server/db/firestore';
import { documentInputRefusal } from './inputValueChecks';
import { missingPartyProblem } from '../domain/entryInputGuards';

/**
 * The invoice refusal adapter kept for the posting service, which imports this name. It delegates to the one shared
 * document check, so the save commands, the post command and the screen's post route all return the same code and
 * sentence.
 */
export class InvoiceInputRefusal extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly details?: unknown) {
    super(message);
    this.name = 'InvoiceInputRefusal';
  }
}

export interface InvoiceInputOptions {
  /** Ask whether the customer is in these books. Off at the post door: posting writes no customer, and an invoice
   *  saved before its customer was removed must still be able to post (the save has already asked). */
  parties?: boolean;
  /** Use the command's open transaction for every authority and target read. */
  transaction?: FirestoreTransaction;
}

export async function invoiceInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
  options: InvoiceInputOptions = {},
): Promise<InvoiceInputRefusal | null> {
  const refusal = await documentInputRefusal(db, workspaceId, 'invoices', data, touched, options);
  return refusal ? new InvoiceInputRefusal(refusal.message, refusal.status, refusal.code, refusal.details) : null;
}

/**
 * TB-14 (#2086): a bill names a supplier that must be in these books, checked the same way as an invoice's
 * customer: a missing id is bad input (400), and an id that belongs to another workspace is a wrong reference (403).
 * An email receipt may be staged as a draft without a supplier, so no id means nothing to ask here.
 * A partner bill proposal also stages its not-yet-saved supplier as an explicit `unverified:` placeholder;
 * the person resolves it in review, so that placeholder is not a vendor id to look up here.
 * A bill draft may name its supplier in words before that supplier is saved (the same rule as agentPrepare);
 * only an id with no vendor name must already be a vendor of these books.
 */
export async function billInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  options: { transaction?: FirestoreTransaction } = {},
): Promise<InvoiceInputRefusal | null> {
  if (typeof data.vendorId !== 'string' || !data.vendorId || data.vendorId.startsWith('unverified:')) return null;
  if (typeof data.vendorName === 'string' && data.vendorName.trim()) return null;
  const ref = db.collection('vendors').doc(data.vendorId);
  const vendor = options.transaction ? await options.transaction.get(ref) : await ref.get();
  const stored = vendor.data() as { workspaceId?: unknown } | undefined;
  const missing = missingPartyProblem('supplier', data.vendorId, !!stored && stored.workspaceId === workspaceId);
  return missing ? new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT') : null;
}
