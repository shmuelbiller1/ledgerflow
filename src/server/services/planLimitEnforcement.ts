/**
 * CR6 / CR9 (#1423): enforcement for the commercial resource limits that already exist in
 * `src/lib/plans.ts`. Values, prices and add-ons are unchanged. Each gate reads an authoritative
 * count (stored rows/bytes) and the one effective plan (grants, expiry, overrides) through the
 * existing `plans.ts` / `entitlements.ts` / `platformGrantService.ts` owners.
 *
 * Refusals are HTTP 402 with a stable code and a plain-language reason the caller can act on.
 * No new limit, price or charge is invented here.
 */
import { createHash } from 'node:crypto';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { convertMinorUnits, currencyDigits, minorToMajor } from '../../lib/currencyMinorUnits';
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import { planFor, type PlanLimits } from '../../lib/plans';
import type { Firestore, Transaction } from '../db/firestore';
import { lookupFreeFxRate } from './freeFxRates';
import { activeCoveringGrants, workspaceGrantState, workspaceOwnerUids } from './platformGrantService';

export type PlanLimitCode =
  | 'ENTITY_CAPACITY_EXCEEDED'
  | 'FIRM_CLIENT_CAPACITY_EXCEEDED'
  | 'STORAGE_CAPACITY_EXCEEDED'
  | 'PAYMENT_VOLUME_CAPACITY_EXCEEDED'
  | 'EMAIL_CAPACITY_EXCEEDED';

export class PaymentVolumeRateError extends Error {
  readonly status = 409;
  readonly statusCode = 409;
  readonly code = 'PAYMENT_VOLUME_RATE_UNAVAILABLE';
  constructor(message: string) {
    super(message);
    this.name = 'PaymentVolumeRateError';
  }
}

export class PlanLimitError extends Error {
  readonly status = 402;
  readonly statusCode = 402;
  constructor(
    readonly code: PlanLimitCode,
    message: string,
    readonly cap: number,
    readonly current: number,
    readonly unit: string,
  ) {
    super(message);
    this.name = 'PlanLimitError';
  }
}

type WsData = Record<string, unknown>;

export interface EffectivePlanLimits {
  bypassed: boolean;
  plan: string;
  limits: PlanLimits;
}

/** The same effective plan answer the middleware and usage screen use, with no second resolver. */
export async function effectivePlanLimits(
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  now = new Date(),
  tx?: Transaction,
): Promise<EffectivePlanLimits> {
  const state = await workspaceGrantState(db, wsData, workspaceId, now, tx);
  if (state.bypassed) {
    const plan = String(wsData.plan ?? 'free').toLowerCase();
    return { bypassed: true, plan, limits: planFor(plan).limits };
  }
  const plan = String(resolveEffectiveEntitlement(
    { ...wsData, id: workspaceId, ownerUids: workspaceOwnerUids(wsData), plan: String(wsData.plan ?? 'free').toLowerCase() },
    state.covering,
    now,
  ).effectivePlan || 'free').toLowerCase();
  return { bypassed: false, plan, limits: planFor(plan).limits };
}

function dataUriBytes(url: string): number {
  const comma = url.indexOf(',');
  if (comma < 0) return 0;
  const body = url.slice(comma + 1);
  if (/;base64/i.test(url.slice(0, comma))) return Buffer.byteLength(body, 'base64');
  try { return Buffer.byteLength(decodeURIComponent(body), 'utf8'); } catch { return Buffer.byteLength(body, 'utf8'); }
}

/** Stored byte size of one document/attachment row (base64 data URI or its recorded size). */
export function storedFileBytes(data: Record<string, unknown> | undefined): number {
  const url = typeof data?.fileUrl === 'string' ? data.fileUrl : '';
  if (!url) return 0;
  const recordedRaw = Number(data?.sizeBytes);
  const recorded = Number.isFinite(recordedRaw) && recordedRaw >= 0 ? Math.trunc(recordedRaw) : 0;
  // A caller-supplied sizeBytes must never lower the real bytes carried by a data URI.
  if (/^data:/i.test(url)) return Math.max(recorded, dataUriBytes(url));
  return recorded;
}

function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (Number.isInteger(mb)) return String(mb);
  const fixed = mb.toFixed(2);
  let end = fixed.length;
  while (end > 0 && fixed.charCodeAt(end - 1) === 48) end -= 1;
  if (fixed[end - 1] === '.') end -= 1;
  return fixed.slice(0, end);
}

/**
 * Stored bytes of one workspace: live PostgreSQL adds sizes and base64 data-URI decoded lengths in SQL
 * (IDs and numbers only, never the file bodies). Non-base64 data URIs are rare and read row by row
 * so the exact decoded size still wins over a smaller recorded size. Memory/sandbox transactions keep
 * the row walk because they have no SQL runner.
 */
async function storedWorkspaceFileBytes(tx: Transaction, db: Firestore, workspaceId: string): Promise<number> {
  const rawSql = typeof (tx as unknown as { readRows?: unknown }).readRows === 'function';
  if (db.sandboxId || !rawSql) {
    const documents = await tx.get(db.collection('documents').where('workspaceId', '==', workspaceId));
    return documents.docs.reduce((sum, doc) => sum + storedFileBytes(doc.data() as WsData), 0);
  }
  const rows = await (tx as unknown as {
    readRows<R>(sql: string, params: unknown[]): Promise<R[]>;
  }).readRows<{ total: string | number; non_base64_ids: string[] }>(`
    with parsed as (
      select id,
        case
          when jsonb_typeof(data->'sizeBytes') = 'number' then greatest(0, trunc((data->>'sizeBytes')::numeric))::bigint
          when jsonb_typeof(data->'sizeBytes') = 'string' and (data->>'sizeBytes') ~ '^[0-9]+([.][0-9]+)?$' then trunc((data->>'sizeBytes')::numeric)::bigint
          else 0
        end as recorded,
        lower(coalesce(data->>'fileUrl', '')) like 'data:%' as is_uri,
        strpos(coalesce(data->>'fileUrl', ''), ',') > 0 as has_comma,
        coalesce(data->>'fileUrl', '') as url
      from ${db.tableSource('documents')}
      where workspace_id = $1
    ), parts as (
      select id, recorded, is_uri, has_comma, url,
        is_uri and has_comma and strpos(lower(left(url, strpos(url, ',') - 1)), ';base64') > 0 as is_base64,
        case when is_uri and has_comma and strpos(lower(left(url, strpos(url, ',') - 1)), ';base64') > 0
          then regexp_replace(substring(url from strpos(url, ',') + 1), '[^A-Za-z0-9+/=]', '', 'g')
          else ''
        end as clean_base64
      from parsed
    )
    select
      coalesce(sum(
        case when is_uri and not is_base64 then 0
        else greatest(recorded, case when is_base64 then greatest(0::bigint, (length(clean_base64)::bigint * 3) / 4 - (case when right(clean_base64, 2) = '==' then 2 when right(clean_base64, 1) = '=' then 1 else 0 end)) else 0::bigint end)
        end
      )::bigint, 0) as total,
      coalesce(array_agg(id) filter (where is_uri and not is_base64), '{}'::text[]) as non_base64_ids
    from parts
  `, [workspaceId]);
  let total = Number(rows[0]?.total || 0);
  const nonBase64Ids = rows[0]?.non_base64_ids || [];
  if (nonBase64Ids.length > 0) {
    const docs = await tx.getAll(...nonBase64Ids.map(id => db.collection('documents').doc(id)));
    for (const doc of docs) total += storedFileBytes(doc.data() as WsData);
  }
  return total;
}

/**
 * Monthly outbound email allowance (#1423 CR9): counted from the send log (`emailEvents` with
 * event 'sent') for the workspace in the current UTC month. Failed or refused attempts are not
 * counted; a covering grant/legacy bypass waives the cap like the other plan limits.
 */
export async function assertEmailAllowance(
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  now = new Date(),
  tx?: Transaction,
): Promise<void> {
  const resolved = await effectivePlanLimits(db, workspaceId, wsData, now, tx);
  if (resolved.bypassed) return;
  const cap = resolved.limits.emailsPerMonth;
  if (!Number.isFinite(cap) || cap <= 0) return;
  const month = now.toISOString().slice(0, 7);
  const snap = await (tx ? tx.get(db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('event', '==', 'sent'))
    : db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('event', '==', 'sent').get());
  const used = snap.docs.filter(doc => {
    const data = doc.data() as WsData;
    return String(data.timestamp ?? '').slice(0, 7) === month;
  }).length;
  if (used >= cap) {
    throw new PlanLimitError(
      'EMAIL_CAPACITY_EXCEEDED',
      `Monthly email allowance reached (${used}/${cap}). Upgrade the plan in Settings → Billing & Plan or wait for next month's reset.`,
      cap,
      used,
      'emails',
    );
  }
}

/**
 * Storage gate for file rows. Call inside the write's transaction with the existing bytes being
 * replaced (if any), so adding/restoring/replacing is checked at the commit boundary.
 */
export async function assertStorageCapacity(
  tx: Transaction,
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  addedBytes: number,
  replacedBytes = 0,
  now = new Date(),
): Promise<void> {
  if (addedBytes <= 0) return;
  const resolved = await effectivePlanLimits(db, workspaceId, wsData, now, tx);
  if (resolved.bypassed) return;
  const capMb = Number(wsData.maxStorageMb) || resolved.limits.storageMb;
  const capBytes = capMb * 1024 * 1024;
  const existingBytes = await storedWorkspaceFileBytes(tx, db, workspaceId);
  const projected = Math.max(0, existingBytes - replacedBytes) + addedBytes;
  if (projected > capBytes) {
    throw new PlanLimitError(
      'STORAGE_CAPACITY_EXCEEDED',
      `Payment Required: Plan storage limit reached (${formatMb(projected)}/${capMb} MB). Upgrade the workspace plan in Settings → Billing & Plan to store more files.`,
      capMb,
      Math.round((projected / (1024 * 1024)) * 100) / 100,
      'MB',
    );
  }
}

/** Firm-client books are counted from the durable `provisionedBySeller` markers, not a stale field. */
export async function assertFirmClientCapacity(
  tx: Transaction,
  db: Firestore,
  sellerWorkspaceId: string,
  wsData: WsData,
  now = new Date(),
): Promise<void> {
  const resolved = await effectivePlanLimits(db, sellerWorkspaceId, wsData, now, tx);
  if (resolved.bypassed) return;
  const cap = Number(wsData.maxFirmClients) || (resolved.limits.firmClients + Number(wsData.extraFirmClients || 0));
  const existing = await tx.get(db.collection('workspaces').where('provisionedBySeller.sellerWorkspaceId', '==', sellerWorkspaceId));
  const current = existing.docs.filter(doc => !(doc.data() as WsData)?.deletedAt).length;
  if (current + 1 > cap) {
    throw new PlanLimitError(
      'FIRM_CLIENT_CAPACITY_EXCEEDED',
      `Payment Required: Plan accounting-firm client limit reached (${current}/${cap}). Upgrade the workspace plan in Settings → Billing & Plan to add more client books.`,
      cap,
      current,
      'clients',
    );
  }
}

/**
 * Own workspaces (not seller-provisioned client books) count as independent books. A covering
 * grant for the new workspace (including `all_owned_workspaces`) lets it through.
 */
export async function assertEntityCapacity(
  tx: Transaction,
  db: Firestore,
  actorUid: string,
  newWorkspaceId: string,
  now = new Date(),
): Promise<void> {
  const covering = await activeCoveringGrants(db, [actorUid], newWorkspaceId, now, tx);
  if (covering.length > 0) return;
  const owned = await tx.get(db.collection('workspaces').where('uid', '==', actorUid));
  const ownBooks = owned.docs
    .map(doc => ({ id: doc.id, data: doc.data() as WsData }))
    .filter(({ data }) => !data.provisionedBySeller && !data.deletedAt);
  // The first workspace is always allowed (Free includes one entity).
  if (ownBooks.length === 0) return;
  let cap = 0;
  for (const { id, data } of ownBooks) {
    const state = await workspaceGrantState(db, data, id, now, tx);
    const untilRaw = typeof data.bypassBillingUntil === 'string' ? data.bypassBillingUntil : '';
    const until = untilRaw ? Date.parse(untilRaw) : null;
    const flagFresh = data.bypassBilling === true && (until === null || (Number.isFinite(until) && until > now.getTime()));
    const unscopedLegacyBypass = data.legacyBypassBilling === true || (flagFresh && !data.bypassBillingGrantId);
    // Only an unscoped legacy bypass waives the whole entity gate. A grant scoped to one existing
    // book bypasses that book alone; the new book still counts against the actor's plan allowance.
    if (state.bypassed && unscopedLegacyBypass) return;
    const resolved = await effectivePlanLimits(db, id, data, now, tx);
    cap = Math.max(cap, Number(data.maxEntities) || (resolved.limits.entities + Number(data.extraEntities || 0)));
  }
  if (ownBooks.length + 1 > cap) {
    throw new PlanLimitError(
      'ENTITY_CAPACITY_EXCEEDED',
      `Payment Required: Plan company/entity limit reached (${ownBooks.length}/${cap}). Upgrade the workspace plan in Settings → Billing & Plan to create more workspaces.`,
      cap,
      ownBooks.length,
      'entities',
    );
  }
}

/**
 * Processor-backed payments only: settled online invoice checkout and issued vendor payouts, not
 * ordinary accounting rows. Provenance is server-owned: checkout rows get `stripeSessionId` from
 * the verified webhook, and payout rows get `payoutTransferMetadataVersion` only from the payout
 * route's server authorization, plus a transfer reference once Stripe issued it.
 */
export function isOnlinePayment(data: WsData): boolean {
  const status = String(data.status ?? 'completed');
  // A voided or failed row is not counted. Payout refusal now voids the payment and saves
  // payoutTransfer.state 'refused'; a retry therefore reserves again and passes capacity admission.
  if (status === 'void' || status === 'failed') return false;
  const payoutRef = typeof data.reference === 'string' && data.reference.length > 0
    ? data.reference
    : (typeof data.referenceNumber === 'string' ? data.referenceNumber : '');
  const transferStatus = typeof data.payoutTransferStatus === 'string' ? data.payoutTransferStatus : '';
  const payoutTransfer = data.payoutTransfer && typeof data.payoutTransfer === 'object' && !Array.isArray(data.payoutTransfer)
    ? data.payoutTransfer as WsData
    : undefined;
  const transferState = typeof payoutTransfer?.state === 'string' ? payoutTransfer.state : '';
  // An issued reference proves the transfer was sent. A pending/sending/unknown state also counts:
  // the request may have reached the processor when the response or reference write failed.
  // Only a confirmed failure (no reference, void/failed, or refused state) stays outside monthly usage.
  if (data.payoutTransferMetadataVersion === 1 && (payoutRef.length > 0 || ['pending', 'unknown', 'issued', 'sending', 'sent'].includes(transferStatus) || ['pending', 'sending', 'sent'].includes(transferState))) return true;
  const metadata = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
    ? data.metadata as WsData
    : undefined;
  return typeof metadata?.stripeSessionId === 'string' && metadata.stripeSessionId.length > 0;
}

/** Durable holds on the shared monthly payment-volume allowance (checkout and vendor payouts). */
export const PAYMENT_VOLUME_RESERVATION_COLLECTION = 'paymentVolumeReservations';

/** A checkout or payout reservation held before the payment row exists. */
export interface PaymentVolumeReservation {
  id: string;
  workspaceId: string;
  month: string;
  key: string;
  kind: 'checkout' | 'payout';
  amountCents: number;
  /** Currency of amountCents: the workspace's cap currency. */
  currency: string;
  expiresAt: string;
  createdAt: string;
}

export interface PaymentVolumeReservationItem {
  key: string;
  amountCents: number;
  /** Currency of amountCents; defaults to the workspace cap currency. */
  currency?: string;
  /** Major units of the cap currency per major unit of `currency` (required when they differ). */
  exchangeRate?: number;
}

export type PaymentVolumeRateLookup = (from: string, to: string, date: string) => Promise<number | undefined>;

const defaultRateLookup: PaymentVolumeRateLookup = (from, to, date) => lookupFreeFxRate(from, to, date);

export interface ReservePaymentVolumeOptions {
  now?: Date;
  /** Accounting month (YYYY-MM) the payment will be recorded in; defaults to the UTC month of now. */
  month?: string;
  kind?: 'checkout' | 'payout';
  /** How long the hold stays active if the operation never settles. */
  ttlMs?: number;
  /** Exchange-rate lookup for the USD plan allowance when the workspace currency is not USD. */
  lookupRate?: PaymentVolumeRateLookup;
}

/** The cap is in the workspace's books currency; only an old workspace without one falls back to USD, once. */
function paymentVolumeCapCurrency(wsData: WsData): string {
  // currency-fixed: USD (plan limits are USD; a legacy workspace without a currency uses the plan currency)
  return bookCurrencyFrom(wsData) ?? 'USD';
}

/**
 * The monthly allowance in the workspace's cap currency. The plan table is a USD figure, so a
 * non-USD workspace converts it at the first day of the accounting month; an explicit workspace
 * `maxMonthlyPaymentVolumeCents` override is already in the workspace currency. No guessed rate:
 * a missing rate refuses admission.
 */
async function paymentVolumeCap(
  wsData: WsData,
  planLimitCents: number,
  month: string,
  lookupRate: PaymentVolumeRateLookup,
): Promise<{ cap: number; currency: string }> {
  const currency = paymentVolumeCapCurrency(wsData);
  const explicit = Number(wsData.maxMonthlyPaymentVolumeCents);
  if (Number.isFinite(explicit) && explicit > 0) return { cap: Math.trunc(explicit), currency };
  if (currency === 'USD') return { cap: planLimitCents, currency };
  const rate = await lookupRate('USD', currency, `${month}-01`);
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new PaymentVolumeRateError(`Cannot convert the monthly payment-volume allowance from USD to ${currency} for ${month}: no exchange rate is available.`);
  }
  return { cap: convertMinorUnits(planLimitCents, rate, 'USD', currency), currency };
}

/** Convert one online payment row to the cap currency using its recorded booking/day rate. */
function paymentVolumeInCapCurrency(data: WsData, capCurrency: string): number {
  const raw = data.amountCents;
  const amount = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const code = typeof data.currency === 'string' && /^[A-Za-z]{3}$/.test(data.currency.trim())
    ? data.currency.trim().toUpperCase()
    : capCurrency;
  if (code === capCurrency) return amount;
  const rate = typeof data.paymentExchangeRate === 'number' && Number.isFinite(data.paymentExchangeRate) && data.paymentExchangeRate > 0
    ? data.paymentExchangeRate
    : typeof data.exchangeRate === 'number' && Number.isFinite(data.exchangeRate) && data.exchangeRate > 0
      ? data.exchangeRate
      : Number.NaN;
  if (!Number.isFinite(rate)) {
    throw new PaymentVolumeRateError(`Cannot count a ${code} payment in ${capCurrency}: the payment has no recorded exchange rate.`);
  }
  return convertMinorUnits(amount, rate, code, capCurrency);
}

function sumPaymentRowsVolume(
  docs: Array<{ data: () => Record<string, unknown> | undefined }>,
  month: string,
  capCurrency: string,
): { total: number; countedReservationIds: Set<string> } {
  let total = 0;
  const countedReservationIds = new Set<string>();
  for (const doc of docs) {
    const data = doc.data() as WsData;
    const status = String(data.status ?? 'completed');
    if (status === 'void' || status === 'failed') continue;
    const date = String(data.paymentDate ?? data.date ?? '');
    if (date.slice(0, 7) !== month) continue;
    if (!isOnlinePayment(data)) continue;
    total += paymentVolumeInCapCurrency(data, capCurrency);
    if (typeof data.volumeReservationId === 'string' && data.volumeReservationId) {
      countedReservationIds.add(data.volumeReservationId);
    }
  }
  return { total, countedReservationIds };
}

/** Deterministic reservation document id for one workspace operation key. */
export function paymentVolumeReservationId(workspaceId: string, key: string): string {
  const hash = createHash('sha256').update(`${workspaceId}\u0000${key}`).digest('hex').slice(0, 32);
  return `pvr_${hash}`;
}

type VolumeSnapshot = { docs: Array<{ id: string; data: () => Record<string, unknown> | undefined }> };
type VolumeReader = (query: unknown) => Promise<VolumeSnapshot>;

/** Monthly online volume = counted payments (in the cap currency) plus active reservations. */
async function readMonthlyPaymentVolume(
  db: Firestore,
  workspaceId: string,
  now: Date,
  month: string,
  capCurrency: string,
  read: VolumeReader,
): Promise<number> {
  const [paymentSnap, reservationSnap] = await Promise.all([
    read(db.collection('payments').where('workspaceId', '==', workspaceId)),
    read(db.collection(PAYMENT_VOLUME_RESERVATION_COLLECTION).where('workspaceId', '==', workspaceId)),
  ]);
  const { total, countedReservationIds } = sumPaymentRowsVolume(paymentSnap.docs, month, capCurrency);
  let volume = total;
  const nowMs = now.getTime();
  for (const doc of reservationSnap.docs) {
    const data = doc.data() as WsData;
    if (String(data.month ?? '') !== month) continue;
    const expires = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN;
    if (!Number.isFinite(expires) || expires <= nowMs) continue;
    const id = String(data.id || doc.id);
    if (countedReservationIds.has(id)) continue;
    const amount = Number(data.amountCents);
    if (Number.isFinite(amount) && amount > 0) volume += amount;
  }
  return volume;
}

/** This accounting month's online invoice and vendor payout volume in the workspace's cap currency, including active reservations. */
export async function monthlyPaymentVolumeCents(
  db: Firestore,
  workspaceId: string,
  now = new Date(),
  month = now.toISOString().slice(0, 7),
): Promise<number> {
  const workspace = await db.collection('workspaces').doc(workspaceId).get();
  const capCurrency = paymentVolumeCapCurrency(workspace.exists ? (workspace.data() || {}) : {});
  return readMonthlyPaymentVolume(db, workspaceId, now, month, capCurrency, async query => (query as { get(): Promise<VolumeSnapshot> }).get());
}

function moneyText(cents: number, currency: unknown): string {
  const code = typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : '';
  if (!code) return `${cents} minor units`;
  return `${minorToMajor(cents, code).toFixed(currencyDigits(code))} ${code}`;
}

function paymentVolumeLimitError(projected: number, cap: number, currency: string, current: number): PlanLimitError {
  return new PlanLimitError(
    'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
    `Payment Required: Monthly payment volume limit reached (${moneyText(projected, currency)} would exceed the ${moneyText(cap, currency)} plan allowance). Upgrade the workspace plan in Settings → Billing & Plan to process more this month.`,
    cap,
    current,
    'minorUnits',
  );
}

/** Online invoice checkout and vendor payouts share this monthly plan-allowance gate. */
export async function assertPaymentVolumeCapacity(
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  additionalCents: number,
  now = new Date(),
  month = now.toISOString().slice(0, 7),
  lookupRate: PaymentVolumeRateLookup = defaultRateLookup,
): Promise<void> {
  const resolved = await effectivePlanLimits(db, workspaceId, wsData, now);
  if (resolved.bypassed) return;
  const { cap, currency } = await paymentVolumeCap(wsData, resolved.limits.paymentVolumeCents, month, lookupRate);
  const used = await monthlyPaymentVolumeCents(db, workspaceId, now, month);
  const projected = used + Math.max(0, additionalCents);
  if (projected > cap) {
    throw paymentVolumeLimitError(projected, cap, currency, used);
  }
}

/**
 * Atomically reserve monthly payment-volume headroom for one or more operations. The read of the
 * month's payments and active holds and the insert of the new holds run in one serializable
 * transaction, so two checkouts, or a checkout and a payout, cannot both spend the last headroom.
 * A repeated key with the same active amount is an idempotent replay and is not counted twice.
 */
export async function reservePaymentVolumeCapacity(
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  items: PaymentVolumeReservationItem[],
  options: ReservePaymentVolumeOptions = {},
): Promise<PaymentVolumeReservation[]> {
  const now = options.now ?? new Date();
  const month = options.month ?? now.toISOString().slice(0, 7);
  const kind = options.kind ?? 'payout';
  const ttlMs = options.ttlMs ?? (kind === 'checkout' ? 24 * 60 * 60 * 1000 : 30 * 60 * 1000);
  const lookupRate = options.lookupRate ?? defaultRateLookup;
  const capCurrency = paymentVolumeCapCurrency(wsData);
  const merged = new Map<string, number>();
  for (const item of items) {
    if (!item.key || !Number.isFinite(item.amountCents) || item.amountCents <= 0) continue;
    const itemCurrency = typeof item.currency === 'string' && /^[A-Za-z]{3}$/.test(item.currency.trim())
      ? item.currency.trim().toUpperCase()
      : capCurrency;
    let amountCents = item.amountCents;
    if (itemCurrency !== capCurrency) {
      if (!(typeof item.exchangeRate === 'number' && Number.isFinite(item.exchangeRate) && item.exchangeRate > 0)) {
        throw new PaymentVolumeRateError(`Cannot reserve payment volume in ${capCurrency}: a ${itemCurrency} payment has no exchange rate.`);
      }
      amountCents = convertMinorUnits(item.amountCents, item.exchangeRate, itemCurrency, capCurrency);
    }
    merged.set(item.key, (merged.get(item.key) || 0) + amountCents);
  }
  if (merged.size === 0) return [];

  return db.runTransaction(async tx => {
    const resolved = await effectivePlanLimits(db, workspaceId, wsData, now, tx);
    if (resolved.bypassed) return [];
    const { cap } = await paymentVolumeCap(wsData, resolved.limits.paymentVolumeCents, month, lookupRate);
    const read: VolumeReader = query => tx.get(query as never) as unknown as Promise<VolumeSnapshot>;
    const [paymentSnap, reservationSnap] = await Promise.all([
      read(db.collection('payments').where('workspaceId', '==', workspaceId)),
      read(db.collection(PAYMENT_VOLUME_RESERVATION_COLLECTION).where('workspaceId', '==', workspaceId)),
    ]);
    const { total: paymentUsed, countedReservationIds } = sumPaymentRowsVolume(paymentSnap.docs, month, capCurrency);
    let used = paymentUsed;
    const nowMs = now.getTime();
    const activeById = new Map<string, PaymentVolumeReservation>();
    for (const doc of reservationSnap.docs) {
      const data = doc.data() as WsData;
      if (String(data.month ?? '') !== month) continue;
      const expires = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN;
      if (!Number.isFinite(expires) || expires <= nowMs) continue;
      const id = String(data.id || doc.id);
      if (countedReservationIds.has(id)) continue;
      const amount = Number(data.amountCents);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      used += amount;
      activeById.set(String(data.key || ''), {
        id,
        workspaceId,
        month,
        key: String(data.key || ''),
        kind: data.kind === 'checkout' ? 'checkout' : 'payout',
        amountCents: amount,
        currency: typeof data.currency === 'string' ? data.currency : capCurrency,
        expiresAt: String(data.expiresAt),
        createdAt: String(data.createdAt || ''),
      });
    }

    let projected = used;
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const toWrite: PaymentVolumeReservation[] = [];
    const result: PaymentVolumeReservation[] = [];
    for (const [key, amountCents] of merged) {
      const existing = activeById.get(key);
      if (existing && existing.amountCents === amountCents) {
        result.push(existing);
        continue;
      }
      if (existing) projected -= existing.amountCents;
      projected += amountCents;
      const reservation: PaymentVolumeReservation = {
        id: paymentVolumeReservationId(workspaceId, key),
        workspaceId,
        month,
        key,
        kind,
        amountCents,
        currency: capCurrency,
        expiresAt,
        createdAt: now.toISOString(),
      };
      toWrite.push(reservation);
      result.push(reservation);
    }
    if (projected > cap) {
      throw paymentVolumeLimitError(projected, cap, capCurrency, used);
    }
    for (const reservation of toWrite) {
      tx.set(db.collection(PAYMENT_VOLUME_RESERVATION_COLLECTION).doc(reservation.id), { ...reservation });
    }
    return result;
  });
}

/** Release a reservation (best effort; an unreleased hold still expires on its own). */
export async function releasePaymentVolumeReservation(db: Firestore, reservationId: string | undefined): Promise<void> {
  if (!reservationId || !/^pvr_[0-9a-f]{32}$/.test(reservationId)) return;
  try {
    await db.collection(PAYMENT_VOLUME_RESERVATION_COLLECTION).doc(reservationId).delete();
  } catch {
    // the hold expires on its own; a cleanup failure must not fail the payment answer
  }
}
