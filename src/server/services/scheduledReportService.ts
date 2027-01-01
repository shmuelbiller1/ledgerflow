import { booksAtRest } from '../../lib/scheduledWork';
import { workspaceIn } from '../db/oneSaving';
import { requireLiveDb } from '../db/firestore';
import crypto from 'crypto';
import type { Firestore } from '../db/firestore';
import { computeBalanceSheet, computeProfitAndLoss } from '../reports/computeReports';
import { computePartyAging } from '../../lib/aging';
import { documentVoidDates } from '../reports/documentVoidDates';
import { loadAgingSettlements } from '../reports/agingSettlements';
import { formatMoney as formatCurrency, type MoneyDisplaySettings } from '../../lib/moneyFormat';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { addToDateISO, formatTzDate } from '../../lib/calendarDate';
import {
  isSendDue, lastFinishedPeriod, scheduleParts, scheduleProblem, SCHEDULED_REPORTS, type ReportPeriod, type ScheduledReport,
} from '../../lib/scheduledReports';
import { agingLabels, agingTable, balanceSheetTable, packTitle, profitAndLossTable, reportCsv, reportEmailHtml, yourBooks, type ReportTable } from '../../lib/scheduledReportEmail';
import { documentLanguage } from '../../lib/documentLanguage';
import type { Language } from '../../locales/config';
import type { ChartAccount, Customer, Invoice, Transaction } from '../../types';
import { isMailConfigured, sendMail } from './mailer';
import { logger } from '../utils/logger';
import { assertEmailAllowance } from './planLimitEnforcement';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';

import { BRAND_NAME } from '../../config/brand';
/**
 * Scheduled reports (K-28): the daily job emails each schedule's last finished week or month once;
 * "Send now" sends it straight away.
 * AUD-04: each period's sending is a delivery record (jobRuns/report_<workspace>_<schedule>_<period>) that a run
 * claims in a transaction before sending, with a 15-minute lease, so two runs at once never both send it. Each
 * address is recorded as delivered or failed; a failed address is tried again by a later run (after 1, 4, then 24
 * hours; given up after 4 attempts, logged), and an address already delivered is never sent again. A run that
 * stopped halfway (a crash) leaves the lease to run out; the next run sends only to the addresses not yet
 * delivered, with the provider's idempotency key so a send the provider had already accepted is not repeated.
 * The workspace's marker (scheduledReportsSent) is written once the period is finished.
 */
export class ScheduledReportError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function workspaceRows<T>(db: Firestore, collection: string, workspaceId: string, before?: string): Promise<T[]> {
  let q = db.collection(collection).where('workspaceId', '==', workspaceId);
  if (before) q = q.where('date', '<', before);
  return (await q.get()).docs.map(d => ({ ...(d.data() as T), id: d.id }));
}

/** Every report a schedule's email holds (one, or the three of a report pack, R-3). */
/** `baseCurrency`: the book's own — a scheduled report's money is kept in it, so there is no dollar default. */
export async function buildReports(db: Firestore, workspaceId: string, schedule: Pick<ScheduledReport, 'report'>, period: ReportPeriod, baseCurrency: string, language: Language = 'en'): Promise<Array<{ kind: string; table: ReportTable }>> {
  return Promise.all(scheduleParts(schedule.report).map(async kind => ({ kind, table: await buildReport(db, workspaceId, { report: kind }, period, baseCurrency, language) })));
}

/** The email a schedule sends for `period`: its subject, body and attachments (the same for a preview, R-3). */
export async function reportEmail(db: Firestore, workspace: { id: string; name?: string; currency?: string; moneyDisplay?: MoneyDisplaySettings }, schedule: Pick<ScheduledReport, 'report'>, period: ReportPeriod) {
  // the email's money cells and CSV scale are the book's: a workspace with no currency cannot be emailed as dollars
  const currency = bookCurrencyFrom(workspace);
  if (!currency) throw new ScheduledReportError(409, BOOK_CURRENCY_MISSING);
  // the addresses are often outside the app (a partner, the bank), so it is in the language the books' documents are in
  const language = documentLanguage((workspace as { branding?: { language?: unknown } }).branding);
  const parts = await buildReports(db, workspace.id, schedule, period, currency, language);
  const html = reportEmailHtml(parts.map(p => p.table), { language, workspaceName: workspace.name || yourBooks(language), currency, format: cents => formatCurrency(cents, currency, workspace.moneyDisplay) });
  const title = parts.length > 1 ? packTitle(period, language) : parts[0].table.title;
  // RP-02: the attachment is in the book's currency, so money cells use its minor-unit scale
  const attachments = parts.map(p => ({ filename: `${p.kind}-${period.endDate}.csv`, content: Buffer.from(`\uFEFF${reportCsv(p.table, currency)}`, 'utf8'), contentType: 'text/csv' }));
  return { subject: `${title} · ${workspace.name || `${BRAND_NAME}`}`, html, attachments };
}

export async function buildReport(db: Firestore, workspaceId: string, schedule: { report: Exclude<ScheduledReport['report'], 'report-pack'> }, period: ReportPeriod, baseCurrency: string, language: Language = 'en'): Promise<ReportTable> {
  const dayAfter = addToDateISO(period.endDate, { days: 1 });
  if (schedule.report === 'receivables-aging') {
    const [customers, invoices, settlements, voidDates] = await Promise.all([
      workspaceRows<Customer>(db, 'customers', workspaceId),
      workspaceRows<Invoice>(db, 'invoices', workspaceId, dayAfter),
      // RP-01: the snapshot is reconstructed from dated settlement events (the payment ledger, plus
      // payments recorded before it), not from the documents' current state: a payment made after the
      // report date, or a later void, must not change the historic aging (the aging applies the cutoff)
      loadAgingSettlements(db, workspaceId, 'invoice', baseCurrency),
      // a void counts from the date its reversal was posted, not before
      documentVoidDates(db, workspaceId, 'invoice'),
    ]);
    return agingTable(computePartyAging(customers, invoices, 'customer', period.endDate, baseCurrency, settlements, voidDates), agingLabels(language), period, language);
  }
  const [accounts, entries] = await Promise.all([
    workspaceRows<ChartAccount>(db, 'chartAccounts', workspaceId),
    workspaceRows<Transaction>(db, 'transactions', workspaceId, dayAfter),
  ]);
  if (schedule.report === 'profit-and-loss') return profitAndLossTable(computeProfitAndLoss(accounts, entries, period.startDate, period.endDate, baseCurrency), period, language);
  return balanceSheetTable(computeBalanceSheet(accounts, entries, period.endDate, undefined, baseCurrency), accounts, period, language);
}

export interface ReportSendResult { sent: number; failed: string[]; delivered: string[]; errors: Record<string, string> }

/**
 * R4: a report may still go to an external address (a partner or the bank), but an address that belongs to
 * a LedgerFlow account that is not a current workspace member is not a recipient. This blocks a removed
 * member's old address even if a schedule still names it.
 */
export async function deliverableReportRecipients(db: Firestore, workspaceId: string, recipients: string[], workspace?: Record<string, unknown> | null): Promise<string[]> {
  const ws = workspace ?? ((await db.collection('workspaces').doc(workspaceId).get()).data() as Record<string, unknown> | undefined) ?? {};
  const members = new Set(workspaceMemberIds(ws));
  const memberEmails = new Set<string>();
  for (const uid of members) {
    const profile = (await db.collection('users').doc(uid).get()).data();
    const email = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : '';
    if (email) memberEmails.add(email);
  }
  const kept: string[] = [];
  for (const to of recipients) {
    const trimmed = typeof to === 'string' ? to.trim() : '';
    const normalized = trimmed.toLowerCase();
    if (!normalized) continue;
    if (memberEmails.has(normalized)) { kept.push(to); continue; }
    let belongsToNonMember = false;
    const variants = [...new Set([normalized, trimmed])];
    for (const email of variants) {
      const match = await db.collection('users').where('email', '==', email).limit(1).get();
      for (const doc of match.docs) {
        const uid = typeof doc.data()?.uid === 'string' ? String(doc.data()!.uid) : doc.id;
        if (!members.has(uid)) belongsToNonMember = true;
      }
      if (belongsToNonMember) break;
    }
    if (!belongsToNonMember) kept.push(to);
  }
  return kept;
}

export async function sendReport(db: Firestore, workspace: { id: string; name?: string; currency?: string; moneyDisplay?: MoneyDisplaySettings }, schedule: ScheduledReport, period: ReportPeriod,
  options: { skip?: Set<string>; idempotencyPrefix?: string } = {}): Promise<ReportSendResult> {
  requireLiveDb(db, 'Send a report');
  const { subject, html, attachments } = await reportEmail(db, workspace, schedule, period);
  const wsData = ((await db.collection('workspaces').doc(workspace.id).get()).data() || workspace) as Record<string, unknown>;
  const recipients = await deliverableReportRecipients(db, workspace.id, schedule.recipients, wsData);
  const delivered: string[] = [];
  const failed: string[] = [];
  const errors: Record<string, string> = {};
  for (const to of recipients) {
    if (options.skip?.has(to)) continue;
    try {
      await assertEmailAllowance(db, workspace.id, wsData);
      const result = await sendMail({ to, subject, html, attachments, ...(options.idempotencyPrefix ? { idempotencyKey: `${options.idempotencyPrefix}_${to}` } : {}) });
      const eventRef = db.collection('emailEvents').doc();
      await eventRef.set({
        id: eventRef.id, workspaceId: workspace.id, event: 'sent', kind: 'scheduled_report',
        scheduleId: schedule.id, report: schedule.report, periodKey: period.key,
        recipient: to.toLowerCase(), provider: result.provider, messageId: result.messageId || null,
        timestamp: new Date().toISOString(),
      });
      delivered.push(to);
    } catch (err) {
      failed.push(to);
      errors[to] = err instanceof Error ? err.message : String(err);
      logger.warn('scheduled report not sent', { workspaceId: workspace.id, scheduleId: schedule.id, error: errors[to] });
    }
  }
  return { sent: delivered.length, failed, delivered, errors };
}

/** How long a claimed sending is left to the run that claimed it before another run may take it over. */
export const DELIVERY_LEASE_MS = 15 * 60 * 1000;
/** Hours to wait before trying failed addresses again, by attempt; after the last, the period is given up. */
export const RETRY_AFTER_HOURS = [1, 4, 24];
const MAX_ATTEMPTS = RETRY_AFTER_HOURS.length + 1;

interface DeliveryRecord {
  kind: 'scheduled-report'; workspaceId: string; scheduleId: string; periodKey: string;
  status: 'sending' | 'sent' | 'failed' | 'gave-up';
  claimId: string; claimedAt: string; attempts: number; nextAttemptAt?: string; finishedAt?: string;
  recipients: Record<string, { status: 'delivered' | 'failed'; at: string; error?: string }>;
}

const deliveryRef = (db: Firestore, workspaceId: string, scheduleId: string, periodKey: string) =>
  db.collection('jobRuns').doc(`report_${workspaceId}_${scheduleId}_${periodKey}`);

/** Claim one period's sending, or null when it is sent, given up, being sent by another run, or not due again yet. */
export async function claimDelivery(db: Firestore, workspaceId: string, scheduleId: string, periodKey: string, now: Date): Promise<{ claimId: string; attempt: number; delivered: Set<string> } | null> {
  const ref = deliveryRef(db, workspaceId, scheduleId, periodKey);
  return db.runTransaction(async t => {
    const ws = await workspaceIn(db, t, workspaceId) as { scheduledReportsSent?: Record<string, string> } | undefined;
    if (!ws || ws.scheduledReportsSent?.[scheduleId] === periodKey) return null;
    const prev = (await t.get(ref)).data() as DeliveryRecord | undefined;
    if (prev?.status === 'sent' || prev?.status === 'gave-up') return null;
    if (prev?.status === 'sending' && Date.parse(prev.claimedAt) + DELIVERY_LEASE_MS > now.getTime()) return null;
    if (prev?.status === 'failed' && prev.nextAttemptAt && Date.parse(prev.nextAttemptAt) > now.getTime()) return null;
    const claimId = crypto.randomUUID();
    const attempt = (prev?.attempts || 0) + 1;
    t.set(ref, { kind: 'scheduled-report', workspaceId, scheduleId, periodKey, recipients: prev?.recipients || {}, status: 'sending', claimId, claimedAt: now.toISOString(), attempts: attempt });
    return { claimId, attempt, delivered: new Set(Object.entries(prev?.recipients || {}).filter(([, r]) => r.status === 'delivered').map(([to]) => to)) };
  });
}

/** Record what this run delivered; the period is finished (and the workspace marked) when every address has it. */
export async function finishDelivery(db: Firestore, input: { workspaceId: string; scheduleId: string; periodKey: string; claimId: string; attempt: number; recipients: string[]; result: Pick<ReportSendResult, 'delivered' | 'errors'>; now: Date }) {
  const ref = deliveryRef(db, input.workspaceId, input.scheduleId, input.periodKey);
  return db.runTransaction(async t => {
    const prev = (await t.get(ref)).data() as DeliveryRecord | undefined;
    // the lease ran out and another run took the sending over: it records its own outcome
    if (!prev || prev.claimId !== input.claimId) return { status: 'taken-over' as const };
    const at = input.now.toISOString();
    const recipients = { ...prev.recipients };
    for (const to of input.result.delivered) recipients[to] = { status: 'delivered', at };
    for (const [to, error] of Object.entries(input.result.errors)) recipients[to] = { status: 'failed', at, error: error.slice(0, 500) };
    const done = input.recipients.every(to => recipients[to]?.status === 'delivered');
    const gaveUp = !done && input.attempt >= MAX_ATTEMPTS;
    const status: DeliveryRecord['status'] = done ? 'sent' : gaveUp ? 'gave-up' : 'failed';
    t.set(ref, {
      ...prev, recipients, status,
      ...(done || gaveUp ? { finishedAt: at } : { nextAttemptAt: new Date(input.now.getTime() + RETRY_AFTER_HOURS[input.attempt - 1] * 3_600_000).toISOString() }),
    });
    if (done || gaveUp) t.update(db.collection('workspaces').doc(input.workspaceId), { [`scheduledReportsSent.${input.scheduleId}`]: input.periodKey });
    return { status };
  });
}

function periodFromKey(key: string): ReportPeriod | undefined {
  if (/^M:\d{4}-\d{2}$/.test(key)) {
    const month = key.slice(2); const startDate = `${month}-01`; const endDate = addToDateISO(addToDateISO(startDate, { months: 1 }), { days: -1 });
    return { key, startDate, endDate, label: month };
  }
  if (/^W:\d{4}-\d{2}-\d{2}$/.test(key)) {
    const startDate = key.slice(2); const endDate = addToDateISO(startDate, { days: 6 });
    return { key, startDate, endDate, label: `${startDate} – ${endDate}` };
  }
  return undefined;
}

const today = (ws: Record<string, unknown>, now: Date) => formatTzDate(now, typeof ws.timezone === 'string' ? ws.timezone : 'UTC');

/** "Send now" (owners and accountants): the last finished period, without changing what the schedule has sent. */
export async function sendScheduleNow(db: Firestore, input: { workspaceId: string; scheduleId: string; now?: Date }) {
  requireLiveDb(db, 'Send a scheduled report');
  if (!isMailConfigured()) throw new ScheduledReportError(503, 'Email sending is not set up yet, so nothing can be sent');
  const snap = await db.collection('workspaces').doc(input.workspaceId).get();
  const ws = snap.data() as (Record<string, unknown> & { scheduledReports?: ScheduledReport[] }) | undefined;
  const schedule = ws?.scheduledReports?.find(s => s.id === input.scheduleId);
  if (!ws || !schedule) throw new ScheduledReportError(404, 'That schedule is not in this workspace');
  const problem = scheduleProblem(schedule);
  if (problem) throw new ScheduledReportError(400, problem);
  const period = lastFinishedPeriod(schedule.frequency, today(ws, input.now || new Date()));
  return { period, ...(await sendReport(db, { id: input.workspaceId, name: ws.name as string, currency: ws.currency as string, moneyDisplay: ws.moneyDisplay as MoneyDisplaySettings | undefined }, schedule, period)) };
}

/** R-3: what a schedule would send for its last finished period, without sending it (a preview before saving). */
export async function previewSchedule(db: Firestore, input: { workspaceId: string; report: unknown; frequency: unknown; now?: Date }) {
  if (typeof input.report !== 'string' || !Object.hasOwn(SCHEDULED_REPORTS, input.report)) throw new ScheduledReportError(400, 'Choose a report');
  if (input.frequency !== 'weekly' && input.frequency !== 'monthly') throw new ScheduledReportError(400, 'Choose weekly or monthly');
  const ws = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!ws) throw new ScheduledReportError(404, 'Workspace not found');
  const period = lastFinishedPeriod(input.frequency, today(ws, input.now || new Date()));
  const email = await reportEmail(db, { id: input.workspaceId, name: ws.name as string, currency: ws.currency as string, moneyDisplay: ws.moneyDisplay as MoneyDisplaySettings | undefined }, { report: input.report as ScheduledReport['report'] }, period);
  return { period, subject: email.subject, html: email.html, attachments: email.attachments.map(a => a.filename) };
}

/** The daily run: every workspace's schedules whose last finished period has not been delivered to every address yet. */
export async function runScheduledReports(db: Firestore, now = new Date()) {
  requireLiveDb(db, 'Scheduled report job');
  let reports = 0;
  let emails = 0;
  if (!isMailConfigured()) return { reports, emails };
  const workspaces = await db.collection('workspaces').get();
  for (const wsDoc of workspaces.docs) {
    if (booksAtRest(wsDoc.data())) continue;
    const done = await runWorkspaceSchedules(db, wsDoc.id, wsDoc.data() as Record<string, unknown>, now);
    reports += done.reports;
    emails += done.emails;
  }
  return { reports, emails };
}

/** One workspace's part of the daily run. */
export async function runWorkspaceSchedules(db: Firestore, workspaceId: string, ws: Record<string, unknown> & { scheduledReports?: ScheduledReport[]; scheduledReportsSent?: Record<string, string> }, now = new Date()) {
  requireLiveDb(db, 'Workspace report job');
  let reports = 0;
  let emails = 0;
  const schedules = Array.isArray(ws.scheduledReports) ? ws.scheduledReports : [];
  for (const schedule of schedules) {
    if (!schedule?.id || scheduleProblem(schedule)) continue;
    const day = today(ws, now);
    const currentPeriod = lastFinishedPeriod(schedule.frequency, day);
    // Retry a failed or abandoned delivery even after its send window and reporting period have
    // passed. The immutable period key on the delivery record is authoritative for its contents.
    const pendingRows = await db.collection('jobRuns').where('workspaceId', '==', workspaceId).where('scheduleId', '==', schedule.id).get();
    const pending = pendingRows.docs.map(d => d.data() as DeliveryRecord).filter(r =>
      r.kind === 'scheduled-report' && r.periodKey && (r.status === 'failed' || r.status === 'sending') && r.attempts < MAX_ATTEMPTS,
    ).sort((a, b) => a.periodKey.localeCompare(b.periodKey))[0];
    const periods: ReportPeriod[] = [];
    if (isSendDue(schedule, day) && ws.scheduledReportsSent?.[schedule.id] !== currentPeriod.key) periods.push(currentPeriod);
    const retryPeriod = pending?.periodKey ? periodFromKey(pending.periodKey) : undefined;
    if (retryPeriod && !periods.some(p => p.key === retryPeriod.key)) periods.push(retryPeriod);
    const recipients = await deliverableReportRecipients(db, workspaceId, schedule.recipients, ws);
    const deliverySchedule = { ...schedule, recipients };
    for (const period of periods) {
    if (ws.scheduledReportsSent?.[schedule.id] === period.key) continue;
    const claim = await claimDelivery(db, workspaceId, schedule.id, period.key, now);
    if (!claim) continue;
    let result: Pick<ReportSendResult, 'delivered' | 'errors'>;
    try {
      result = await sendReport(db, { id: workspaceId, name: ws.name as string, currency: ws.currency as string, moneyDisplay: ws.moneyDisplay as MoneyDisplaySettings | undefined }, deliverySchedule, period,
        { skip: claim.delivered, idempotencyPrefix: `report_${workspaceId}_${schedule.id}_${period.key}` });
    } catch (err) {
      // the report itself could not be made: every address not yet delivered counts as failed, tried again later
      const error = err instanceof Error ? err.message : String(err);
      result = { delivered: [], errors: Object.fromEntries(recipients.filter(to => !claim.delivered.has(to)).map(to => [to, error])) };
      logger.warn('scheduled report failed', { workspaceId, scheduleId: schedule.id, report: SCHEDULED_REPORTS[schedule.report], error });
    }
    const outcome = await finishDelivery(db, { workspaceId, scheduleId: schedule.id, periodKey: period.key, claimId: claim.claimId, attempt: claim.attempt, recipients, result, now });
    if (outcome.status === 'gave-up') logger.error('scheduled report given up', { workspaceId, scheduleId: schedule.id, period: period.key, failed: Object.keys(result.errors) });
    reports++;
    emails += result.delivered.length;
    }
  }
  return { reports, emails };
}

export async function runDailyScheduledReports() {
  const { getDb } = await import('../db/firestore');
  return runScheduledReports(getDb());
}
