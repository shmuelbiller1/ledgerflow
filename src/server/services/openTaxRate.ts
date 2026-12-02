/**
 * US sales tax rate for a street address from OpenTaxRate (opentaxrate.com, owner 29 Nov): the states' own
 * address ranges and boundaries, refreshed monthly, MIT-licensed. It gives the general combined rate only;
 * what is taxable, exemptions, holidays and nexus stay with LedgerFlow's own tables (usInvoiceTax.ts).
 * Without OPENTAXRATE_API_KEY the lookup says "not set up" and the invoice keeps the state rate.
 */
import type { TaxComponent } from '../../lib/tax/resolveLineTax';

export const OPENTAXRATE_HOST = 'api.opentaxrate.com';

export interface AddressRate { rate: number; components: TaxComponent[]; source?: string }

export type AddressRateAnswer =
  | ({ ok: true } & AddressRate)
  | { ok: false; reason: 'not-set-up' | 'bad-request' | 'declined' | 'other-state' | 'daily-limit' | 'no-credit' | 'busy' | 'failed'; message: string };

/** The plain fields the caller sends; anything else is dropped. */
export interface AddressQuery { state: string; address: string; date?: string }

/** GET a path on OpenTaxRate with the key; the status and parsed body (body undefined when not JSON). */
export type OpenTaxRateGet = (path: string, apiKey: string) => Promise<{ status: number; body: unknown }>;

const LEVELS: Record<string, TaxComponent['level']> = { state: 'state', county: 'county', city: 'city' };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const fraction = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1 ? n : undefined);

/** The address query, or why it cannot be asked. */
export function addressQuery(raw: Record<string, unknown>): AddressQuery | string {
  const state = String(raw.state ?? '').trim().toUpperCase();
  const address = String(raw.address ?? '').replace(/\s+/g, ' ').trim();
  const date = raw.date === undefined || raw.date === '' ? undefined : String(raw.date);
  if (!/^[A-Z]{2}$/.test(state)) return 'state must be a two-letter US state code';
  if (address.length < 5 || address.length > 300) return 'address must be a street address of 5 to 300 characters';
  if (date !== undefined && !ISO.test(date)) return 'date must be YYYY-MM-DD';
  return { state, address, ...(date ? { date } : {}) };
}

export function openTaxRatePath(q: AddressQuery): string {
  const params = new URLSearchParams({ state: q.state, address: q.address });
  if (q.date) params.set('date', q.date);
  return `/v1/rate?${params.toString()}`;
}

/** The combined rate and its parts from a 200 answer; undefined when it is not one LedgerFlow can trust. */
export function parseOpenTaxRate(body: unknown): AddressRate | undefined {
  const b = body as { rate?: unknown; parts?: unknown; source?: unknown } | null;
  const rate = fraction(b?.rate);
  if (rate === undefined || !Array.isArray(b?.parts)) return undefined;
  const components: TaxComponent[] = [];
  for (const part of b!.parts as Array<Record<string, unknown>>) {
    const partRate = fraction(part?.rate);
    if (partRate === undefined || typeof part?.name !== 'string') return undefined;
    components.push({ level: LEVELS[String(part.kind)] ?? 'district', name: part.name, rate: partRate });
  }
  // the parts must add up to the combined rate, or the answer is not used
  const sum = components.reduce((s, c) => s + c.rate, 0);
  if (!components.length || Math.abs(sum - rate) > 1e-6) return undefined;
  const source = typeof b!.source === 'string' ? b!.source : undefined;
  return { rate, components, ...(source ? { source } : {}) };
}

/** The state written in the address ("… Austin, TX 78701"), when there is one: a two-letter code before a ZIP. */
export function stateInAddress(address: string): string | undefined {
  const m = /\b([A-Za-z]{2})\.?,?\s+\d{5}(?:-\d{4})?\b/.exec(address);
  return m ? m[1].toUpperCase() : undefined;
}

const otherState = (q: AddressQuery, found: string): AddressRateAnswer =>
  ({ ok: false, reason: 'other-state', message: `The customer's address is in ${found}, but their tax place is ${q.state}; fix one of them first.` });

/** Asks OpenTaxRate for the address; never throws, and never turns a refusal into a rate. */
export async function lookupAddressRate(q: AddressQuery, apiKey: string | undefined, get: OpenTaxRateGet): Promise<AddressRateAnswer> {
  if (!apiKey) return { ok: false, reason: 'not-set-up', message: 'Address rates are not set up (OPENTAXRATE_API_KEY).' };
  // the address must be in the state the sale is taxed in (Codex/owner review 29 Nov): a billing address in
  // another state would otherwise price the sale at the wrong place
  const written = stateInAddress(q.address);
  if (written && written !== q.state) return otherState(q, written);
  let res: { status: number; body: unknown };
  try {
    res = await get(openTaxRatePath(q), apiKey);
  } catch {
    return { ok: false, reason: 'failed', message: 'The address rate service did not answer.' };
  }
  if (res.status === 200) {
    const answered = String((res.body as { state?: unknown } | null)?.state ?? '').toUpperCase();
    if (answered && answered !== q.state) return otherState(q, answered);
    const parsed = parseOpenTaxRate(res.body);
    return parsed ? { ok: true, ...parsed } : { ok: false, reason: 'failed', message: 'The address rate service gave an answer that does not add up.' };
  }
  if (res.status === 422) return { ok: false, reason: 'declined', message: 'The address could not be matched to one tax area; check it or choose the rate yourself.' };
  if (res.status === 400) return { ok: false, reason: 'bad-request', message: 'The address was not understood.' };
  if (res.status === 402) return { ok: false, reason: 'no-credit', message: 'The address rate service has no credit left.' };
  if (res.status === 429) return { ok: false, reason: 'busy', message: 'Too many address lookups just now; try again shortly.' };
  return { ok: false, reason: 'failed', message: `The address rate service answered ${res.status}.` };
}
