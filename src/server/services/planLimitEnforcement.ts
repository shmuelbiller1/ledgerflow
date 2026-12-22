/**
 * CR6 / CR9 (#1423): enforcement for the commercial resource limits that already exist in
 * `src/lib/plans.ts`. Values, prices and add-ons are unchanged. Each gate reads an authoritative
 * count (stored rows/bytes) and the one effective plan (grants, expiry, overrides) through the
 * existing `plans.ts` / `entitlements.ts` / `platformGrantService.ts` owners.
 *
 * Refusals are HTTP 402 with a stable code and a plain-language reason the caller can act on.
 * No new limit, price or charge is invented here.
 */
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import { planFor, type PlanLimits } from '../../lib/plans';
import type { Firestore, Transaction } from '../db/firestore';
import { activeCoveringGrants, workspaceGrantState, workspaceOwnerUids } from './platformGrantService';

export type PlanLimitCode =
  | 'ENTITY_CAPACITY_EXCEEDED'
  | 'FIRM_CLIENT_CAPACITY_EXCEEDED'
  | 'STORAGE_CAPACITY_EXCEEDED'
  | 'EMAIL_CAPACITY_EXCEEDED';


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
 * Cached exact byte size written with a file row. Rows written before the cache existed are measured
 * once, then saved with `storageBytes` so later checks never read file bodies again.
 */
function cachedStorageBytes(data: WsData | undefined): number | null {
  const raw = Number(data?.storageBytes);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null;
}

/**
 * Stored bytes of one workspace: live PostgreSQL sums the cached `storageBytes` numbers in SQL.
 * Legacy rows without the cache are read once, measured, and written back in the same transaction.
 * Memory/sandbox transactions use the same cache with a row walk because they have no SQL runner.
 */
async function storedWorkspaceFileBytes(tx: Transaction, db: Firestore, workspaceId: string): Promise<number> {
  const rawSql = typeof (tx as unknown as { readRows?: unknown }).readRows === 'function';
  if (db.sandboxId || !rawSql) {
    const documents = await tx.get(db.collection('documents').where('workspaceId', '==', workspaceId));
    return documents.docs.reduce((sum, doc) => {
      const data = doc.data() as WsData;
      return sum + (cachedStorageBytes(data) ?? storedFileBytes(data));
    }, 0);
  }
  const rows = await (tx as unknown as {
    readRows<R>(sql: string, params: unknown[]): Promise<R[]>;
  }).readRows<{ total: string | number; missing_ids: string[] }>(`
    select
      coalesce(sum(
        case when jsonb_typeof(data->'storageBytes') = 'number'
          then greatest(0, trunc((data->>'storageBytes')::numeric))::bigint
          else 0::bigint
        end
      )::bigint, 0) as total,
      coalesce(array_agg(id) filter (where jsonb_typeof(data->'storageBytes') is distinct from 'number'), '{}'::text[]) as missing_ids
    from ${db.tableSource('documents')}
    where workspace_id = $1
  `, [workspaceId]);
  let total = Number(rows[0]?.total || 0);
  const missingIds = rows[0]?.missing_ids || [];
  if (missingIds.length > 0) {
    const docs = await tx.getAll(...missingIds.map(id => db.collection('documents').doc(id)));
    for (const doc of docs) {
      const bytes = storedFileBytes(doc.data() as WsData);
      total += bytes;
      tx.update(doc.ref, { storageBytes: bytes });
    }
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
  const txReader = tx && typeof (tx as unknown as { readRows?: unknown }).readRows === 'function'
    ? tx as unknown as { readRows<R>(sql: string, params: unknown[]): Promise<R[]> }
    : null;
  const dbReader = !db.sandboxId && typeof (db as unknown as { readRows?: unknown }).readRows === 'function'
    ? db as unknown as { readRows<R>(sql: string, params: unknown[]): Promise<R[]> }
    : null;
  const reader = txReader ?? dbReader;
  let used: number;
  if (reader) {
    // Count in SQL: only the month and workspace index are read, never every email row body.
    const rows = await reader.readRows<{ n: string | number }>(
      `select count(*)::int as n
         from ${db.tableSource('emailEvents')}
        where workspace_id = $1
          and data->>'event' = 'sent'
          and left(data->>'timestamp', 7) = $2`,
      [workspaceId, month],
    );
    used = Number(rows[0]?.n || 0);
  } else {
    const snap = await (tx ? tx.get(db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('event', '==', 'sent'))
      : db.collection('emailEvents').where('workspaceId', '==', workspaceId).where('event', '==', 'sent').get());
    used = snap.docs.filter(doc => {
      const data = doc.data() as WsData;
      return String(data.timestamp ?? '').slice(0, 7) === month;
    }).length;
  }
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
