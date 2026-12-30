/**
 * F-19: the server side of the real year-end close and its reopen.
 *
 * Every closing entry is posted through the same ledger door as every other entry:
 * `TransactionValidator.validateAndPrepare` followed by `ledgerCreate`. The period lock is opened
 * only for the entry's own closing date on the validation copy, because the year's periods must
 * already be closed before the close is allowed. Everything else (accounts, labels, double entry,
 * F-16 per-company balance) runs unchanged.
 */
import type { ChartAccount, DimensionNode, Transaction } from '../../../types';
import type { DocumentData, Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { booksCurrency } from '../../../lib/bookCurrency';
import { formatMoney } from '../../../lib/moneyFormat';
import { addDaysYMD, formatTzDate } from '../../../lib/calendarDate';
import { monthEnd, workspaceRole, worldAxisIdOf, worldValuesOfEntry, isLockOf, worldLockOf, type PeriodLockSettings } from '../../../lib/periodLock';
import { isLockOf as sameCompany } from '../../../lib/periodLock';
import { labelValueNodes } from '../../../lib/dimensionUtils';
import { lineAmount } from '../../../lib/txFilters';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { ledgerCreate } from '../../../server/services/ledgerDoor';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { draftsStuckBy, PeriodCloseError } from '../../../server/services/periodCloseService';
import { namesOfLock, worldCode, worldNodes } from '../../../server/services/lockedCompanyNames';
import {
  activeYearEndClosings,
  buildYearEndClosingPlans,
  closingYearLabel,
  companyBalanceDifferences,
  companyNamesFor,
  isYearEndClosingEntry,
  isYearEndReversalEntry,
  monthsInYear,
  openValidationWorkspace,
  retainedEarningsAccountFor,
  reversalLinesFor,
  yearEndCloseStatus,
  yearStartFor,
  type CompanyClosingScope,
  type YearEndClosingPlan,
} from '../domain/yearEndClose';

export const YEAR_END_CLOSINGS = 'periodClosings';
const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export interface YearEndCloseActor {
  workspaceId: string;
  uid: string;
  email?: string;
  admin?: boolean;
}

export interface CloseYearEndInput {
  closingDate: string;
  /** Close this company only; empty closes the whole books. */
  company?: string;
}

export interface ReopenYearEndInput {
  closingDate: string;
  company?: string;
  reason: string;
}

export interface YearEndClosingResult {
  id: string;
  company: string | null;
  companyName?: string;
  entryId: string;
  netIncomeCents: number;
  version: number;
  closedAt: string;
  closedBy: string;
  retainedEarningsAccountId: string;
  retainedEarningsAccountName: string;
  lineCount: number;
}

export interface CloseYearEndResult {
  workspaceId: string;
  yearStart: string;
  closingDate: string;
  year: string;
  currency: string;
  company: string | null;
  companyName?: string;
  netIncomeCents: number;
  retainedEarningsAccountId: string;
  retainedEarningsAccountName: string;
  entries: Transaction[];
  closings: YearEndClosingResult[];
  closedAt: string;
  message: string;
}

export interface ReopenedYearEndResult {
  closingRecordId: string;
  company: string | null;
  companyName?: string;
  closingEntryId: string;
  reversalEntryId: string;
  netIncomeCents: number;
  reason: string;
}

export interface ReopenYearEndResult {
  workspaceId: string;
  closingDate: string;
  year: string;
  currency: string;
  reopened: ReopenedYearEndResult[];
  entries: Transaction[];
  message: string;
}

interface ClosingDoc {
  id: string;
  data: DocumentData;
}

interface PreparedClose {
  ws: DocumentData & PeriodLockSettings;
  axis: string | null;
  nodes: DimensionNode[];
  accounts: ChartAccount[];
  accountsMap: Map<string, ChartAccount>;
  yearStart: string;
  closingDate: string;
  year: string;
  currency: string;
  target: CompanyClosingScope | null;
  companyName?: string;
  plans: YearEndClosingPlan[];
  retained: ChartAccount;
  companyBalanceRefusal?: { company: string | null; companyName?: string; differenceCents: number };
  closings: ClosingDoc[];
  duplicate?: ClosingDoc;
}

const dayOf = (value: unknown) => String(value || '').slice(0, 10);
const isRealDate = (date: string) => {
  if (!ISO_DATE.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

function checkDate(date: string): string {
  if (!isRealDate(date)) throw new PeriodCloseError(400, 'Closing date must be a real calendar date');
  return date;
}

function checkCompanyInput(company: unknown): string | undefined {
  if (company === undefined || company === null || company === '') return undefined;
  if (typeof company !== 'string' || !company.trim() || company.trim().length > 120) {
    throw new PeriodCloseError(400, 'Choose one company (at most 120 characters) or leave it empty to close the whole books');
  }
  return company.trim();
}

async function inTransaction<T>(db: Firestore, tx: DbTransaction | undefined, work: (t: DbTransaction) => Promise<T>): Promise<T> {
  return tx ? work(tx) : db.runTransaction(work);
}

function periodRef(db: Firestore, workspaceId: string, month: string) {
  return db.collection('periods').doc(`${workspaceId}_${month}`);
}

async function readClosingDocs(db: Firestore, t: DbTransaction, workspaceId: string): Promise<ClosingDoc[]> {
  try {
    const snap = await t.get(db.collection(YEAR_END_CLOSINGS).where('workspaceId', '==', workspaceId));
    return snap.docs.map(doc => ({ id: doc.id, data: doc.data() as DocumentData }));
  } catch {
    // the migration may not be applied in an old development database; a close still posts
    return [];
  }
}

function closingRecordId(workspaceId: string, yearEnd: string, company: string | null, version: number): string {
  const key = (company || 'books').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
  return `${workspaceId}_yearend_${yearEnd}_${key}_v${version}`;
}

function matchesRecordCompany(recordCompany: unknown, target: CompanyClosingScope | null): boolean {
  if (!target) return true;
  const said = typeof recordCompany === 'string' ? recordCompany : '';
  return said === target.key || sameCompany(target.key, { names: target.names || [] }, said);
}

function companyLabel(target: CompanyClosingScope | null, companyName?: string): string {
  if (!target) return '';
  return ` for ${companyName || target.name || target.key}`;
}

/** Resolve a company name/code to the book's canonical company value, refusing unknown/ambiguous names. */
function resolveCompany(
  written: string,
  axis: string | null,
  nodes: readonly DimensionNode[],
  ws: PeriodLockSettings,
): { target: CompanyClosingScope; name: string } {
  if (!axis) throw new PeriodCloseError(400, 'This workspace has no company label; close the whole books instead.');
  const found = labelValueNodes(written, axis, nodes);
  if (found.byName.length > 1) throw new PeriodCloseError(400, `More than one company is called ${written}. Choose it by its code.`);
  const node = found.byId || found.byName[0];
  const lockCode = worldLockOf(ws.worldPeriodLocks, written)?.[0];
  if (nodes.length > 0 && !node && !lockCode) throw new PeriodCloseError(400, `Company ${written} was not found in these books.`);
  const key = node?.id || lockCode || worldCode(written, axis, nodes, ws.worldPeriodLocks) || written;
  const names = [...new Set([written, ...companyNamesFor(key, axis, nodes, ws.worldPeriodLocks), ...(worldLockOf(ws.worldPeriodLocks, key)?.[1]?.names || [])])]
    .filter(name => name && name !== key);
  return { target: { key, name: node?.description || key, names }, name: node?.description || key };
}

function closeBlockedMessage(year: string, suffix: string, blockers: string[]): string {
  return `Cannot close the year ${year}${suffix}: ${blockers.join(' ')}`;
}

async function prepareClose(
  db: Firestore,
  t: DbTransaction,
  actor: YearEndCloseActor,
  input: CloseYearEndInput,
): Promise<PreparedClose> {
  const closingDate = checkDate(String(input.closingDate || ''));
  const writtenCompany = checkCompanyInput(input.company);
  const wsRef = db.collection('workspaces').doc(actor.workspaceId);
  const ws = (await t.get(wsRef)).data() as (DocumentData & PeriodLockSettings) | undefined;
  if (!ws) throw new PeriodCloseError(404, 'Workspace not found');
  const role = workspaceRole(ws, actor.uid);
  if (role !== 'owner' && !actor.admin) throw new PeriodCloseError(403, 'Only the owner can close a year');
  const today = formatTzDate(new Date(), typeof ws.timezone === 'string' ? ws.timezone : 'UTC');
  if (closingDate > today) {
    throw new PeriodCloseError(400, `Cannot close future accounting period. Closing date (${closingDate}) is ahead of current date (${today}).`);
  }
  const yearStart = yearStartFor(closingDate);
  const year = closingYearLabel(closingDate);
  const currency = booksCurrency(ws as unknown as Parameters<typeof booksCurrency>[0]);
  const axis = worldAxisIdOf(ws);
  const nodes = axis ? await worldNodes(db, t, actor.workspaceId, axis) : [];

  let target: CompanyClosingScope | null = null;
  let companyName: string | undefined;
  if (writtenCompany) {
    const resolved = resolveCompany(writtenCompany, axis, nodes, ws);
    target = resolved.target;
    companyName = resolved.name;
  }
  const suffix = companyLabel(target, companyName);

  const closings = await readClosingDocs(db, t, actor.workspaceId);
  const yearClosings = closings.filter(c => c.data.kind === 'yearEndClose' && dayOf(c.data.yearEnd) === closingDate);
  const closedRecords = yearClosings.filter(c => c.data.status === 'closed');
  const duplicate = target
    ? closedRecords.find(c => matchesRecordCompany(c.data.company, target))
    : (closedRecords[0] || null);
  if (duplicate) {
    const when = dayOf(duplicate.data.closedAt) || dayOf(duplicate.data.yearEnd);
    const by = typeof duplicate.data.closedBy === 'string' && duplicate.data.closedBy ? ` by ${duplicate.data.closedBy}` : '';
    const which = !target && duplicate.data.company ? ` for ${duplicate.data.companyName || duplicate.data.company}` : '';
    throw new PeriodCloseError(409, `Cannot close the year ${year}${suffix || which}: it was already closed on ${when}${by}. Reopen it first.`);
  }

  const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', actor.workspaceId)))
    .docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id } as ChartAccount));
  const tasks = (await t.get(db.collection('transactions').where('workspaceId', '==', actor.workspaceId)
    .where('date', '>=', yearStart).where('date', '<', addDaysYMD(closingDate, 1))))
    .docs.map(d => ({ ...(d.data() as Transaction), id: d.id } as Transaction));
  const months = monthsInYear(yearStart, closingDate);
  const periodDocs = new Map<string, DocumentData>();
  for (const month of months) {
    const snap = await t.get(periodRef(db, actor.workspaceId, month));
    const data = snap.data() as DocumentData | undefined;
    if (data) periodDocs.set(month, data);
  }

  // 4. Retained Earnings must already exist: never create it silently.
  const retained = retainedEarningsAccountFor(accounts, (ws.defaultAccountMappings || {}) as Record<string, string | undefined>);
  if (!retained) {
    throw new PeriodCloseError(409, `Cannot close the year ${year}${suffix}: no Retained Earnings account is set in these books. Pick a Retained Earnings account in Settings > Defaults first.`);
  }

  // 3a. Every period of the year must be closed first (the safe default).
  const locks = ws.worldPeriodLocks;
  const monthClosed = (month: string): boolean => {
    const end = monthEnd(month);
    const period = periodDocs.get(month);
    const periodHardClosed = Boolean(period && period.status === 'closed' && period.closeMode !== 'soft');
    if (target) {
      if (sameCompany(target.key, { names: target.names || [] }, String(period?.world || ''))) return periodHardClosed;
      const own = worldLockOf(locks, target.key)?.[1];
      if (own?.lockDate && own.lockDate >= end) return true;
      if (ws.lockDate && ws.lockDate >= end) return true;
      return periodHardClosed;
    }
    if (ws.lockDate && ws.lockDate >= end) return true;
    if (periodHardClosed) return true;
    if (axis && nodes.length > 0) {
      return nodes.every(node => {
        const own = worldLockOf(locks, node.id)?.[1];
        return Boolean(own?.lockDate && own.lockDate >= end);
      });
    }
    return false;
  };
  const openMonths = months.filter(month => !monthClosed(month));
  if (openMonths.length) {
    throw new PeriodCloseError(409, closeBlockedMessage(year, suffix, [
      openMonths.length === 1
        ? `the period ${openMonths[0]} is not closed. Close it first.`
        : `these periods are not closed: ${openMonths.join(', ')}. Close them first.`,
    ]));
  }

  const draftSs = target ? { after: addDaysYMD(yearStart, -1), through: closingDate, ...(target ? { world: target.key, names: target.names || [] } : {}) } as const
    : { after: addDaysYMD(yearStart, -1), through: closingDate } as const;
  const drafts = await draftsStuckBy(db, t, actor.workspaceId, ws, [draftSs]);
  if (drafts.length) {
    const labels = drafts.slice(0, 5).map(d => `${d.label} (${d.date.slice(0, 10)})`).join(', ');
    throw new PeriodCloseError(409, closeBlockedMessage(year, suffix, [
      `${drafts.length} draft${drafts.length === 1 ? ' is' : 's are'} waiting for review in the year: ${labels}. Post or delete ${drafts.length === 1 ? 'it' : 'them'} first.`,
    ]));
  }

  // 3b. An entry posted into a closed period of the year (after that period was closed).
  const lateEntries: Array<{ id: string; date: string; postedAt: string }> = [];
  for (const tx of tasks) {
    if (!tx || tx.status === 'draft' || tx.status === 'void') continue;
    if (isYearEndClosingEntry(tx) || isYearEndReversalEntry(tx)) continue;
    if (String(tx.metadata?.isYearEndClose) === 'true') continue;
    const month = dayOf(tx.date).slice(0, 7);
    const period = periodDocs.get(month);
    const closedAt = typeof period?.closedAt === 'string' ? period.closedAt : '';
    if (!closedAt) continue;
    if (target) {
      const values = worldValuesOfEntry(tx, ws);
      if (values.length && !values.some(v => isLockOf(target!.key, { names: target!.names || [] }, v))) continue;
    }
    const postedAt = String(tx.createdAt || tx.updatedAt || tx.metadata?.postedAt || tx.metadata?.createdAt || '');
    if (postedAt && postedAt > closedAt) lateEntries.push({ id: tx.id, date: dayOf(tx.date), postedAt });
  }
  if (lateEntries.length) {
    const list = lateEntries.slice(0, 5).map(e => `${e.id} (${e.date})`).join(', ');
    throw new PeriodCloseError(409, closeBlockedMessage(year, suffix, [
      `${lateEntries.length} entr${lateEntries.length === 1 ? 'y was' : 'ies were'} posted in a closed period of the year: ${list}. Reverse ${lateEntries.length === 1 ? 'it' : 'them'} or reopen the period first.`,
    ]));
  }

  // 3c. Unbalanced company (or the books).
  const canonicalCompany = (value: string) => (axis ? worldCode(value, axis, nodes, ws.worldPeriodLocks) || value : value);
  const differences = companyBalanceDifferences({
    transactions: tasks, throughDate: closingDate, axis, homeCurrency: currency,
    canonicalCompany, company: target,
    companyName: key => nodes.find(n => n.id === key)?.description || key,
  });
  if (differences.length) {
    const first = differences[0];
    const who = target ? (companyName || target.key) : first.companyName || first.company || 'The books';
    const amount = formatMoney(Math.abs(first.differenceCents), currency);
    throw new PeriodCloseError(409, closeBlockedMessage(year, suffix, [
      `${who} is unbalanced: debits and credits differ by ${amount}. Correct the entries first.`,
    ]));
  }

  const plans = buildYearEndClosingPlans({
    accounts, transactions: tasks, yearStart, yearEnd: closingDate, homeCurrency: currency, axis,
    company: target, canonicalCompany, retainedEarningsAccount: retained,
    companyName: key => nodes.find(n => n.id === key)?.description || worldLockOf(ws.worldPeriodLocks, key)?.[1]?.names?.[0] || key,
  });
  if (!plans.length) {
    throw new PeriodCloseError(409, `Cannot close the year ${year}${suffix}: there are no income or expense balances to close.`);
  }

  return {
    ws, axis, nodes, accounts,
    accountsMap: new Map(accounts.map(a => [a.id, a])),
    yearStart, closingDate, year, currency, target, companyName, plans, retained, closings,
  };
}

async function prepareAndClose(
  db: Firestore,
  t: DbTransaction,
  actor: YearEndCloseActor,
  input: CloseYearEndInput,
): Promise<CloseYearEndResult> {
  const prepared = await prepareClose(db, t, actor, input);
  const { ws, axis, yearStart, closingDate, year, currency, target, companyName, plans, retained } = prepared;
  const now = new Date().toISOString();
  const closedBy = actor.email || actor.uid;
  const suffix = companyLabel(target, companyName);
  const validationWs = openValidationWorkspace(ws, closingDate, target?.key || null);
  const entries: Transaction[] = [];
  const closings: YearEndClosingResult[] = [];

  for (const plan of plans) {
    const txId = db.collection('transactions').doc().id;
    const raw: Record<string, unknown> = {
      id: txId,
      workspaceId: actor.workspaceId,
      uid: actor.uid,
      date: closingDate,
      description: `Year-end close ${plan.year}`,
      type: 'journal',
      status: 'completed',
      currency,
      exchangeRate: 1,
      isCleared: true,
      ...(axis && plan.company ? { dimensions: { [axis]: plan.company } } : {}),
      lines: plan.lines.map((line, index) => ({
        id: `line-${index + 1}`,
        accountId: line.accountId,
        accountName: line.accountName,
        amountCents: line.amountCents,
        description: line.description,
        ...(line.dimensions ? { dimensions: line.dimensions } : {}),
      })),
      metadata: {
        yearEndClose: true,
        yearEnd: closingDate,
        yearStart,
        year: plan.year,
        ...(plan.company ? { company: plan.company } : {}),
        retainedEarningsAccountId: plan.retainedEarningsAccountId,
        netIncomeCents: plan.netIncomeCents,
        closedBy,
        source: 'year-end-close',
      },
    };
    const validated = await TransactionValidator.validateAndPrepare(raw as never, {
      db, workspaceId: actor.workspaceId,
      user: { uid: actor.uid, admin: Boolean(actor.admin) },
      wsData: validationWs, accountsMap: prepared.accountsMap,
    }, undefined, t);
    const ref = db.collection('transactions').doc(validated.id);
    ledgerCreate(t, ref, {
      ...validated,
      createdAt: now,
      updatedAt: now,
    });
    entries.push(validated);

    const same = prepared.closings.filter(c =>
      c.data.kind === 'yearEndClose' && dayOf(c.data.yearEnd) === closingDate
      && String(c.data.company || '') === String(plan.company || ''));
    const version = same.reduce((n, c) => Math.max(n, Number(c.data.version) || 0), 0) + 1;
    const recordId = closingRecordId(actor.workspaceId, closingDate, plan.company, version);
    const record: YearEndClosingResult = {
      id: recordId,
      company: plan.company,
      ...(plan.companyName ? { companyName: plan.companyName } : {}),
      entryId: validated.id,
      netIncomeCents: plan.netIncomeCents,
      version,
      closedAt: now,
      closedBy,
      retainedEarningsAccountId: plan.retainedEarningsAccountId,
      retainedEarningsAccountName: plan.retainedEarningsAccountName,
      lineCount: plan.lines.length,
    };
    t.set(db.collection(YEAR_END_CLOSINGS).doc(recordId), {
      kind: 'yearEndClose',
      workspaceId: actor.workspaceId,
      yearStart,
      yearEnd: closingDate,
      year: plan.year,
      company: plan.company,
      ...(plan.companyName ? { companyName: plan.companyName } : {}),
      companyNames: target?.names || [],
      scope: target ? 'company' : 'books',
      status: 'closed',
      version,
      entryId: validated.id,
      entryIds: [validated.id],
      netIncomeCents: plan.netIncomeCents,
      retainedEarningsAccountId: plan.retainedEarningsAccountId,
      retainedEarningsAccountName: plan.retainedEarningsAccountName,
      lineCount: plan.lines.length,
      closedAt: now,
      closedBy,
      closedByUid: actor.uid,
      updatedAt: now,
    });
    closings.push(record);

    const resultWord = plan.netIncomeCents >= 0 ? 'profit' : 'loss';
    const amount = formatMoney(Math.abs(plan.netIncomeCents), currency);
    const forCompany = plan.company ? ` for ${plan.companyName || plan.company}` : '';
    await writeServerAuditLog({
      workspaceId: actor.workspaceId, uid: actor.uid, email: actor.email,
      action: 'FISCAL_YEAR_CLOSED', entityType: 'workspace', entityId: actor.workspaceId,
      details: {
        description: `Closed the year ${plan.year}${forCompany}: posted closing entry ${validated.id} dated ${closingDate}, moving ${plan.lines.length - 1} income and expense account${plan.lines.length - 1 === 1 ? '' : 's'} and net ${resultWord} of ${amount} to Retained Earnings.`,
        year: plan.year, yearStart, closingDate, company: plan.company, companyName: plan.companyName,
        entryId: validated.id, closingRecordId: recordId, netIncomeCents: plan.netIncomeCents,
        retainedEarningsAccountId: plan.retainedEarningsAccountId, lineCount: plan.lines.length,
      },
    }, { db, tx: t });
  }

  const totalNet = plans.reduce((sum, plan) => sum + plan.netIncomeCents, 0);
  const resultWord = totalNet >= 0 ? 'profit' : 'loss';
  const amount = formatMoney(Math.abs(totalNet), currency);
  const message = `Year ${yearStart} to ${closingDate} closed${suffix}: ${entries.length === 1 ? 'one closing entry was' : `${entries.length} closing entries were`} posted, dated ${closingDate}. Net ${resultWord} of ${amount} is carried in Retained Earnings.`;
  return {
    workspaceId: actor.workspaceId, yearStart, closingDate, year,
    currency, company: target?.key || null,
    ...(companyName ? { companyName } : {}),
    netIncomeCents: totalNet,
    retainedEarningsAccountId: retained.id,
    retainedEarningsAccountName: retained.name,
    entries, closings, closedAt: now, message,
  };
}

/** Post the real year-end closing entry (one per company, or once for the whole books). */
export async function closeYearEnd(
  db: Firestore,
  actor: YearEndCloseActor,
  input: CloseYearEndInput,
  tx?: DbTransaction,
): Promise<CloseYearEndResult> {
  return inTransaction(db, tx, t => prepareAndClose(db, t, actor, input));
}

export interface PreviewYearEndCloseResult {
  yearStart: string;
  closingDate: string;
  year: string;
  currency: string;
  company: string | null;
  companyName?: string;
  retainedEarningsAccountId: string;
  retainedEarningsAccountName: string;
  netIncomeCents: number;
  plans: Array<{ company: string | null; companyName?: string; netIncomeCents: number; lines: YearEndClosingPlan['lines'] }>;
}

/** Read-only preview: runs the same refusals and returns the lines that would be posted. */
export async function previewYearEndClose(
  db: Firestore,
  actor: YearEndCloseActor,
  input: CloseYearEndInput,
): Promise<PreviewYearEndCloseResult> {
  return db.runTransaction(async t => {
    const prepared = await prepareClose(db, t, actor, input);
    return {
      yearStart: prepared.yearStart, closingDate: prepared.closingDate, year: prepared.year,
      currency: prepared.currency, company: prepared.target?.key || null,
      ...(prepared.companyName ? { companyName: prepared.companyName } : {}),
      retainedEarningsAccountId: prepared.retained.id,
      retainedEarningsAccountName: prepared.retained.name,
      netIncomeCents: prepared.plans.reduce((sum, p) => sum + p.netIncomeCents, 0),
      plans: prepared.plans.map(p => ({ company: p.company, ...(p.companyName ? { companyName: p.companyName } : {}), netIncomeCents: p.netIncomeCents, lines: p.lines })),
    };
  });
}

/** Reopen a closed year: reverse the closing entry (or entries), keep a clear audit trail and reason. */
export async function reopenYearEnd(
  db: Firestore,
  actor: YearEndCloseActor,
  input: ReopenYearEndInput,
  tx?: DbTransaction,
): Promise<ReopenYearEndResult> {
  const closingDate = checkDate(String(input.closingDate || ''));
  const writtenCompany = checkCompanyInput(input.company);
  const reason = String(input.reason || '').trim();
  if (reason.length < 5) throw new PeriodCloseError(400, 'Say why the year is reopened (at least 5 characters)');
  const year = closingYearLabel(closingDate);

  return inTransaction(db, tx, async t => {
    const wsRef = db.collection('workspaces').doc(actor.workspaceId);
    const ws = (await t.get(wsRef)).data() as (DocumentData & PeriodLockSettings) | undefined;
    if (!ws) throw new PeriodCloseError(404, 'Workspace not found');
    const role = workspaceRole(ws, actor.uid);
    if (role !== 'owner' && !actor.admin) throw new PeriodCloseError(403, 'Only owners and administrators can reopen a closed year');
    const currency = booksCurrency(ws as unknown as Parameters<typeof booksCurrency>[0]);
    const axis = worldAxisIdOf(ws);
    const nodes = axis ? await worldNodes(db, t, actor.workspaceId, axis) : [];
    let target: CompanyClosingScope | null = null;
    let companyName: string | undefined;
    if (writtenCompany) {
      const resolved = resolveCompany(writtenCompany, axis, nodes, ws);
      target = resolved.target;
      companyName = resolved.name;
    }
    const suffix = companyLabel(target, companyName);

    const closings = await readClosingDocs(db, t, actor.workspaceId);
    const selected = closings.filter(c => c.data.kind === 'yearEndClose' && dayOf(c.data.yearEnd) === closingDate
      && c.data.status === 'closed' && matchesRecordCompany(c.data.company, target));
    if (!selected.length) {
      throw new PeriodCloseError(409, `The year ${year}${suffix} is not closed.`);
    }
    const originals = new Map<string, Transaction>();
    for (const record of selected) {
      const entryId = String(record.data.entryId || '');
      if (!entryId) continue;
      const snap = await t.get(db.collection('transactions').doc(entryId));
      const data = snap.data() as Transaction | undefined;
      if (data) originals.set(record.id, { ...data, id: snap.id });
    }
    if (originals.size !== selected.length) throw new PeriodCloseError(409, 'A closing entry for this year was not found. Nothing was changed.');

    const accounts = (await t.get(db.collection('chartAccounts').where('workspaceId', '==', actor.workspaceId)))
      .docs.map(d => ({ ...(d.data() as ChartAccount), id: d.id } as ChartAccount));
    const accountsMap = new Map(accounts.map(a => [a.id, a]));

    const now = new Date().toISOString();
    const by = actor.email || actor.uid;
    const validationWs = openValidationWorkspace(ws, closingDate, target?.key || null);
    const entries: Transaction[] = [];
    const reopened: ReopenedYearEndResult[] = [];

    for (const record of selected) {
      const original = originals.get(record.id)!;
      const recordCompany = typeof record.data.company === 'string' && record.data.company ? record.data.company : null;
      const companyScope = recordCompany ? (target || { key: recordCompany, names: companyNamesFor(recordCompany, axis || '', nodes, ws.worldPeriodLocks) }) : null;
      const reversalId = db.collection('transactions').doc().id;
      const originalReason = reason;
      const raw: Record<string, unknown> = {
        id: reversalId,
        workspaceId: actor.workspaceId,
        uid: actor.uid,
        date: closingDate,
        description: `Reversal of Year-end close ${year}`,
        type: 'reversal',
        status: 'completed',
        currency: original.currency || currency,
        exchangeRate: 1,
        isCleared: true,
        ...(axis && recordCompany ? { dimensions: { [axis]: recordCompany } } : {}),
        lines: reversalLinesFor(original.lines || []),
        metadata: {
          isReversal: true,
          reversesTxId: original.id,
          yearEndCloseReversal: true,
          yearEnd: closingDate,
          yearStart: yearStartFor(closingDate),
          year,
          ...(recordCompany ? { company: recordCompany } : {}),
          reason: originalReason,
          closedRecordId: record.id,
          reopenedBy: by,
        },
      };
      const validated = await TransactionValidator.validateAndPrepare(raw as never, {
        db, workspaceId: actor.workspaceId,
        user: { uid: actor.uid, admin: Boolean(actor.admin) },
        wsData: validationWs, accountsMap,
      }, undefined, t, { exactReversalOf: original });
      ledgerCreate(t, db.collection('transactions').doc(validated.id), {
        ...validated,
        createdAt: now,
        updatedAt: now,
      });
      entries.push(validated);

      t.update(db.collection(YEAR_END_CLOSINGS).doc(record.id), {
        status: 'reopened',
        reopenedAt: now,
        reopenedBy: by,
        reopenedByUid: actor.uid,
        reopenReason: originalReason,
        reversalEntryId: validated.id,
        updatedAt: now,
      });
      const netIncomeCents = Number(record.data.netIncomeCents) || 0;
      reopened.push({
        closingRecordId: record.id,
        company: recordCompany,
        ...(record.data.companyName ? { companyName: String(record.data.companyName) } : {}),
        closingEntryId: original.id,
        reversalEntryId: validated.id,
        netIncomeCents,
        reason: originalReason,
      });

      const forCompany = record.data.companyName || recordCompany ? ` for ${record.data.companyName || recordCompany}` : '';
      await writeServerAuditLog({
        workspaceId: actor.workspaceId, uid: actor.uid, email: actor.email,
        action: 'FISCAL_YEAR_REOPENED', entityType: 'workspace', entityId: actor.workspaceId,
        details: {
          description: `Reopened the year ${year}${forCompany}: reversed closing entry ${original.id} with reversal entry ${validated.id}. Reason: ${originalReason} Changed: income and expense accounts carry the year's balances again; Retained Earnings no longer carries the year's profit or loss; period locks are unchanged.`,
          year, closingDate, company: recordCompany, companyName: record.data.companyName,
          closingEntryId: original.id, reversalEntryId: validated.id, closingRecordId: record.id,
          netIncomeCents, reason: originalReason,
        },
      }, { db, tx: t });
    }

    const message = `Year ${year}${suffix} reopened. The closing entry${reopened.length === 1 ? ' was' : 's were'} reversed: income and expense accounts carry ${year} again, and Retained Earnings no longer carries its profit or loss. Period locks are unchanged.`;
    return {
      workspaceId: actor.workspaceId, closingDate, year, currency,
      reopened, entries, message,
    };
  });
}

/** Read year-end closing records for the screen (legacy CA-07 records are not included). */
export async function listYearEndClosings(db: Firestore, workspaceId: string): Promise<Array<Record<string, unknown>>> {
  try {
    const snap = await db.collection(YEAR_END_CLOSINGS).where('workspaceId', '==', workspaceId).get();
    return snap.docs
      .map((d): Record<string, unknown> => ({ ...(d.data() as Record<string, unknown>), id: d.id }))
      .filter(d => d.kind === 'yearEndClose')
      .sort((a, b) => String(b.yearEnd || '').localeCompare(String(a.yearEnd || '')) || String(b.closedAt || '').localeCompare(String(a.closedAt || '')));
  } catch {
    return [];
  }
}

/** Small helper for tests and screens that already hold the transactions. */
export function isYearClosedIn(transactions: readonly Transaction[], yearEnd: string) {
  return yearEndCloseStatus(transactions, yearEnd);
}

/** Active closing entries for a year, used by the month-end checklist and health check. */
export function activeClosingsFor(transactions: readonly Transaction[], yearEnd: string) {
  return activeYearEndClosings(transactions, yearEnd);
}

export { isYearEndClosingEntry, isYearEndReversalEntry };
