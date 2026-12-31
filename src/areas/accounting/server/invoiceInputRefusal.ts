import type { Firestore } from '../../../server/db/firestore';
import { documentInputRefusal } from './inputValueChecks';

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
