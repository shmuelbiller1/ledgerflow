/**
 * Section F scheduled workflows (#1470 F07/H08): utility bills, bank line matching, receipt
 * processing and the month-end checklist.
 *
 * Every workflow is read-only and opt-in per workspace (`scheduledWorkflows.<key>.enabled`).
 * A run proposes items for a person and delivers one in-app `workflow.ready` notice per recipient.
 * Nothing is posted, paid, filed or emailed.
 */
import { createHash } from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { getDb } from '../db/firestore';
import { NOTIFICATION_TYPES, notificationRecipients as nr, type NotificationPrefs } from '../../lib/notifications';
import { calculateAmountDue } from '../../lib/documentMath';
import { scheduledWorkOn, type ScheduledWork, type ScheduledWorkflows } from '../../lib/scheduledWork';
import { notificationId } from './notificationService';

export type WorkflowKey = Exclude<ScheduledWork, 'prepareBills'>;

interface Proposal { recordId: string; title: string }
interface WorkspaceRow {
  id: string; currency?: string; uid?: string; members?: unknown; roles?: unknown; admins?: unknown;
  lockDate?: string | null; lockedUntilDate?: string; fiscalYearStartMonth?: number;
  closeSteps?: Array<{ id: string; title: string; frequency?: string }>;
  scheduledWorkflows?: ScheduledWorkflows; deletedAt?: unknown;
}
interface DocRow { id: string; status?: string; amountCents?: number; amountPaidCents?: number; depositCents?: number; currency?: string }
interface BillRow extends DocRow { vendorName?: string; category?: string; description?: string; isUtility?: boolean; dueDate?: string }
interface LineRow extends DocRow { date?: string; description?: string; matchedTransactionId?: string; accountId?: string }
interface AccountRow { id: string; currency?: string }
type Plan = { proposals: Proposal[]; skipped: number; truncated?: boolean };

const LABELS: Record<WorkflowKey, string> = {
  utilityBills: 'Utility bills to review', bankMatching: 'Bank lines to match',
  receiptProcessing: 'Receipts to process', monthEndChecklist: 'Month-end checklist',
};
const UTILITY = /\b(utility|utilities|electric(?:ity)?|water|gas|sewer|internet|broadband|phone|telecom|heating|cooling)\b/i;
const CAP = 2000;
const ymd = (value: Date) => value.toISOString().slice(0, 10);
const addDays = (date: string, days: number) => ymd(new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000));
const openStatus = `lower(coalesce(data->>'status','')) not in ('draft','void','cancelled','rejected','paid')`;
const normCurrency = (value: unknown) => String(value || '').trim().toUpperCase();

function isUtilityBill(bill: BillRow): boolean {
  return typeof bill.isUtility === 'boolean' ? bill.isUtility : UTILITY.test(`${bill.vendorName || ''} ${bill.category || ''} ${bill.description || ''}`);
}

function openDocuments(rows: DocRow[]): Array<DocRow & { outstandingCents: number }> {
  return rows
    .filter(row => !['draft', 'void', 'cancelled', 'rejected', 'paid'].includes(String(row.status || '').toLowerCase()))
    .map(row => ({ ...row, outstandingCents: Math.trunc(calculateAmountDue(row)) }))
    .filter(row => row.outstandingCents > 0);
}

/** Read open rows in SQL order, so the cap never hides an open item behind paid rows. */
async function sqlRows<T>(db: Firestore, table: string, workspaceId: string, where: string, extra: unknown[] = []): Promise<{ rows: T[]; capped: boolean }> {
  const found = await db.readRows<{ id: string; data?: Record<string, unknown> }>(
    `select id, data from ${db.tableSource(table)} where workspace_id = $1 ${where} order by id asc limit $2`,
    [workspaceId, CAP, ...extra],
  );
  return { rows: found.map(row => ({ ...(row.data || {}), id: String(row.id) } as T)), capped: found.length >= CAP };
}

async function deliver(db: Firestore, workspace: WorkspaceRow, key: WorkflowKey, proposals: Proposal[], truncated: boolean): Promise<number> {
  const kind = 'workflow.ready' as const;
  const eligible = nr(workspace, kind, new Map());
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
  const capNote = truncated ? ` Only the first ${CAP} open items were checked; more may exist.` : '';
  const prose = `${label} found ${proposals.length}: ${titles}${proposals.length > 5 ? '; …' : ''}. Nothing was posted, paid, filed or emailed.`;
  const message = `${prose.slice(0, 400 - capNote.length)}${capNote}`;
  const digest = createHash('sha256').update(`${key}\n${proposals.map(row => row.recordId).sort((a, b) => a.localeCompare(b)).join('\n')}`).digest('hex').slice(0, 16);
  const eventKey = `${key}:${digest}`;
  let sent = 0;
  for (const uid of nr(workspace, kind, prefs)) {
    try {
      await db.collection('notifications').doc(notificationId(workspace.id, eventKey, uid)).create({
        workspaceId: workspace.id, uid, kind, title, message, linkTab: NOTIFICATION_TYPES[kind].tab,
        eventKey, read: false, createdAt: new Date().toISOString(),
      });
      sent++;
    } catch (error) {
      if ((error as { code?: number }).code !== 6) throw error;
    }
  }
  return sent;
}

type Collector = (db: Firestore, workspace: WorkspaceRow, today: string) => Promise<Plan>;
async function runJob(db: Firestore, key: WorkflowKey, options: { today?: string }, collect: Collector) {
  const today = options.today || ymd(new Date());
  const workspaces = await db.collection('workspaces').get();
  let checked = 0, proposals = 0, skipped = 0, notified = 0, errors = 0, truncated = 0;
  for (const doc of workspaces.docs) {
    const workspace = { ...(doc.data() as Record<string, unknown>), id: doc.id } as WorkspaceRow;
    if (workspace.deletedAt || !scheduledWorkOn(workspace, key)) continue;
    checked++;
    try {
      const plan = await collect(db, workspace, today);
      proposals += plan.proposals.length;
      skipped += plan.skipped;
      if (plan.truncated) truncated++;
      if (plan.proposals.length) notified += await deliver(db, workspace, key, plan.proposals, plan.truncated === true);
    } catch (error) {
      errors++;
      console.error(`[scheduledWorkflows] ${key} failed for workspace ${workspace.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { workspaces: checked, proposals, skipped, notified, errors, truncated };
}

async function utilityBills(db: Firestore, workspace: WorkspaceRow, today: string) {
  const endDate = addDays(today, 7);
  const { rows: bills, capped } = await sqlRows<BillRow>(db, 'bills', workspace.id,
    `and lower(coalesce(data->>'status','draft')) not in ('paid','void','cancelled','deleted') and nullif(data->>'dueDate','') is not null and (data->>'dueDate') <= $3`,
    [endDate]);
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
  return { proposals, skipped, truncated: capped };
}

async function bankMatching(db: Firestore, workspace: WorkspaceRow, _today: string) {
  const [lineRead, invoiceRead, billRead] = await Promise.all([
    sqlRows<LineRow>(db, 'bankLines', workspace.id,
      `and coalesce(data->>'status','pending') = 'pending' and coalesce(data->>'matchedTransactionId','') = ''`),
    sqlRows<DocRow>(db, 'invoices', workspace.id, `and ${openStatus}`),
    sqlRows<DocRow>(db, 'bills', workspace.id, `and ${openStatus}`),
  ]);
  const lines = lineRead.rows, openInvoices = openDocuments(invoiceRead.rows), openBills = openDocuments(billRead.rows);
  // A line without its own currency uses the currency of its chart account.
  const accountCurrencies = new Map<string, string>();
  if (lines.some(line => !normCurrency(line.currency))) {
    for (const account of (await sqlRows<AccountRow>(db, 'chartAccounts', workspace.id, '')).rows) {
      if (account.currency) accountCurrencies.set(account.id, String(account.currency));
    }
  }
  const proposals: Proposal[] = [];
  let skipped = 0;
  for (const line of lines) {
    const amount = Math.trunc(Number(line.amountCents) || 0);
    if (String(line.status || 'pending') !== 'pending' || line.matchedTransactionId || !amount) { skipped++; continue; }
    const currency = normCurrency(line.currency) || normCurrency(accountCurrencies.get(String(line.accountId || '')));
    if (!currency) { skipped++; continue; }
    const wanted = Math.abs(amount);
    const candidates = (amount > 0 ? openInvoices : openBills).filter(row => row.outstandingCents === wanted && normCurrency(row.currency) === currency);
    if (!candidates.length) { skipped++; continue; }
    proposals.push({ recordId: line.id, title: `Bank line ${line.date || ''} ${line.description || line.id}`.trim() });
  }
  proposals.sort((a, b) => a.recordId.localeCompare(b.recordId));
  return { proposals, skipped, truncated: lineRead.capped || invoiceRead.capped || billRead.capped };
}

async function receipts(db: Firestore, workspace: WorkspaceRow, _today: string) {
  const found = await db.readRows<{ id: string; name: string | null }>(
    `select id, data->>'name' as "name" from ${db.tableSource('documents')}
      where workspace_id = $1 and nullif(data->>'fileUrl', '') is not null
        and (nullif(data->>'linkedCollection', '') is null or nullif(data->>'linkedId', '') is null)
      order by id asc limit $2`,
    [workspace.id, CAP],
  );
  return { proposals: found.map(row => ({ recordId: row.id, title: row.name || `Receipt ${row.id}` })), skipped: 0, truncated: found.length >= CAP };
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
  if (String(workspace.lockDate || workspace.lockedUntilDate || '') >= lastDay) return { proposals: [], skipped: 1, truncated: false };
  const proposals: Proposal[] = [{ recordId: `${workspace.id}:${month}`, title: `Close ${month}` }];
  for (const step of workspace.closeSteps || []) {
    if (stepDue(step, month, Number(workspace.fiscalYearStartMonth) || 1)) proposals.push({ recordId: step.id, title: step.title });
  }
  return { proposals, skipped: 0, truncated: false };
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
