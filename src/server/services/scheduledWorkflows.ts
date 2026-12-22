/**
 * Section F scheduled workflows (#1470 F07/H08): utility bills, bank line matching, receipt
 * processing and the month-end checklist.
 *
 * Every workflow is read-only and opt-in per workspace (`scheduledWorkflows.<key>.enabled`).
 * A run proposes items for a person and delivers one in-app `workflow.ready` notice per recipient.
 * Nothing is posted, paid, filed or emailed.
 */
import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';
import { NOTIFICATION_TYPES, notificationRecipients, type NotificationPrefs } from '../../lib/notifications';
import { notificationId } from './notificationService';

export type WorkflowKey = 'utilityBills' | 'bankMatching' | 'receiptProcessing' | 'monthEndChecklist';
interface Proposal { recordId: string; title: string }
interface WorkspaceRow {
  id: string; currency?: string; uid?: string; members?: unknown; roles?: unknown; admins?: unknown;
  lockDate?: string | null; lockedUntilDate?: string; fiscalYearStartMonth?: number;
  closeSteps?: Array<{ id: string; title: string; frequency?: string }>;
  scheduledWorkflows?: Partial<Record<WorkflowKey, { enabled?: boolean }>>;
}
interface DocRow { id: string; status?: string; totalAmountCents?: number; amountPaidCents?: number; currency?: string }
interface BillRow extends DocRow { vendorName?: string; category?: string; description?: string; isUtility?: boolean; dueDate?: string; amountCents?: number }
interface LineRow extends DocRow { date?: string; description?: string; amountCents?: number; matchedTransactionId?: string }

const LABELS: Record<WorkflowKey, string> = {
  utilityBills: 'Utility bills to review', bankMatching: 'Bank lines to match',
  receiptProcessing: 'Receipts to process', monthEndChecklist: 'Month-end checklist',
};
const UTILITY = /\b(utility|utilities|electric(?:ity)?|water|gas|sewer|internet|broadband|phone|telecom|heating|cooling)\b/i;
const CAP = 2000;
const ymd = (value: Date) => value.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => ymd(new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000));

function isUtilityBill(bill: BillRow): boolean {
  return typeof bill.isUtility === 'boolean' ? bill.isUtility : UTILITY.test(`${bill.vendorName || ''} ${bill.category || ''} ${bill.description || ''}`);
}

function openDocuments(rows: DocRow[]): Array<DocRow & { outstandingCents: number }> {
  return rows
    .filter(row => !['draft', 'void', 'cancelled', 'rejected', 'paid'].includes(String(row.status || '').toLowerCase()))
    .map(row => ({ ...row, outstandingCents: Math.abs(Math.trunc(Number(row.totalAmountCents) || 0)) - Math.trunc(Number(row.amountPaidCents) || 0) }))
    .filter(row => row.outstandingCents > 0);
}

async function rows<T>(db: Firestore, collection: string, workspaceId: string): Promise<T[]> {
  const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).limit(CAP).get();
  return snap.docs.map(doc => ({ ...(doc.data() as object), id: doc.id } as T));
}

async function deliver(db: Firestore, workspace: WorkspaceRow, key: WorkflowKey, proposals: Proposal[], today: string): Promise<number> {
  const kind = 'workflow.ready' as const;
  const eligible = notificationRecipients(workspace, kind, new Map());
  if (!eligible.length) return 0;
  const prefs = new Map<string, NotificationPrefs | undefined>();
  for (const uid of eligible) {
    try {
      const profile = await db.collection('users').doc(uid).get();
      prefs.set(uid, (profile.data() as { notificationPrefs?: NotificationPrefs } | undefined)?.notificationPrefs);
    } catch { /* default preference */ }
  }
  const label = LABELS[key];
  const titles = proposals.slice(0, 5).map(row => row.title).join('; ');
  const title = `${label}: ${proposals.length} to review`.slice(0, 140);
  const message = `${label} found ${proposals.length}: ${titles}${proposals.length > 5 ? '; …' : ''}. Nothing was posted, paid, filed or emailed.`.slice(0, 400);
  let sent = 0;
  for (const uid of notificationRecipients(workspace, kind, prefs)) {
    try {
      await db.collection('notifications').doc(notificationId(workspace.id, `${key}:${today}`, uid)).create({
        workspaceId: workspace.id, uid, kind, title, message, linkTab: NOTIFICATION_TYPES[kind].tab,
        eventKey: `${key}:${today}`, read: false, createdAt: new Date().toISOString(),
      });
      sent++;
    } catch (error) {
      if ((error as { code?: number }).code !== 6) throw error;
    }
  }
  return sent;
}

type Collector = (db: Firestore, workspace: WorkspaceRow, today: string) => Promise<{ proposals: Proposal[]; skipped: number }>;
async function runJob(db: Firestore, key: WorkflowKey, options: { today?: string }, collect: Collector) {
  const today = options.today || ymd(new Date());
  const workspaces = await db.collection('workspaces').get();
  let checked = 0, proposals = 0, skipped = 0, notified = 0;
  for (const doc of workspaces.docs) {
    const workspace = { ...(doc.data() as Record<string, unknown>), id: doc.id } as WorkspaceRow;
    if (workspace.scheduledWorkflows?.[key]?.enabled !== true) continue;
    checked++;
    const plan = await collect(db, workspace, today);
    proposals += plan.proposals.length;
    skipped += plan.skipped;
    if (plan.proposals.length) notified += await deliver(db, workspace, key, plan.proposals, today);
  }
  return { workspaces: checked, proposals, skipped, notified };
}

async function utilityBills(db: Firestore, workspace: WorkspaceRow, today: string) {
  const bills = await rows<BillRow>(db, 'bills', workspace.id);
  const endDate = addDays(today, 7);
  const proposals: Proposal[] = [];
  let skipped = 0;
  for (const bill of bills) {
    if (!isUtilityBill(bill) || !bill.dueDate || bill.dueDate > endDate
      || ['paid', 'void', 'cancelled', 'deleted'].includes(String(bill.status || 'draft').toLowerCase())) { skipped++; continue; }
    const days = Math.round((Date.parse(`${bill.dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    if (!Number.isFinite(days)) { skipped++; continue; }
    proposals.push({ recordId: bill.id, title: `${bill.vendorName || 'Utility bill'} ${days < 0 ? 'is overdue' : 'is due soon'}` });
  }
  proposals.sort((a, b) => a.recordId.localeCompare(b.recordId));
  return { proposals, skipped };
}

async function bankMatching(db: Firestore, workspace: WorkspaceRow, _today: string) {
  const [lines, invoices, bills] = await Promise.all([
    rows<LineRow>(db, 'bankLines', workspace.id), rows<DocRow>(db, 'invoices', workspace.id), rows<DocRow>(db, 'bills', workspace.id),
  ]);
  const openInvoices = openDocuments(invoices);
  const openBills = openDocuments(bills);
  const proposals: Proposal[] = [];
  let skipped = 0;
  for (const line of lines) {
    const amount = Math.trunc(Number(line.amountCents) || 0);
    if (String(line.status || 'pending') !== 'pending' || line.matchedTransactionId || !amount) { skipped++; continue; }
    const wanted = Math.abs(amount);
    const candidates = (amount > 0 ? openInvoices : openBills).filter(row => row.outstandingCents === wanted);
    if (!candidates.length) { skipped++; continue; }
    proposals.push({ recordId: line.id, title: `Bank line ${line.date || ''} ${line.description || line.id}`.trim() });
  }
  proposals.sort((a, b) => a.recordId.localeCompare(b.recordId));
  return { proposals, skipped };
}

async function receipts(db: Firestore, workspace: WorkspaceRow, _today: string) {
  const found = await db.readRows<{ id: string; name: string | null }>(
    `select id, data->>'name' as "name" from ${db.tableSource('documents')}
      where workspace_id = $1 and nullif(data->>'fileUrl', '') is not null
        and (nullif(data->>'linkedCollection', '') is null or nullif(data->>'linkedId', '') is null)
      order by id asc limit $2`,
    [workspace.id, CAP],
  );
  return { proposals: found.map(row => ({ recordId: row.id, title: row.name || `Receipt ${row.id}` })), skipped: 0 };
}

function stepDue(step: { frequency?: string }, month: string, start: number): boolean {
  if (step.frequency === 'monthly') return true;
  const position = (Number(month.slice(5, 7)) - Math.min(Math.max(Math.trunc(start) || 1, 1), 12) + 12) % 12;
  return step.frequency === 'quarterly' ? position % 3 === 2 : position === 11;
}

async function monthEnd(_db: Firestore, workspace: WorkspaceRow, today: string) {
  const last = new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00.000Z`) - 86_400_000);
  const lastDay = ymd(last);
  const month = lastDay.slice(0, 7);
  if (String(workspace.lockDate || workspace.lockedUntilDate || '') >= lastDay) return { proposals: [], skipped: 1 };
  const proposals: Proposal[] = [{ recordId: `${workspace.id}:${month}`, title: `Close ${month}` }];
  for (const step of workspace.closeSteps || []) {
    if (stepDue(step, month, Number(workspace.fiscalYearStartMonth) || 1)) proposals.push({ recordId: step.id, title: step.title });
  }
  return { proposals, skipped: 0 };
}

export async function runDailyUtilityBillsWorkflow(db: Firestore = getDb(), options: { today?: string } = {}) {
  return runJob(db, 'utilityBills', options, utilityBills);
}
export async function runDailyBankMatchingWorkflow(db: Firestore = getDb(), options: { today?: string } = {}) {
  return runJob(db, 'bankMatching', options, bankMatching);
}
export async function runDailyReceiptWorkflow(db: Firestore = getDb(), options: { today?: string } = {}) {
  return runJob(db, 'receiptProcessing', options, receipts);
}
export async function runDailyMonthEndWorkflow(db: Firestore = getDb(), options: { today?: string } = {}) {
  return runJob(db, 'monthEndChecklist', options, monthEnd);
}
