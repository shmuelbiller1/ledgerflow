/**
 * FLO-6: the customer's billing address, read on the server for the US sales tax lookup — by Flo's
 * `lookup_us_sales_tax` and by the invoice screen (`GET /api/v1/tax/address-rate?customerId=…`).
 *
 * Flo used to pass a street address it could only have typed from the conversation (the read-only assistant
 * never sees a customer's address: it is not in sandboxTools.LIVE_RECORD_FIELDS), and the invoice screen sent
 * the address from the browser's copy of the customer. Now both name the customer and the server reads it in the
 * books asked about (this workspace only; a deleted one is not found). The state is the customer's tax place
 * (metadata.taxPlace, what the invoice's tax suggestion uses) when it has one, else the state in the saved address
 * (USPS recognition only, src/lib/usAddressStateZip.ts); when both are there they must agree. The address text is
 * never returned to the model; the answer says which customer and state it used.
 *
 * Ship-to: customers have one saved address today (`address`); when a ship-to address is added it goes first
 * here (destination sourcing), with the billing address as the fallback.
 */
import { parseUsStateAndZip, US_POSTAL_REGIONS, type UsAddressProblem } from '../../lib/usAddressStateZip';
import type { Firestore } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';
import type { UsTaxQuery } from '../../areas/tax/server/usTaxService';

type Refusal = 'no-address' | 'not-us-address' | 'not-us-customer' | 'address-place-conflict' | 'invalid-tax-place';
export type CustomerTaxAddress =
  | { ok: true; customer: { id: string; name: string }; state: string; address: string; addressKind: 'billing'; stateFrom: 'tax place' | 'address' }
  | { ok: false; reason: Refusal; customer: { id: string; name: string }; message: string };

const PROBLEM: Record<UsAddressProblem, string> = {
  'no-region': 'it has no US state',
  'invalid-region': 'its state is not a US state',
  'invalid-zip': 'its ZIP code is not a valid US ZIP',
  'foreign-country': 'it is outside the United States',
  'ambiguous-address': 'it has more than one city/state line',
  'conflicting-fields': 'its state and ZIP disagree',
  'military-mail': 'it is a military mail address',
};

const US_COUNTRY = /^(?:US|USA|U\.S\.A?\.?|UNITED STATES(?: OF AMERICA)?)$/i;
/**
 * The customer's tax place: undefined when none is set, `{ us: false }` for another country, else its US state. A state
 * that is filled in but is not a USPS code (the customer form takes any short text, e.g. "TEX") comes back as `invalid`:
 * it is refused, never replaced by the address's state.
 */
function taxPlaceState(metadata: unknown): { us: false; country: string } | { us: true; state?: string; invalid?: string } | undefined {
  const place = (metadata as { taxPlace?: { country?: unknown; state?: unknown; region?: unknown } } | undefined)?.taxPlace;
  if (!place || typeof place !== 'object') return undefined;
  const country = typeof place.country === 'string' ? place.country.trim() : '';
  if (country && !US_COUNTRY.test(country)) return { us: false, country };
  const raw = typeof place.state === 'string' && place.state.trim() ? place.state : typeof place.region === 'string' ? place.region : '';
  const state = raw.trim().toUpperCase();
  if (!country && !state) return undefined;
  if (!state) return { us: true };
  return Object.prototype.hasOwnProperty.call(US_POSTAL_REGIONS, state) ? { us: true, state } : { us: true, invalid: raw.trim() };
}

export async function customerTaxAddress(books: Firestore, workspaceId: string, customerId: string): Promise<CustomerTaxAddress> {
  if (customerId.includes('/')) throw new CommandRefusal('An id cannot contain a slash', 400, 'INVALID_INPUT');
  const doc = await books.collection('customers').doc(customerId).get();
  const data = doc.data() as Record<string, unknown> | undefined;
  if (!doc.exists || data?.workspaceId !== workspaceId || data.deleted === true || data.isDeleted === true) {
    throw new CommandRefusal('No such customer in these books', 404, 'NOT_FOUND');
  }
  const customer = { id: doc.id, name: typeof data.name === 'string' ? data.name : '' };
  const label = customer.name || 'This customer';
  const refuse = (reason: Refusal, message: string): CustomerTaxAddress => ({ ok: false, reason, customer, message: `${message}; never guess a rate.` });
  const place = taxPlaceState(data.metadata);
  if (place && !place.us) return refuse('not-us-customer', `${label}'s tax place is ${place.country}, not the United States: US sales tax does not apply`);
  if (place?.invalid) return refuse('invalid-tax-place', `${label}'s tax place state "${place.invalid}" is not a US state code. Ask the person to correct the customer's tax place`);
  const address = typeof data.address === 'string' ? data.address.replace(/\s+/g, ' ').trim() : '';
  if (address.length < 5) return refuse('no-address', `${label} has no saved address. Ask for the address, or save it on the customer first`);
  const parsed = parseUsStateAndZip(typeof data.address === 'string' ? data.address : '');
  const placeState = place?.us ? place.state : undefined;
  // an address without a state line is still a street address when the tax place gives the state
  const addressUsable = parsed.state && !parsed.issue;
  if (!addressUsable && !(placeState && parsed.issue === 'no-region')) {
    return refuse('not-us-address', `${label}'s saved address cannot be used for US sales tax: ${PROBLEM[parsed.issue ?? 'no-region']}. Ask the person to correct the address`);
  }
  if (placeState && parsed.state && !parsed.issue && placeState !== parsed.state) {
    return refuse('address-place-conflict', `${label}'s saved address is in ${parsed.state} but its tax place is ${placeState}. Ask the person which is right and correct the customer`);
  }
  const state = placeState ?? parsed.state!;
  return { ok: true, customer, state, address, addressKind: 'billing', stateFrom: placeState ? 'tax place' : 'address' };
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
