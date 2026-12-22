import crypto from 'node:crypto';
import { monthlyEntryLimit } from '../lib/quotaLimit';
import { billedWorkspaceBypass } from './entitlementGate';

export { ENTRY_CHARGE_CENTS, monthlyEntryLimit } from '../lib/quotaLimit';

export const QUOTA_REFUSED_CODE = 'PLAN_CAPACITY_EXCEEDED';

export const QUOTA_POLICY_UNAVAILABLE_CODE = 'QUOTA_POLICY_UNAVAILABLE';

export const QUOTA_METER_COLLECTION = 'quotaMeters';

export function quotaMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function quotaMeterId(workspaceId: string, month: string): string {
  const token = crypto.createHash('sha256').update(`${workspaceId}\u0000${month}`).digest('hex').slice(0, 32);
  return `qm_${month}_${token}`;
}

export class QuotaRefused extends Error {
  readonly status = 402;
  readonly code = QUOTA_REFUSED_CODE;
  readonly details: { code: string; cap: number; current: number };
  constructor(readonly cap: number, readonly current: number) {
    super(`Payment Required: Custom API transaction quota reached (${current}/${cap}).`);
    this.name = 'QuotaRefused';
    this.details = { code: QUOTA_REFUSED_CODE, cap, current };
  }
}

export class QuotaPolicyUnavailable extends Error {
  readonly status = 503;
  readonly code = QUOTA_POLICY_UNAVAILABLE_CODE;
  constructor() {
    super('The workspace\'s plan could not be read, so the entry was not saved. Try again.');
    this.name = 'QuotaPolicyUnavailable';
  }
}

export function quotaRefusalBody(error: QuotaRefused): { status: 'error'; message: string; code: string; cap: number; current: number } {
  return { status: 'error', message: error.message, code: error.code, cap: error.cap, current: error.current };
}

export function quotaFailureBody(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof QuotaRefused) return quotaRefusalBody(error);
  if (error instanceof QuotaPolicyUnavailable) return { status: 'error', message: error.message, code: error.code };
  return undefined;
}

interface MeterTransaction {
  get(ref: unknown): Promise<{ data(): Record<string, unknown> | undefined }>;
  set(ref: unknown, data: Record<string, unknown>): unknown;
}

export async function withMonthlyQuota<T>(
  tx: MeterTransaction,
  db: { collection(name: string): { doc(id: string): unknown } } & Parameters<typeof billedWorkspaceBypass>[0],
  workspaceId: string,
  workspace: Record<string, unknown> | null | undefined,
  amount: number,
  save: () => Promise<T>,
  now: Date = new Date(),
  reserve?: (spend: () => void) => void,
): Promise<T> {
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) throw new QuotaPolicyUnavailable();
  if (amount <= 0) return save();
  const limit = monthlyEntryLimit(workspace);

  const month = quotaMonth(now);
  const ref = db.collection(QUOTA_METER_COLLECTION).doc(quotaMeterId(workspaceId, month));
  const existing = (await tx.get(ref)).data() as { count?: unknown; cutoverFrom?: unknown } | undefined;
  const used = Number(existing?.count || 0);

  if (limit !== null) {
    if (!(await billedWorkspaceBypass(db, workspace, workspaceId, now, tx)) && used + amount > limit) {
      throw new QuotaRefused(limit, used);
    }
  }
  const cutoverFrom = typeof existing?.cutoverFrom === 'string' ? existing.cutoverFrom : month;

  const result = await save();
  const spend = () => tx.set(ref, { workspaceId, month, count: used + amount, cutoverFrom, updatedAt: new Date().toISOString() });
  if (reserve) reserve(spend);
  else spend();
  return result;
}

export function pendingEntries(input: unknown): number {
  const rows = (input as { transactions?: unknown } | null | undefined)?.transactions;
  return Array.isArray(rows) ? Math.max(1, rows.length) : 1;
}

export async function monthlyEntriesUsed(
  db: { collection(name: string): { doc(id: string): { get(): Promise<{ data(): Record<string, unknown> | undefined }> } } },
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const month = quotaMonth(now);
  const snap = await db.collection(QUOTA_METER_COLLECTION).doc(quotaMeterId(workspaceId, month)).get();
  return Number(snap.data()?.count || 0);
}
