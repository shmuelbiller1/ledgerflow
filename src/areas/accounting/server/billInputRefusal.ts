import type { Firestore } from '../../../server/db/firestore';
import { missingPartyProblem } from '../domain/entryInputGuards';
import { InvoiceInputRefusal } from './invoiceInputRefusal';

/**
 * TB-14 (#2086): a bill saved or previewed through the document commands with a vendor that is not in these books.
 * Same answer as an invoice's unknown customer: 400 for an id in no books, 403 for one that exists in another set
 * of books (so the difference cannot be used to probe ids). `touched` limits an update to the fields the caller sent.
 */
export async function billInputRefusal(
  db: Firestore,
  workspaceId: string,
  data: Record<string, unknown>,
  touched?: ReadonlySet<string>,
): Promise<InvoiceInputRefusal | null> {
  if (touched && !touched.has('vendorId')) return null;
  const vendorId = typeof data.vendorId === 'string' ? data.vendorId.trim() : '';
  if (!vendorId) return null;
  const vendor = await db.collection('vendors').doc(vendorId).get();
  const stored = vendor.data() as { workspaceId?: unknown } | undefined;
  if (stored && stored.workspaceId === workspaceId) return null;
  const missing = missingPartyProblem('supplier', vendorId, false);
  if (!missing) return null;
  // An id saved in another set of books is a wrong reference: 403, even when a name is beside it, so the answer
  // cannot be used to probe ids.
  if (stored) return new InvoiceInputRefusal(missing, 403, 'WRONG_WORKSPACE');
  // No saved vendor: a non-empty supplier name means the caller names a supplier that is not saved yet
  // (Evidence Intake's unmatched: id, an outside assistant's unverified: id, a sandbox correction, or a label edit).
  // Those paths worked on main, so only a bare made-up id with no name is refused.
  if (typeof data.vendorName === 'string' && data.vendorName.trim()) return null;
  return new InvoiceInputRefusal(missing, 400, 'INVALID_INPUT');
}
