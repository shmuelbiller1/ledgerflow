/**
 * CR6 / CR9 (#1423): enforcement for the commercial resource limits that already exist in
 * `src/lib/plans.ts`. Values, prices and add-ons are unchanged. Each gate reads an authoritative
 * count (stored rows/bytes) and the one effective plan (grants, expiry, overrides) through the
 * existing `plans.ts` / `entitlements.ts` / `platformGrantService.ts` owners.
 *
 * Refusals are HTTP 402 with a stable code and a plain-language reason the caller can act on.
 * No new limit, price or charge is invented here.
 */
import { currencyDigits, minorToMajor } from '../../lib/currencyMinorUnits';
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import { planFor, type PlanLimits } from '../../lib/plans';
import type { Firestore, Transaction } from '../db/firestore';
import { activeCoveringGrants, workspaceGrantState, workspaceOwnerUids } from './platformGrantService';

export type PlanLimitCode =
  | 'ENTITY_CAPACITY_EXCEEDED'
  | 'FIRM_CLIENT_CAPACITY_EXCEEDED'
  | 'STORAGE_CAPACITY_EXCEEDED'
  | 'PAYMENT_VOLUME_CAPACITY_EXCEEDED';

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
  const documents = await tx.get(db.collection('documents').where('workspaceId', '==', workspaceId));
  const existingBytes = documents.docs.reduce((sum, doc) => sum + storedFileBytes(doc.data() as WsData), 0);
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
function isOnlinePayment(data: WsData): boolean {
  const payoutRef = typeof data.reference === 'string' && data.reference.length > 0
    ? data.reference
    : (typeof data.referenceNumber === 'string' ? data.referenceNumber : '');
  const transferStatus = typeof data.payoutTransferStatus === 'string' ? data.payoutTransferStatus : '';
  // An issued reference proves the transfer was sent. A pending, unknown, or issued status also
  // counts it: the request may have reached the processor when the response or reference write failed.
  // Only a confirmed failure (no reference, status 'failed') stays outside monthly usage.
  if (data.payoutTransferMetadataVersion === 1 && (payoutRef.length > 0 || ['pending', 'unknown', 'issued'].includes(transferStatus))) return true;
  const metadata = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
    ? data.metadata as WsData
    : undefined;
  return typeof metadata?.stripeSessionId === 'string' && metadata.stripeSessionId.length > 0;
}

/** This UTC month's online invoice and vendor payout volume. */
export async function monthlyPaymentVolumeCents(db: Firestore, workspaceId: string, now = new Date()): Promise<number> {
  const month = now.toISOString().slice(0, 7);
  const snap = await db.collection('payments').where('workspaceId', '==', workspaceId).get();
  let total = 0;
  for (const doc of snap.docs) {
    const data = doc.data() as WsData;
    const status = String(data.status ?? 'completed');
    if (status === 'void' || status === 'failed') continue;
    const date = String(data.paymentDate ?? data.date ?? '');
    if (date.slice(0, 7) !== month) continue;
    if (!isOnlinePayment(data)) continue;
    const amount = Number(data.amountCents);
    if (Number.isFinite(amount)) total += amount;
  }
  return total;
}

function moneyText(cents: number, currency: unknown): string {
  const code = typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : '';
  if (!code) return `${cents} minor units`;
  return `${minorToMajor(cents, code).toFixed(currencyDigits(code))} ${code}`;
}

/** Online invoice checkout and vendor payouts share this monthly plan-allowance gate. */
export async function assertPaymentVolumeCapacity(
  db: Firestore,
  workspaceId: string,
  wsData: WsData,
  additionalCents: number,
  now = new Date(),
): Promise<void> {
  const resolved = await effectivePlanLimits(db, workspaceId, wsData, now);
  if (resolved.bypassed) return;
  const cap = Number(wsData.maxMonthlyPaymentVolumeCents) || resolved.limits.paymentVolumeCents;
  const used = await monthlyPaymentVolumeCents(db, workspaceId, now);
  const projected = used + Math.max(0, additionalCents);
  if (projected > cap) {
    throw new PlanLimitError(
      'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
      `Payment Required: Monthly payment volume limit reached (${moneyText(projected, wsData.currency)} would exceed the ${moneyText(cap, wsData.currency)} plan allowance). Upgrade the workspace plan in Settings → Billing & Plan to process more this month.`,
      cap,
      used,
      'minorUnits',
    );
  }
}
