/**
 * Section F scheduled workflow 1 of 4: utility bills (#1470 F07/H08).
 *
 * This first workflow is deliberately read-only and opt-in per workspace
 * (`workspace.scheduledWorkflows.utilityBills.enabled === true`). It finds utility bills that are
 * due soon or overdue and proposes them for a person to review. It never posts, pays, files or
 * emails anyone: a customer reminder is a separate external effect and money movement stays
 * outside generic scheduled bulk work. Bank matching, receipt processing and the month-end
 * checklist are the later workflows and are not part of this job.
 */
import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';

export const UTILITY_BILLS_WORKFLOW_ID = 'utility-bills';
const UTILITY_PATTERN = /\b(utility|utilities|electric(?:ity)?|water|gas|sewer|internet|broadband|phone|telecom|heating|cooling)\b/i;

export interface UtilityBillLike {
  id: string;
  vendorName?: string;
  category?: string;
  description?: string;
  isUtility?: boolean;
  status?: string;
  dueDate?: string;
  amountCents?: number;
  currency?: string;
}

export interface UtilityBillProposal {
  workspaceId: string;
  billId: string;
  vendorName: string;
  amountCents: number;
  currency: string;
  dueDate: string;
  daysUntilDue: number;
  overdue: boolean;
  action: 'review-utility-bill';
  externalEffect: 'none';
  note: string;
}

export interface UtilityBillsPlan {
  workflowId: typeof UTILITY_BILLS_WORKFLOW_ID;
  workspaceId: string;
  enabled: boolean;
  fromDate: string;
  windowDays: number;
  proposals: UtilityBillProposal[];
  skipped: number;
  sideEffects: 'none';
  note: string;
}

function ymd(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return ymd(parsed);
}

export function isUtilityBill(bill: UtilityBillLike): boolean {
  if (typeof bill.isUtility === 'boolean') return bill.isUtility;
  return UTILITY_PATTERN.test(`${bill.vendorName || ''} ${bill.category || ''} ${bill.description || ''}`);
}

/**
 * Pure planning step. It reads bills and returns review proposals; it cannot change a bill or
 * send anything. Only unpaid bills due within the window (or overdue) for an enabled workspace
 * are listed.
 */
export function planUtilityBillsWorkflow(input: {
  workspaceId: string;
  enabled: boolean;
  bills: readonly UtilityBillLike[];
  today: string;
  windowDays?: number;
}): UtilityBillsPlan {
  const windowDays = Math.max(0, Math.min(31, Math.floor(input.windowDays ?? 7)));
  const endDate = addDays(input.today, windowDays);
  const proposals: UtilityBillProposal[] = [];
  let skipped = 0;
  if (!input.enabled) {
    return {
      workflowId: UTILITY_BILLS_WORKFLOW_ID, workspaceId: input.workspaceId, enabled: false,
      fromDate: input.today, windowDays, proposals: [], skipped: input.bills.length, sideEffects: 'none',
      note: 'This workspace has not turned on the utility-bill workflow.',
    };
  }
  for (const bill of input.bills) {
    if (!isUtilityBill(bill) || !bill.dueDate) { skipped++; continue; }
    const status = String(bill.status || 'draft').toLowerCase();
    if (['paid', 'void', 'cancelled', 'deleted'].includes(status)) { skipped++; continue; }
    if (bill.dueDate > endDate) { skipped++; continue; }
    const daysUntilDue = Math.round((Date.parse(`${bill.dueDate}T00:00:00Z`) - Date.parse(`${input.today}T00:00:00Z`)) / 86_400_000);
    if (!Number.isFinite(daysUntilDue)) { skipped++; continue; }
    const overdue = daysUntilDue < 0;
    proposals.push({
      workspaceId: input.workspaceId, billId: bill.id, vendorName: String(bill.vendorName || 'Utility bill'),
      amountCents: Math.abs(Math.trunc(Number(bill.amountCents) || 0)), currency: String(bill.currency || ''),
      dueDate: bill.dueDate, daysUntilDue, overdue, action: 'review-utility-bill', externalEffect: 'none',
      note: overdue ? 'Overdue utility bill: review it. Payment needs its own approval.' : 'Utility bill due soon: review it. Payment needs its own approval.',
    });
  }
  proposals.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.billId.localeCompare(b.billId));
  return {
    workflowId: UTILITY_BILLS_WORKFLOW_ID, workspaceId: input.workspaceId, enabled: true,
    fromDate: input.today, windowDays, proposals, skipped, sideEffects: 'none',
    note: 'Read-only: listed utility bills for a person to review. Nothing was posted, paid, filed or emailed.',
  };
}

/** Daily runner: only workspaces that opted in are read; results are counts for the job log. */
export async function runDailyUtilityBillsWorkflow(db: Firestore = getDb(), options: { today?: string; windowDays?: number } = {}): Promise<{ workspaces: number; proposals: number; skipped: number }> {
  const today = options.today || ymd(new Date());
  const workspaces = await db.collection('workspaces').get();
  let checked = 0;
  let proposals = 0;
  let skipped = 0;
  for (const doc of workspaces.docs) {
    const workspace = doc.data() as { scheduledWorkflows?: { utilityBills?: { enabled?: boolean } } };
    if (workspace.scheduledWorkflows?.utilityBills?.enabled !== true) continue;
    checked++;
    const billsSnap = await db.collection('bills').where('workspaceId', '==', doc.id).get();
    const bills = billsSnap.docs.map(row => ({ ...row.data(), id: row.id }) as UtilityBillLike);
    const plan = planUtilityBillsWorkflow({ workspaceId: doc.id, enabled: true, bills, today, windowDays: options.windowDays });
    proposals += plan.proposals.length;
    skipped += plan.skipped;
  }
  return { workspaces: checked, proposals, skipped };
}
