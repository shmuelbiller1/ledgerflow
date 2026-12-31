/**
 * One US sales tax service for the invoice screen and Flo (issue #1067, step 1). Order:
 *   1. the shared cache (external_api_cache), no network call;
 *   2. OpenTaxRate's free tier, sent with NO key even when one is configured (10/min, 300/day per server IP);
 *   3. the paid key, only when the free answer was "address needs confirmation", the free quota is used up, or the
 *      free service failed, and only while the paid budget allows it ($1.95 per 1,000 lookups).
 * A bad request or an unsupported state is never retried on the paid key. Same-question lookups share one call.
 */
import type { TaxComponent } from '../domain/tax/resolveLineTax';
import { openTaxRatePath, stateInAddress, type AddressQuery } from './openTaxRate';

export const PAID_LOOKUP_COST_USD = 1.95 / 1000;
/** Paid lookups allowed per day across all users, unless OPENTAXRATE_PAID_PER_DAY says otherwise. */
export const DEFAULT_PAID_PER_DAY = 200;
const SCHEMA = 'v1';

export type TaxRoute = 'cache' | 'free' | 'paid';
export type Taxability = { status: 'taxed' | 'not_taxed'; rate: number } | { status: 'review'; why: string };

export interface UsTaxAnswerOk {
  ok: true;
  route: TaxRoute;
  rate: number;
  components: Array<TaxComponent & { code?: string; ids?: string[] }>;
  state: string;
  match?: string;
  jurisdictions?: string;
  locationCode?: string;
  source?: string;
  date?: string;
  /** Present when a taxability code was asked for. */
  taxability?: Taxability;
  checkedAt: string;
}
export type UsTaxRefusal =
  | 'bad-request' | 'declined' | 'unsupported-state' | 'other-state' | 'uncertain' | 'free-quota' | 'no-credit'
  | 'key-invalid' | 'budget' | 'failed';
export type UsTaxAnswer = UsTaxAnswerOk | { ok: false; reason: UsTaxRefusal; message: string; route?: TaxRoute; retryAfterSec?: number };

export interface UsTaxQuery extends AddressQuery { code?: string }

export interface UsTaxDeps {
  /** GET a path; apiKey undefined means send no key header at all. */
  get: (path: string, apiKey: string | undefined) => Promise<{ status: number; body: unknown; retryAfter?: string | null }>;
  cache: { read: (key: string) => Promise<unknown>; write: (key: string, payload: UsTaxAnswerOk) => Promise<void> };
  /** Counts a paid lookup if the budget allows; false when the budget is spent or paid fallback is off. */
  takePaid: () => Promise<boolean>;
  apiKey?: string;
  now?: () => number;
}

/** The cache identity: normalized address, state, date, code and schema; never a key. */
export function usTaxCacheKey(q: UsTaxQuery): string {
  return JSON.stringify([SCHEMA, q.state, q.address.toLowerCase(), q.date ?? '', q.code ?? '']);
}

export function usTaxPath(q: UsTaxQuery): string {
  const base = openTaxRatePath(q);
  return q.code ? `${base}&${new URLSearchParams({ code: q.code }).toString()}` : base;
}

const LEVELS: Record<string, TaxComponent['level']> = { state: 'state', county: 'county', city: 'city' };
const fraction = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1 ? n : undefined);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** The full typed answer from a 200 body, or why it cannot be trusted. */
export function parseUsTax(body: unknown, q: UsTaxQuery): Omit<UsTaxAnswerOk, 'ok' | 'route' | 'checkedAt'> | { refuse: UsTaxRefusal; message: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const bad = { refuse: 'failed' as const, message: 'The address rate service gave an answer that does not add up.' };
  const rate = fraction(b.rate);
  if (rate === undefined || !Array.isArray(b.parts) || !b.parts.length) return bad;
  const components: UsTaxAnswerOk['components'] = [];
  for (const p of b.parts as Array<Record<string, unknown>>) {
    const r = fraction(p?.rate);
    if (r === undefined || typeof p?.name !== 'string') return bad;
    const ids = Array.isArray(p.ids) ? p.ids.filter((x): x is string => typeof x === 'string') : undefined;
    components.push({ level: LEVELS[String(p.kind)] ?? 'district', name: p.name, rate: r,
      ...(str(p.code) ? { code: str(p.code) } : {}), ...(ids?.length ? { ids } : {}) });
  }
  if (Math.abs(components.reduce((s, c) => s + c.rate, 0) - rate) > 1e-6) return bad;
  const state = String(b.state ?? q.state).toUpperCase();
  if (state !== q.state) return { refuse: 'other-state', message: `The address is in ${state}, but the tax place is ${q.state}; fix one of them first.` };
  const jurisdictions = str(b.jurisdictions);
  if (jurisdictions === 'uncertain') return { refuse: 'uncertain', message: 'The address sits near a tax boundary and the service is not sure which side; choose the rate yourself.' };
  let taxability: Taxability | undefined;
  if (q.code) {
    const t = ((b.taxability ?? {}) as Record<string, Record<string, unknown> | undefined>)[q.code];
    const status = str(t?.status);
    const tr = fraction(t?.rate);
    // only a determinate answer is used; never the general rate and never an invented 0%
    if ((status === 'taxed' || status === 'not_taxed') && (tr !== undefined || status === 'not_taxed')) taxability = { status, rate: tr ?? 0 };
    else taxability = { status: 'review', why: status ? `taxability is ${status}` : 'no taxability answer for this item code' };
  }
  return { rate, components, state, ...(str(b.match) ? { match: str(b.match) } : {}), ...(jurisdictions ? { jurisdictions } : {}),
    ...(str(b.locationCode) ? { locationCode: str(b.locationCode) } : {}), ...(str(b.source) ? { source: str(b.source) } : {}),
    ...(q.date ? { date: q.date } : {}), ...(taxability ? { taxability } : {}) };
}

const errorCode = (body: unknown) => String((body as { code?: unknown; error?: { code?: unknown } } | null)?.code
  ?? (body as { error?: { code?: unknown } } | null)?.error?.code ?? '').toUpperCase();

function retrySeconds(header: string | null | undefined): number {
  const n = Number(header);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : 60;
}

let freeBlockedUntil = 0;
const inFlight = new Map<string, Promise<UsTaxAnswer>>();
/** Test hook: forget the free-tier pause and pending lookups. */
export function resetUsTaxState() { freeBlockedUntil = 0; inFlight.clear(); }

/** Looks up one address; never throws, never turns a refusal into a rate. */
export function lookupUsSalesTax(q: UsTaxQuery, deps: UsTaxDeps): Promise<UsTaxAnswer> {
  const key = usTaxCacheKey(q);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const run = lookup(q, key, deps).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

async function lookup(q: UsTaxQuery, key: string, deps: UsTaxDeps): Promise<UsTaxAnswer> {
  const now = deps.now ?? Date.now;
  const written = stateInAddress(q.address);
  if (written && written !== q.state) return { ok: false, reason: 'other-state', message: `The customer's address is in ${written}, but their tax place is ${q.state}; fix one of them first.` };
  try {
    const cached = (await deps.cache.read(key)) as UsTaxAnswerOk | undefined;
    if (cached?.ok) return { ...cached, route: 'cache' };
  } catch { /* best-effort: a cache failure only costs a lookup */ }

  const path = usTaxPath(q);
  const ask = async (apiKey: string | undefined) => {
    try { return await deps.get(path, apiKey); } catch { return { status: 0, body: undefined, retryAfter: null }; }
  };
  const settle = async (res: { status: number; body: unknown }, route: TaxRoute): Promise<UsTaxAnswer> => {
    const parsed = parseUsTax(res.body, q);
    if ('refuse' in parsed) return { ok: false, reason: parsed.refuse, message: parsed.message, route };
    const answer: UsTaxAnswerOk = { ok: true, route, ...parsed, checkedAt: new Date(now()).toISOString() };
    await deps.cache.write(key, answer).catch(() => undefined);
    return answer;
  };

  // 1. the free tier, with no key
  let free: { status: number; body: unknown; retryAfter?: string | null } | undefined;
  let freeWhy: UsTaxAnswer | undefined;
  if (now() >= freeBlockedUntil) {
    free = await ask(undefined);
    if (free.status === 200) return settle(free, 'free');
    const code = errorCode(free.body);
    if (free.status === 400) return { ok: false, reason: 'bad-request', message: 'The address was not understood.', route: 'free' };
    if (free.status === 422 && code === 'UNSUPPORTED_STATE') return { ok: false, reason: 'unsupported-state', message: `Address rates are not available for ${q.state}.`, route: 'free' };
    if (free.status === 422 && code && code !== 'ADDRESS_NEEDS_CONFIRMATION') return { ok: false, reason: 'declined', message: 'The address could not be matched to one tax area; check it or choose the rate yourself.', route: 'free' };
    if (free.status === 429) {
      const wait = retrySeconds(free.retryAfter);
      freeBlockedUntil = now() + wait * 1000;
      freeWhy = { ok: false, reason: 'free-quota', message: 'The free address lookups are used up for now; try again shortly.', route: 'free', retryAfterSec: wait };
    } else if (free.status === 422) {
      freeWhy = { ok: false, reason: 'declined', message: 'The address could not be matched to one tax area; check it or choose the rate yourself.', route: 'free' };
    } else {
      freeWhy = { ok: false, reason: 'failed', message: `The address rate service ${free.status ? `answered ${free.status}` : 'did not answer'}.`, route: 'free' };
    }
  } else {
    freeWhy = { ok: false, reason: 'free-quota', message: 'The free address lookups are used up for now; try again shortly.', route: 'free',
      retryAfterSec: Math.ceil((freeBlockedUntil - now()) / 1000) };
  }

  // 2. the paid key, within the budget
  if (!deps.apiKey) return freeWhy;
  let paidAvailable: boolean;
  try {
    paidAvailable = await deps.takePaid();
  } catch {
    // The budget reservation failed before the paid provider request, so this result did not incur
    // a paid lookup. Return a normal refusal so the caller can release its per-person reservation.
    return { ok: false, reason: 'failed', message: 'The paid address lookup budget could not be checked.', route: 'free' };
  }
  if (!paidAvailable) return { ...freeWhy, message: `${freeWhy.ok ? '' : freeWhy.message} The paid fallback budget is used up or turned off.`.trim() };
  const paid = await ask(deps.apiKey);
  if (paid.status === 200) return settle(paid, 'paid');
  if (paid.status === 401 || paid.status === 403) return { ok: false, reason: 'key-invalid', message: 'The paid address rate key was refused.', route: 'paid' };
  if (paid.status === 402) return { ok: false, reason: 'no-credit', message: 'The address rate service has no credit left.', route: 'paid' };
  if (paid.status === 429) return { ok: false, reason: 'free-quota', message: 'Too many address lookups just now; try again shortly.', route: 'paid', retryAfterSec: retrySeconds(paid.retryAfter) };
  if (paid.status === 422) return { ok: false, reason: 'declined', message: 'The address could not be matched to one tax area; check it or choose the rate yourself.', route: 'paid' };
  return { ok: false, reason: 'failed', message: `The address rate service ${paid.status ? `answered ${paid.status}` : 'did not answer'}.`, route: 'paid' };
}

/** Paid-fallback settings from the environment: off with OPENTAXRATE_PAID_FALLBACK=off. */
export function paidBudget(env: Record<string, string | undefined> = process.env): { enabled: boolean; perDay: number } {
  const perDay = Number(env.OPENTAXRATE_PAID_PER_DAY);
  return { enabled: (env.OPENTAXRATE_PAID_FALLBACK ?? 'on').toLowerCase() !== 'off', perDay: Number.isFinite(perDay) && perDay >= 0 ? perDay : DEFAULT_PAID_PER_DAY };
}
