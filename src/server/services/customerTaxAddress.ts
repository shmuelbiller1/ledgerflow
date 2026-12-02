/**
 * FLO-6: the customer's billing address, read on the server for Flo's US sales tax lookup.
 *
 * Flo used to pass a street address to `lookup_us_sales_tax`, which it could only have typed from the
 * conversation: the read-only assistant never sees a customer's address (it is not in the live record
 * projection, sandboxTools.LIVE_RECORD_FIELDS). Now Flo names the customer and the server reads that customer
 * in the books the tool is bound to (this workspace only; a deleted one is not found), takes the state from
 * the saved address (USPS recognition only, src/lib/usAddressStateZip.ts) and asks the shared tax service. The
 * address text itself is never returned to the model; the answer says which customer and state it used.
 *
 * Ship-to: customers have one saved address today (`address`); when a ship-to address is added it goes first
 * here (destination sourcing), with the billing address as the fallback.
 */
import { parseUsStateAndZip, type UsAddressProblem } from '../../lib/usAddressStateZip';
import type { Firestore } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import type { UsTaxQuery } from './usTaxService';

export type CustomerTaxAddress =
  | { ok: true; customer: { id: string; name: string }; state: string; address: string; addressKind: 'billing' }
  | { ok: false; reason: 'no-address' | 'not-us-address'; customer: { id: string; name: string }; message: string };

const PROBLEM: Record<UsAddressProblem, string> = {
  'no-region': 'it has no US state',
  'invalid-region': 'its state is not a US state',
  'invalid-zip': 'its ZIP code is not a valid US ZIP',
  'foreign-country': 'it is outside the United States',
  'ambiguous-address': 'it has more than one city/state line',
  'conflicting-fields': 'its state and ZIP disagree',
  'military-mail': 'it is a military mail address',
};

export async function customerTaxAddress(books: Firestore, workspaceId: string, customerId: string): Promise<CustomerTaxAddress> {
  if (customerId.includes('/')) throw new CommandRefusal('An id cannot contain a slash', 400, 'INVALID_INPUT');
  const doc = await books.collection('customers').doc(customerId).get();
  const data = doc.data() as Record<string, unknown> | undefined;
  if (!doc.exists || data?.workspaceId !== workspaceId || data.deleted === true || data.isDeleted === true) {
    throw new CommandRefusal('No such customer in these books', 404, 'NOT_FOUND');
  }
  const customer = { id: doc.id, name: typeof data.name === 'string' ? data.name : '' };
  const label = customer.name || 'This customer';
  const address = typeof data.address === 'string' ? data.address.replace(/\s+/g, ' ').trim() : '';
  if (address.length < 5) {
    return { ok: false, reason: 'no-address', customer, message: `${label} has no saved address. Ask for the address, or save it on the customer first; never guess a rate.` };
  }
  const parsed = parseUsStateAndZip(typeof data.address === 'string' ? data.address : '');
  if (!parsed.state || parsed.issue) {
    const why = PROBLEM[parsed.issue ?? 'no-region'];
    return { ok: false, reason: 'not-us-address', customer, message: `${label}'s saved address cannot be used for US sales tax: ${why}. Ask the person to correct the address; never guess a rate.` };
  }
  return { ok: true, customer, state: parsed.state, address, addressKind: 'billing' };
}

/** The tool's input after validation (assistantToolDefinitions.lookupUsSalesTaxInput). */
export interface TaxLookupInput { customerId?: string; state?: string; address?: string; date?: string; code?: string }

/**
 * Flo's `lookup_us_sales_tax`: by customer (address read here) or by a typed state and address. `lookup` is the
 * shared tax service (usTaxLive.lookupUsSalesTaxFor), passed in so the address it is asked about can be checked.
 */
export async function lookupUsSalesTaxForTool<T extends object>(books: Firestore, workspaceId: string, input: TaxLookupInput,
  lookup: (q: UsTaxQuery) => Promise<T>) {
  const { customerId, state, address, ...rest } = input;
  if (customerId) {
    const place = await customerTaxAddress(books, workspaceId, customerId);
    if (!place.ok) return place;
    const answer = await lookup({ ...rest, state: place.state, address: place.address });
    return { ...answer, customer: place.customer, state: place.state, addressFrom: `the customer's saved ${place.addressKind} address` };
  }
  if (!state || !address) throw new CommandRefusal('Give a customerId, or a state and an address', 400, 'INVALID_INPUT');
  return lookup({ ...rest, state: state.toUpperCase(), address: address.replace(/\s+/g, ' ') });
}
