/**
 * #1335 E14: the workspaces an administrator sees, read from the stored records.
 *
 * The old answer downloaded every ledger row of the first 30 workspaces on each refresh (the screen
 * asks every 15 seconds) and filled what it did not know with invented values: plan "sandbox", three
 * seats, one user. Here the database counts, every workspace is reachable by page and by search, the
 * plan and the seat limit come from the same resolver enforcement uses, and what is not stored is `null`.
 */
import type { Firestore } from '../db/firestore';
import type { ApiLog } from '../http/serverKit';
import { apiLogsForWorkspace } from '../http/apiRequestLog';
import { resolveEffectiveEntitlement, type EffectiveEntitlement, type PlatformGrantRecord } from '../../lib/entitlements';
import { seatLimitFor } from '../../lib/plans';
import { grantsForOwners } from './platformGrantRecords';
import { workspaceOwnerUids } from './platformGrantService';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';

export const WORKSPACE_PAGE = 50;
const MAX_PAGE = 100;

export interface AdminWorkspaceRow {
  id: string;
  name: string;
  /** Marked for deletion: it still holds records until the purge. */
  deleted: boolean;
  /** The plan as stored on the workspace; null when none was ever written. */
  plan: string | null;
  effectivePlan: string;
  planSource: EffectiveEntitlement['planSource'];
  billingBypassed: boolean;
  tester: boolean;
  stillBilled: boolean;
  /** People on the workspace, and the limit an invitation is held to. */
  seatCount: number;
  seatLimit: number;
  maxSeats: number | null;
  concurrentUserLimit: number | null;
  computeCreditBalance: number | null;
  apiQuotaTotalCentsUsed: number;
  apiQuotaMonthlyLimitCents: number | null;
  creditCostMultiplier: number | null;
  quotaCentsMultiplier: number | null;
  bypassBilling: boolean;
  customKeyCreditCharge: number | null;
  customKeyCentsCharge: number | null;
  /** Ledger entries stored, whatever their status. */
  txCount: number;
  /** Requests and server errors among the last 100 this server instance answered. */
  requestCount: number;
  errorCount: number;
}

export interface AdminWorkspacePage {
  checkedAt: string;
  /** Workspaces that match the search (all of them without one). */
  total: number;
  tenants: AdminWorkspaceRow[];
  nextStartAfter: string | null;
}

export type WorkspacePageQuery = { search?: string; startAfter?: string; limit?: number };
type WorkspaceRecord = { id: string; data: Record<string, unknown> };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** One page of workspaces in id order, found by a part of the name or of the id. */
export async function workspacePage(db: Firestore, query: WorkspacePageQuery = {}): Promise<{ total: number; rows: WorkspaceRecord[]; nextStartAfter: string | null }> {
  const limit = Math.min(MAX_PAGE, Math.max(1, Math.trunc(Number(query.limit) || WORKSPACE_PAGE)));
  const search = String(query.search ?? '').trim().toLowerCase().slice(0, 200);
  const matches = `($1 = '' or strpos(lower(coalesce(data->>'name', '')), $1) > 0 or strpos(lower(id), $1) > 0)`;
  const [count, page] = await Promise.all([
    db.pool.query<{ n: string }>(`select count(*)::text as n from ${db.tableSource('workspaces')} where ${matches}`, [search]),
    db.pool.query<WorkspaceRecord>(
      `select id, data from ${db.tableSource('workspaces')} where ${matches} and id > $2 order by id limit $3`,
      [search, String(query.startAfter ?? ''), limit + 1]),
  ]);
  const rows = page.rows.slice(0, limit);
  return { total: Number(count.rows[0]?.n ?? 0), rows, nextStartAfter: page.rows.length > limit ? rows[rows.length - 1].id : null };
}

/** What the resolver answers for one stored workspace, from the grants of everyone who owns it. */
export function entitlementOf(row: WorkspaceRecord, grants: PlatformGrantRecord[], now: Date): EffectiveEntitlement {
  return resolveEffectiveEntitlement({ ...row.data, id: row.id, ownerUids: workspaceOwnerUids(row.data) }, grants, now);
}

export async function buildWorkspaceTelemetry(
  db: Firestore, apiLogs: ApiLog[], query: WorkspacePageQuery = {}, now = new Date(),
): Promise<AdminWorkspacePage> {
  const { total, rows, nextStartAfter } = await workspacePage(db, query);
  const ids = rows.map(r => r.id);
  const [entries, shards, grants] = ids.length ? await Promise.all([
    db.pool.query<{ workspace_id: string; n: string }>(
      `select workspace_id, count(*)::text as n from ${db.tableSource('transactions')} where workspace_id = any($1::text[]) group by workspace_id`, [ids]),
    db.pool.query<{ workspace_id: string; n: string }>(
      `select workspace_id, sum((data->>'value')::numeric)::text as n from ${db.tableSource('workspaceShards')}
       where workspace_id = any($1::text[]) and data->>'metric' = 'computeCreditBalance' group by 1`, [ids]),
    grantsForOwners(db, rows.flatMap(r => workspaceOwnerUids(r.data))),
  ]) : [{ rows: [] }, { rows: [] }, []];
  const entryCount = new Map(entries.rows.map(r => [r.workspace_id, Number(r.n)]));
  const shardSum = new Map(shards.rows.map(r => [r.workspace_id, Number(r.n)]));

  return {
    checkedAt: now.toISOString(),
    total,
    nextStartAfter,
    tenants: rows.map(row => {
      const { id, data } = row;
      const entitlement = entitlementOf(row, grants, now);
      const balance = num(data.computeCreditBalance);
      const logs = apiLogsForWorkspace(apiLogs, id);
      return {
        id,
        name: text(data.name) ?? 'Unnamed workspace',
        deleted: Boolean(data.deletedAt),
        plan: text(data.plan),
        effectivePlan: entitlement.effectivePlan,
        planSource: entitlement.planSource,
        billingBypassed: entitlement.billingBypassed,
        tester: entitlement.tester,
        stillBilled: entitlement.paid.subscribed,
        seatCount: workspaceMemberIds(data).length,
        seatLimit: seatLimitFor(entitlement.effectivePlan, data.maxSeats),
        maxSeats: num(data.maxSeats),
        concurrentUserLimit: num(data.concurrentUserLimit),
        computeCreditBalance: balance === null ? null : balance + (shardSum.get(id) ?? 0),
        apiQuotaTotalCentsUsed: num(data.apiQuotaTotalCentsUsed) ?? 0,
        apiQuotaMonthlyLimitCents: num(data.apiQuotaMonthlyLimitCents),
        creditCostMultiplier: num(data.creditCostMultiplier),
        quotaCentsMultiplier: num(data.quotaCentsMultiplier),
        bypassBilling: data.bypassBilling === true,
        customKeyCreditCharge: num(data.customKeyCreditCharge),
        customKeyCentsCharge: num(data.customKeyCentsCharge),
        txCount: entryCount.get(id) ?? 0,
        requestCount: logs.length,
        errorCount: logs.filter(l => l.statusCode >= 500).length,
      };
    }),
  };
}

/**
 * The administrative facts of one workspace. Settings a customer typed for their own books (tax number,
 * bank details, addresses, logo, templates) are not platform administration and are not sent.
 */
const DETAIL_FIELDS = [
  'plan', 'concurrentUserLimit', 'maxSeats', 'computeCreditBalance', 'apiQuotaMonthlyLimitCents', 'apiQuotaTotalCentsUsed',
  'creditCostMultiplier', 'quotaCentsMultiplier', 'bypassBilling', 'bypassBillingGrantId', 'bypassBillingUntil', 'planBeforeGrant',
  'customKeyCreditCharge', 'customKeyCentsCharge', 'freeWorkspaceTxCap', 'createdAt', 'updatedAt', 'deletedAt',
] as const;

export async function workspaceAdminDetail(db: Firestore, workspaceId: string, now = new Date()) {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  const owners = workspaceOwnerUids(data);
  const ownerGrants = await grantsForOwners(db, owners);
  const entitlement = entitlementOf({ id: workspaceId, data }, ownerGrants, now);
  return {
    checkedAt: now.toISOString(),
    workspace: {
      id: workspaceId,
      name: text(data.name) ?? 'Unnamed workspace',
      ...Object.fromEntries(DETAIL_FIELDS.filter(f => data[f] !== undefined).map(f => [f, data[f]])),
      ownerUids: owners,
      seatCount: workspaceMemberIds(data).length,
      seatLimit: seatLimitFor(entitlement.effectivePlan, data.maxSeats),
    },
    entitlement: {
      effectivePlan: entitlement.effectivePlan,
      planSource: entitlement.planSource,
      billingBypassed: entitlement.billingBypassed,
      tester: entitlement.tester,
      stillBilled: entitlement.paid.subscribed,
      subscriptionStatus: entitlement.paid.status,
      paymentStatus: entitlement.paid.paymentStatus,
      planEndsAt: entitlement.paid.planEndsAt,
      grantExpiresAt: entitlement.grant?.expiresAt ?? null,
      discrepancies: entitlement.discrepancies,
    },
    ownerGrants,
  };
}
