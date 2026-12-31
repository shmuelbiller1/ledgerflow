/**
 * #1319 durable seller metering runs and the daily schedule.
 *
 * One run per seller workspace and billing period (`YYYY-MM`): the record id is a stable hash of
 * both, so a retry or a scheduled rerun returns the existing snapshot instead of creating a second
 * one. A run snapshots the metered inputs, caller-supplied plan, lines and unsaved invoice draft.
 * It never saves, numbers, posts or emails an invoice and never calls Stripe or charges money.
 */
import { createHash } from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { getDb } from '../db/firestore';
import {
  SELLER_BILLING_RUNS,
  previewSellerMetering,
  sellerPlanProblem,
  type SellerMeteringPreview,
  type SellerMeteringPreviewInput,
} from './sellerMeteringService';
import type { SellerRatePlan } from '../../lib/sellerBilling';
import { booksAtRest } from '../../lib/scheduledWork';

export const SELLER_BILLING_PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

export function sellerBillingRunId(sellerWorkspaceId: string, period: string): string {
  if (!SELLER_BILLING_PERIOD.test(period)) throw new Error('Seller billing period must be YYYY-MM');
  const digest = createHash('sha256').update(`${sellerWorkspaceId}\0${period}`, 'utf8').digest('hex').slice(0, 32);
  return `seller_run_${digest}`;
}

export interface SellerMeteringRunInput extends Omit<SellerMeteringPreviewInput, 'currency'> {
  period: string;
  actorEmail?: string;
  currency?: string;
}

export interface SellerMeteringRunRecord {
  id: string;
  workspaceId: string;
  sellerWorkspaceId: string;
  sellerUid: string;
  period: string;
  groupId?: string;
  workspaceIds: string[];
  clients: SellerMeteringPreview['clients'];
  usage: SellerMeteringPreview['usage'];
  plan: SellerRatePlan;
  lines: SellerMeteringPreview['lines'];
  subtotalMinor: number;
  currency: string;
  draft: SellerMeteringPreview['draft'];
  invoiceId: null;
  chargeStatus: 'not_charged';
  status: 'metered';
  idempotencyKey: string;
  meteredAt: string;
  createdAt: string;
  createdBy: string;
  createdByEmail?: string;
}

export type SellerMeteringRunOutcome = { run: SellerMeteringRunRecord; replayed: boolean };

export function buildSellerMeteringRunRecord(
  id: string,
  input: SellerMeteringRunInput,
  preview: SellerMeteringPreview,
  now = new Date().toISOString(),
): SellerMeteringRunRecord {
  if (!SELLER_BILLING_PERIOD.test(input.period)) throw new Error('Seller billing period must be YYYY-MM');
  const problem = sellerPlanProblem(input.plan);
  if (problem) throw Object.assign(new Error(problem), { status: 400, code: 'INVALID_INPUT' });
  return {
    id,
    workspaceId: input.sellerWorkspaceId,
    sellerWorkspaceId: input.sellerWorkspaceId,
    sellerUid: input.sellerUid,
    period: input.period,
    ...(input.groupId ? { groupId: input.groupId } : {}),
    workspaceIds: preview.workspaceIds,
    clients: preview.clients,
    usage: preview.usage,
    plan: input.plan,
    lines: preview.lines,
    subtotalMinor: preview.subtotalMinor,
    currency: preview.currency,
    draft: preview.draft,
    invoiceId: null,
    chargeStatus: 'not_charged',
    status: 'metered',
    idempotencyKey: `${input.sellerWorkspaceId}:${input.period}`,
    meteredAt: now,
    createdAt: now,
    createdBy: input.sellerUid,
    ...(input.actorEmail ? { createdByEmail: input.actorEmail } : {}),
  };
}

/** Save (or return the existing) run inside a transaction. Reads first; no invoice or charge write. */
export async function saveSellerMeteringRunInTransaction(
  db: Firestore,
  tx: Transaction,
  input: SellerMeteringRunInput,
  preparedPreview?: SellerMeteringPreview,
): Promise<SellerMeteringRunOutcome> {
  const id = sellerBillingRunId(input.sellerWorkspaceId, input.period);
  const ref = db.collection(SELLER_BILLING_RUNS).doc(id);
  const existing = await tx.get(ref);
  if (existing.exists) return { run: (existing.data() as SellerMeteringRunRecord), replayed: true };
  const preview = preparedPreview || await previewSellerMetering(db, input);
  const record = buildSellerMeteringRunRecord(id, input, preview);
  tx.create(ref, record as unknown as Record<string, unknown>);
  return { run: record, replayed: false };
}

/** Direct (non-command) run used by the scheduled job; still serializable and idempotent. */
export async function runSellerMetering(db: Firestore, input: SellerMeteringRunInput): Promise<SellerMeteringRunOutcome> {
  const id = sellerBillingRunId(input.sellerWorkspaceId, input.period);
  const ref = db.collection(SELLER_BILLING_RUNS).doc(id);
  const existing = await ref.get();
  if (existing.exists) return { run: existing.data() as SellerMeteringRunRecord, replayed: true };
  const preview = await previewSellerMetering(db, input);
  return db.runTransaction(tx => saveSellerMeteringRunInTransaction(db, tx, input, preview));
}

function periodEnd(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const lastDay = m === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
  return `${period}-${String(lastDay).padStart(2, '0')}`;
}

/** The period the daily schedule meters: the previous UTC calendar month. */
export function previousSellerPeriod(now = new Date()): string {
  const [year, month] = now.toISOString().slice(0, 7).split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export interface DailySellerMeteringResult {
  period: string;
  sellersScanned: number;
  created: number;
  replayed: number;
  skipped: Array<{ workspaceId: string; reason: string }>;
}

/**
 * Daily job body (#1319 scheduling). Sellers opt in by saving a caller-supplied plan with
 * `autoRun: true` on their workspace (`seller.saveplan`). It creates at most one metered snapshot
 * per seller and prior month, with no invoice saved and no charge made. A seller whose saved plan
 * is missing/invalid is skipped with a reason; it never throws for one seller and stops the rest.
 */
export async function runDailySellerMetering(now = new Date(), dbOverride?: Firestore): Promise<DailySellerMeteringResult> {
  const db = dbOverride || getDb();
  const period = previousSellerPeriod(now);
  const snap = await db.collection('workspaces').where('sellerBillingPlan.autoRun', '==', true).get();
  const result: DailySellerMeteringResult = { period, sellersScanned: snap.docs.length, created: 0, replayed: 0, skipped: [] };
  for (const doc of snap.docs) {
    const ws = doc.data() || {};
    if (booksAtRest(ws)) { result.skipped.push({ workspaceId: doc.id, reason: 'Workspace is at rest' }); continue; }
    const settings = (ws.sellerBillingPlan || {}) as Record<string, unknown>;
    const plan = settings.plan as SellerRatePlan | undefined;
    const problem = sellerPlanProblem(plan);
    if (problem) { result.skipped.push({ workspaceId: doc.id, reason: problem }); continue; }
    const ownerUid = String(ws.uid || '');
    if (!ownerUid) { result.skipped.push({ workspaceId: doc.id, reason: 'Workspace has no owner identity' }); continue; }
    const date = periodEnd(period);
    try {
      const outcome = await runSellerMetering(db, {
        sellerWorkspaceId: doc.id,
        sellerUid: ownerUid,
        ...(typeof settings.groupId === 'string' && settings.groupId ? { groupId: settings.groupId } : {}),
        plan: plan!,
        customerId: typeof settings.customerId === 'string' && settings.customerId ? settings.customerId : 'unassigned-customer',
        ...(typeof settings.customerName === 'string' && settings.customerName ? { customerName: settings.customerName } : {}),
        date, dueDate: date, period,
        actorEmail: 'scheduler@ledgerflow',
      });
      if (outcome.replayed) result.replayed += 1; else result.created += 1;
    } catch (err) {
      result.skipped.push({ workspaceId: doc.id, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}
