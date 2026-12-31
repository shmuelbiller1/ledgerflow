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
  // Evidence Intake prepares a draft bill for a supplier it has not matched yet: its id is a placeholder with the
  // supplier name beside it, not a reference to a saved vendor.
  if (vendorId.startsWith('unmatched:') && typeof data.vendorName === 'string' && data.vendorName.trim()) return null;
  const vendor = await db.collection('vendors').doc(vendorId).get();
  const stored = vendor.data() as { workspaceId?: unknown } | undefined;
  const missing = missingPartyProblem('supplier', vendorId, !!stored && stored.workspaceId === workspaceId);
  if (!missing) return null;
  return new InvoiceInputRefusal(missing, stored ? 403 : 400, stored ? 'WRONG_WORKSPACE' : 'INVALID_INPUT');
}
