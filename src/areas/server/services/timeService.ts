import { workspaceIn } from '../db/oneSaving';
import { isWorkspaceMemberData, type Firestore, type Transaction as FirestoreTransaction } from '../db/firestore';
import { workspaceRole } from '../../lib/periodLock';
import { MAX_TIME_PER_INVOICE, RATES_KIND, ratesProblem, ratesUsedBy, TIME_KIND, timeProblem, type TimeEntry, type TimeInput, type TimeRates, type TimeStatus } from '../../areas/work/domain/timeEntries';
import { activitiesOf } from '../../areas/work/domain/activities';
import type { Project } from '../../types';
import { currentEntryOrigin } from '../utils/entryOriginContext';
import { writeServerAuditLog } from './auditLogService';
import { mergeSavedList } from './savedListMerge';
import { billsThisLong } from './timeBilling';
import { notify } from './notificationService';

/**
 * Time tracking (V-01, V-03..V-06, src/lib/timeEntries.ts). Everyone in the workspace logs their own
 * time; owners and accountants see everyone's, log for others, keep the rates and approve or send
 * back what was submitted. An entry can be changed by its person while not submitted, and by an
 * approver until it is invoiced. Owners, accountants and bookkeepers mark approved time invoiced.
 */
export class TimeError extends Error {
  readonly code: string;
  constructor(readonly status: number, message: string, code?: string) {
    super(message);
    this.code = code || (status === 400 ? 'INVALID_INPUT' : status === 403 ? 'ROLE_REQUIRED' : status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'TIME_ERROR');
  }
}

const APPROVERS = ['owner', 'accountant'];
const BILLERS = ['owner', 'accountant', 'bookkeeper'];
interface Actor { workspaceId: string; uid: string; email?: string }

async function roleOf(db: Firestore, input: Actor) {
  const ws = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!ws) throw new TimeError(404, 'Workspace not found');
  if (!isWorkspaceMemberData(ws, { uid: input.uid }, input.workspaceId)) throw new TimeError(403, 'Only people in this workspace log time here');
  const people = [...new Set([...(Array.isArray(ws.members) ? ws.members.map(String) : []), String(ws.uid)])];
  return { role: workspaceRole(ws as never, input.uid), people };
}

const ratesRef = (db: Firestore, workspaceId: string) => db.collection('documents').doc(`${workspaceId}_timeRates`);

export async function listTime(db: Firestore, input: Actor) {
  const { role } = await roleOf(db, input);
  const all = APPROVERS.includes(role);
  const rows = await db.readRows<{ id: string; data: Omit<TimeEntry, 'id'> }>(
    // the newest, and however old it is what somebody still has to approve or bill
    `select id, data from (
       select id, data, row_number() over (order by data->>'date' desc, id) as nth from ${db.tableSource('documents')}
       where workspace_id = $1 and data->>'kind' = $2 ${all ? '' : `and data->>'person' = $3`}) as time
     where nth <= 5000 or data->>'status' = 'submitted' or (data->>'status' = 'approved' and data->>'billable' = 'true')
     order by nth`,
    all ? [input.workspaceId, TIME_KIND] : [input.workspaceId, TIME_KIND, input.uid]);
  // a bookkeeper bills their own time, so they are told the rates of that time and no others: without them it would be billed at nothing
  const set = ((await ratesRef(db, input.workspaceId).get()).data()?.rates as TimeRates | undefined) || {};
  const kept = BILLERS.includes(role) ? set : undefined;
  // everybody may know the hours a week they work themselves
  const myWeekMinutes = set.weekMinutes?.[input.uid];
  const rates = kept && !all ? ratesUsedBy(rows.map(r => r.data).filter(e => e.billable), kept) : kept;
  return { entries: rows.map(r => ({ ...r.data, id: r.id })), ...(rates ? { rates } : {}), ...(myWeekMinutes ? { myWeekMinutes } : {}), canApprove: all };
}

/** CF-02: a kind of work has to be one of the entry's project, in these books */
async function checkActivity(db: Firestore, workspaceId: string, entry: TimeInput, tx?: FirestoreTransaction) {
  if (!entry.activityId) return;
  const ref = db.collection('projects').doc(String(entry.projectId));
  const project = (await (tx ? tx.get(ref) : ref.get())).data() as Project | undefined;
  if (project?.workspaceId !== workspaceId || !activitiesOf(project).some(a => a.id === entry.activityId)) {
    throw new TimeError(400, 'That kind of work is not one of this project');
  }
}

/** What is saved when `sent` changes `entry`: its kind of work belongs to its project, so it goes when the project changes. */
function mergedTime(entry: Omit<TimeEntry, 'id'>, sent: TimeInput) {
  const moved = sent.projectId !== undefined && (sent.projectId || undefined) !== entry.projectId;
  return { ...entry, ...(moved ? { activityId: undefined } : {}), ...sent };
}

/** time that named a kind of work taken off the list since can still be corrected */
const workMoved = (was: TimeInput, is: TimeInput) => was.activityId !== is.activityId || was.projectId !== is.projectId;

const fieldsOf = (input: TimeInput) => ({
  date: String(input.date), minutes: Number(input.minutes), description: String(input.description).trim(), billable: input.billable === true,
  ...(input.customerId ? { customerId: String(input.customerId) } : {}),
  ...(input.projectId ? { projectId: String(input.projectId) } : {}),
  ...(input.activityId ? { activityId: String(input.activityId) } : {}),
  ...(input.rateCents !== undefined ? { rateCents: Number(input.rateCents) } : {}),
});

export async function logTime(db: Firestore, input: Actor & { entry: TimeInput & { person?: unknown } }) {
  const problem = timeProblem(input.entry);
  if (problem) throw new TimeError(400, problem);
  const { role, people } = await roleOf(db, input);
  const person = typeof input.entry.person === 'string' && input.entry.person ? input.entry.person : input.uid;
  if (person !== input.uid && !APPROVERS.includes(role)) throw new TimeError(403, 'Only owners and accountants log time for someone else');
  if (!people.includes(person)) throw new TimeError(400, 'That person is not in this workspace');
  await checkActivity(db, input.workspaceId, input.entry);
  const ref = db.collection('documents').doc();
  const entry: Omit<TimeEntry, 'id'> = { kind: TIME_KIND, workspaceId: input.workspaceId, person, ...fieldsOf(input.entry), status: 'open', createdAt: new Date().toISOString(), entryOrigin: currentEntryOrigin() };
  await ref.set(entry);
  return { ...entry, id: ref.id };
}

async function entryFor(db: Firestore, input: Actor & { entryId: string }) {
  const { role } = await roleOf(db, input);
  const ref = db.collection('documents').doc(input.entryId);
  const entry = (await ref.get()).data() as Omit<TimeEntry, 'id'> | undefined;
  if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) throw new TimeError(404, 'That time entry is not in this workspace');
  return { ref, entry, approver: APPROVERS.includes(role), own: entry.person === input.uid, role };
}

const mayEdit = (e: { entry: Omit<TimeEntry, 'id'>; approver: boolean; own: boolean }) => e.entry.status !== 'invoiced' && !e.entry.paidRunId && (e.approver || (e.own && e.entry.status === 'open'));

export async function changeTime(db: Firestore, input: Actor & { entryId: string; entry: TimeInput }) {
  const found = await entryFor(db, input);
  if (!mayEdit(found)) throw new TimeError(found.entry.status === 'invoiced' ? 409 : 403, found.entry.status === 'invoiced' ? 'This time is on an invoice already' : 'Submitted time is changed by an owner or accountant, or sent back first');
  const merged = mergedTime(found.entry, input.entry);
  const problem = timeProblem(merged);
  if (problem) throw new TimeError(400, problem);
  if (workMoved(found.entry, merged)) await checkActivity(db, input.workspaceId, merged);
  const fields = fieldsOf(merged);
  await found.ref.set({ ...found.entry, ...fields, ...(input.entry.customerId === '' ? { customerId: undefined } : {}), ...(input.entry.projectId === '' ? { projectId: undefined } : {}), ...(merged.activityId ? {} : { activityId: undefined }) });
  return { ...found.entry, ...fields, id: input.entryId };
}

export async function removeTime(db: Firestore, input: Actor & { entryId: string }) {
  const found = await entryFor(db, input);
  if (!mayEdit(found)) throw new TimeError(403, 'This time can no longer be removed');
  await found.ref.delete();
}

/** submit / withdraw (the person), approve / send back (owners and accountants). */
export async function moveTime(db: Firestore, input: Actor & { entryIds: string[]; to: unknown; note?: unknown }) {
  if (!['submitted', 'open', 'approved'].includes(String(input.to))) throw new TimeError(400, 'Submit, approve or send back');
  if (!Array.isArray(input.entryIds) || input.entryIds.length === 0 || input.entryIds.length > 500) throw new TimeError(400, 'Choose the time entries');
  const to = input.to as TimeStatus;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) : '';
  const done: TimeEntry[] = [];
  const people = new Set<string>();
  // #98: every entry is read and checked first, then all are saved in one transaction — a refused
  // entry leaves every other one unchanged
  const { role } = await roleOf(db, input);
  const approver = APPROVERS.includes(role);
  const ids = [...new Set(input.entryIds.map(String))];
  await db.runTransaction(async tx => {
    const found = [];
    for (const entryId of ids) {
      const ref = db.collection('documents').doc(entryId);
      const entry = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
      if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) throw new TimeError(404, 'That time entry is not in this workspace');
      found.push({ ref, entry, entryId, own: entry.person === input.uid });
    }
    for (const f of found) {
      const from = f.entry.status;
      const ok = (to === 'submitted' && f.own && from === 'open')
        || (to === 'open' && f.own && from === 'submitted')
        || (to === 'approved' && approver && from === 'submitted')
        || (to === 'open' && approver && (from === 'submitted' || from === 'approved'));
      if (!ok) throw new TimeError(approver || f.own ? 409 : 403, `A ${f.entry.date} entry is ${from}: it cannot be made ${to === 'open' ? 'open again' : to}`);
      if (f.entry.paidRunId) throw new TimeError(409, `The ${f.entry.date} entry was paid in a pay run: undo that run first`);
    }
    for (const f of found) {
      const next = { ...f.entry, status: to, ...(to === 'approved' ? { approvedBy: input.uid, approvedAt: new Date().toISOString() } : {}), ...(to === 'open' && !f.own && note ? { note } : {}) };
      tx.set(f.ref, next);
      done.push({ ...next, id: f.entryId });
      if (!f.own) people.add(f.entry.person);
    }
  });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: to === 'approved' ? 'TIME_APPROVED' : to === 'submitted' ? 'TIME_SUBMITTED' : 'TIME_SENT_BACK', entityType: 'documents', entityId: String(input.entryIds[0]),
    details: { description: `${done.length} time ${done.length === 1 ? 'entry' : 'entries'} ${to === 'approved' ? 'approved' : to === 'submitted' ? 'submitted' : 'opened again'}`, entries: input.entryIds.length },
  }, { db });
  if (to !== 'submitted' && people.size) {
    await notify(db, {
      workspaceId: input.workspaceId, kind: 'time.decided', title: to === 'approved' ? 'Your time was approved' : 'Your time was sent back',
      message: `${done.length} ${done.length === 1 ? 'entry' : 'entries'}${note ? `: ${note}` : ''}`, eventKey: `time:${to}:${input.entryIds.join(',').slice(0, 200)}:${Date.now()}`,
      actorUid: input.uid, onlyUids: [...people],
    });
  }
  return done;
}

/** V-06: approved billable time put on an invoice is marked so, and locked. */
export async function markInvoiced(db: Firestore, input: Actor & { entryIds: unknown; invoiceId: unknown }) {
  const { role } = await roleOf(db, input);
  if (!BILLERS.includes(role)) throw new TimeError(403, 'Only owners, accountants and bookkeepers invoice time');
  if (!Array.isArray(input.entryIds) || input.entryIds.length === 0 || input.entryIds.length > MAX_TIME_PER_INVOICE || typeof input.invoiceId !== 'string') throw new TimeError(400, 'Choose the time and the invoice');
  const invoice = (await db.collection('invoices').doc(input.invoiceId).get()).data();
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new TimeError(404, 'That invoice is not in this workspace', 'INVOICE_MISSING');
  // #97/#98: all checked first, all saved together; entries already on this same invoice are a
  // safe retry, not an error
  const ids = [...new Set((input.entryIds as unknown[]).map(String))];
  const invoiceId = input.invoiceId;
  await db.runTransaction(async tx => {
    const found = [];
    for (const entryId of ids) {
      const ref = db.collection('documents').doc(entryId);
      const entry = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
      if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) throw new TimeError(404, 'That time entry is not in this workspace');
      found.push({ ref, entry });
    }
    for (const f of found) {
      if (f.entry.status === 'invoiced' && f.entry.invoiceId === invoiceId) continue;
      if (f.entry.status !== 'approved' || !f.entry.billable || f.entry.invoiceId) throw new TimeError(409, `The ${f.entry.date} entry is not approved billable time waiting for an invoice`);
    }
    for (const f of found) {
      if (f.entry.status === 'invoiced' && f.entry.invoiceId === invoiceId) continue;
      tx.set(f.ref, { ...f.entry, status: 'invoiced', invoiceId });
    }
  });
  return { invoiced: input.entryIds.length };
}

export async function setRates(db: Firestore, input: Actor & { rates: unknown }) {
  const problem = ratesProblem(input.rates);
  if (problem) throw new TimeError(400, problem);
  const { role } = await roleOf(db, input);
  if (!APPROVERS.includes(role)) throw new TimeError(403, 'Only owners and accountants keep the rates');
  const rates = input.rates as TimeRates;
  await ratesRef(db, input.workspaceId).set({ kind: RATES_KIND, workspaceId: input.workspaceId, rates, updatedAt: new Date().toISOString() });
  await writeServerAuditLog({ workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'TIME_RATES_SET', entityType: 'documents', entityId: `${input.workspaceId}_timeRates`, details: { description: 'Hourly rates changed' } }, { db });
  return { rates };
}

/** Results returned to commands so inverses and audit summaries describe the exact committed change. */
export interface TimeEntryWriteResult {
  entry: TimeEntry;
  previous?: Omit<TimeEntry, 'id'>;
}
export interface TimeMoveWriteResult {
  entries: TimeEntry[];
  previousStatuses: TimeStatus[];
  to: TimeStatus;
  note: string;
  requestedCount: number;
  requestedIds: string[];
  notifyPeople: string[];
}

async function roleOfInTransaction(db: Firestore, tx: FirestoreTransaction, input: Actor) {
  const workspace = await workspaceIn(db, tx, input.workspaceId);
  if (!workspace) throw new TimeError(404, 'Workspace not found');
  if (!isWorkspaceMemberData(workspace, { uid: input.uid }, input.workspaceId)) {
    throw new TimeError(403, 'Only people in this workspace log time here');
  }
  const people = [...new Set([...(Array.isArray(workspace.members) ? workspace.members.map(String) : []), String(workspace.uid)])];
  return { role: workspaceRole(workspace as never, input.uid), people };
}

/** Log a time entry in the command runner's transaction. */
export async function logTimeInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { entry: TimeInput & { person?: unknown } },
): Promise<TimeEntry> {
  const problem = timeProblem(input.entry);
  if (problem) throw new TimeError(400, problem);
  const { role, people } = await roleOfInTransaction(db, tx, input);
  const person = typeof input.entry.person === 'string' && input.entry.person ? input.entry.person : input.uid;
  if (person !== input.uid && !APPROVERS.includes(role)) throw new TimeError(403, 'Only owners and accountants log time for someone else');
  if (!people.includes(person)) throw new TimeError(400, 'That person is not in this workspace');
  await checkActivity(db, input.workspaceId, input.entry, tx);
  const ref = db.collection('documents').doc();
  const entry: Omit<TimeEntry, 'id'> = {
    kind: TIME_KIND,
    workspaceId: input.workspaceId,
    person,
    ...fieldsOf(input.entry),
    status: 'open',
    createdAt: new Date().toISOString(),
    entryOrigin: currentEntryOrigin(),
  };
  tx.create(ref, entry);
  return { ...entry, id: ref.id };
}

/** Edit a time entry in the command runner's transaction. */
export async function changeTimeInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { entryId: string; entry: TimeInput },
): Promise<TimeEntryWriteResult> {
  const { role } = await roleOfInTransaction(db, tx, input);
  const ref = db.collection('documents').doc(input.entryId);
  const current = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
  if (!current || current.kind !== TIME_KIND || current.workspaceId !== input.workspaceId) {
    throw new TimeError(404, 'That time entry is not in this workspace');
  }
  const found = { ref, entry: current, approver: APPROVERS.includes(role), own: current.person === input.uid, role };
  if (!mayEdit(found)) {
    throw new TimeError(found.entry.status === 'invoiced' ? 409 : 403,
      found.entry.status === 'invoiced' ? 'This time is on an invoice already' : 'Submitted time is changed by an owner or accountant, or sent back first');
  }
  const merged = mergedTime(found.entry, input.entry);
  const problem = timeProblem(merged);
  if (problem) throw new TimeError(400, problem);
  if (workMoved(found.entry, merged)) await checkActivity(db, input.workspaceId, merged, tx);
  const fields = fieldsOf(merged);
  tx.set(ref, {
    ...found.entry,
    ...fields,
    ...(input.entry.customerId === '' ? { customerId: undefined } : {}),
    ...(input.entry.projectId === '' ? { projectId: undefined } : {}), ...(merged.activityId ? {} : { activityId: undefined }),
  });
  return { entry: { ...found.entry, ...fields, id: input.entryId }, previous: found.entry };
}

/** Remove a time entry in the command runner's transaction. */
export async function removeTimeInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { entryId: string },
): Promise<Omit<TimeEntry, 'id'>> {
  const { role } = await roleOfInTransaction(db, tx, input);
  const ref = db.collection('documents').doc(input.entryId);
  const entry = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
  if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) {
    throw new TimeError(404, 'That time entry is not in this workspace');
  }
  const found = { ref, entry, approver: APPROVERS.includes(role), own: entry.person === input.uid, role };
  if (!mayEdit(found)) throw new TimeError(403, 'This time can no longer be removed');
  tx.delete(ref);
  return entry;
}

/** Submit, withdraw, approve or send back all selected entries atomically. */
export async function moveTimeInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { entryIds: unknown; to: unknown; note?: unknown },
): Promise<TimeMoveWriteResult> {
  if (!['submitted', 'open', 'approved'].includes(String(input.to))) throw new TimeError(400, 'Submit, approve or send back');
  if (!Array.isArray(input.entryIds) || input.entryIds.length === 0 || input.entryIds.length > 500) {
    throw new TimeError(400, 'Choose the time entries');
  }
  const to = input.to as TimeStatus;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) : '';
  const { role } = await roleOfInTransaction(db, tx, input);
  const approver = APPROVERS.includes(role);
  const ids = [...new Set(input.entryIds.map(String))];
  const found: Array<{ ref: import('../db/firestore').DocumentReference; entry: Omit<TimeEntry, 'id'>; entryId: string; own: boolean }> = [];
  for (const entryId of ids) {
    const ref = db.collection('documents').doc(entryId);
    const entry = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
    if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) {
      throw new TimeError(404, 'That time entry is not in this workspace');
    }
    found.push({ ref, entry, entryId, own: entry.person === input.uid });
  }
  for (const item of found) {
    const from = item.entry.status;
    const allowed = (to === 'submitted' && item.own && from === 'open')
      || (to === 'open' && item.own && from === 'submitted')
      || (to === 'approved' && approver && from === 'submitted')
      || (to === 'open' && approver && (from === 'submitted' || from === 'approved'));
    if (!allowed) throw new TimeError(approver || item.own ? 409 : 403,
      `A ${item.entry.date} entry is ${from}: it cannot be made ${to === 'open' ? 'open again' : to}`);
    if (item.entry.paidRunId) throw new TimeError(409, `The ${item.entry.date} entry was paid in a pay run: undo that run first`);
  }
  const entries: TimeEntry[] = [];
  const previousStatuses = found.map(item => item.entry.status);
  const notifyPeople = new Set<string>();
  for (const item of found) {
    const next = {
      ...item.entry,
      status: to,
      ...(to === 'approved' ? { approvedBy: input.uid, approvedAt: new Date().toISOString() } : {}),
      ...(to === 'open' && !item.own && note ? { note } : {}),
    };
    tx.set(item.ref, next);
    entries.push({ ...next, id: item.entryId });
    if (!item.own) notifyPeople.add(item.entry.person);
  }
  return {
    entries,
    previousStatuses,
    to,
    note,
    requestedCount: input.entryIds.length,
    requestedIds: input.entryIds.map(String),
    notifyPeople: [...notifyPeople],
  };
}

/** Mark approved billable time invoiced in the command runner's transaction. */
export async function markInvoicedInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { entryIds: unknown; invoiceId: unknown },
): Promise<{ invoiced: number; updated: number; invoiceId: string; entryIds: string[] }> {
  const { role } = await roleOfInTransaction(db, tx, input);
  if (!BILLERS.includes(role)) throw new TimeError(403, 'Only owners, accountants and bookkeepers invoice time');
  if (!Array.isArray(input.entryIds) || input.entryIds.length === 0 || input.entryIds.length > MAX_TIME_PER_INVOICE || typeof input.invoiceId !== 'string') {
    throw new TimeError(400, 'Choose the time and the invoice');
  }
  const invoiceId = input.invoiceId;
  const invoice = (await tx.get(db.collection('invoices').doc(invoiceId))).data();
  if (!invoice || invoice.workspaceId !== input.workspaceId) throw new TimeError(404, 'That invoice is not in this workspace', 'INVOICE_MISSING');
  // time linked to a void invoice would never be billed
  if (invoice.status === 'void') throw new TimeError(409, 'That invoice is void; make a new one for this time', 'INVOICE_VOID');
  const ids = [...new Set(input.entryIds.map(String))];
  const found: Array<{ ref: import('../db/firestore').DocumentReference; entry: Omit<TimeEntry, 'id'> }> = [];
  for (const entryId of ids) {
    const ref = db.collection('documents').doc(entryId);
    const entry = (await tx.get(ref)).data() as Omit<TimeEntry, 'id'> | undefined;
    if (!entry || entry.kind !== TIME_KIND || entry.workspaceId !== input.workspaceId) {
      throw new TimeError(404, 'That time entry is not in this workspace');
    }
    found.push({ ref, entry });
  }
  for (const item of found) {
    if (item.entry.status === 'invoiced' && item.entry.invoiceId === invoiceId) continue;
    if (item.entry.status !== 'approved' || !item.entry.billable || item.entry.invoiceId) {
      throw new TimeError(409, `The ${item.entry.date} entry is not approved billable time waiting for an invoice`);
    }
    // changed by somebody after the invoice's lines were made: marking it billed would lose the difference
    if (!billsThisLong(invoice, item.ref.id, item.entry.minutes)) throw new TimeError(409, `The ${item.entry.date} entry was changed after this invoice was made`);
  }
  let updated = 0;
  for (const item of found) {
    if (item.entry.status === 'invoiced' && item.entry.invoiceId === invoiceId) continue;
    tx.set(item.ref, { ...item.entry, status: 'invoiced', invoiceId });
    updated++;
  }
  return { invoiced: input.entryIds.length, updated, invoiceId, entryIds: ids };
}

/** Set hourly rates in the command runner's transaction. */
const RATE_KINDS = ['activities', 'projects', 'customers', 'people', 'weekMinutes'] as const;
type Rate = { id: string; kind: typeof RATE_KINDS[number]; of: string; cents: number };
const ratesList = (rates: unknown): Rate[] => RATE_KINDS.flatMap(kind =>
  Object.entries((rates as TimeRates | null)?.[kind] ?? {}).map(([of, cents]) => ({ id: `${kind}/${of}`, kind, of, cents })));
const ratesOf = (list: Rate[]): TimeRates =>
  Object.fromEntries(RATE_KINDS.filter(kind => (kind !== 'weekMinutes' && kind !== 'activities') || list.some(r => r.kind === kind))
    .map(kind => [kind, Object.fromEntries(list.filter(r => r.kind === kind).map(r => [r.of, r.cents]))]));

/** Set the hourly rates in the command runner's transaction. */
export async function setRatesInTransaction(
  db: Firestore,
  tx: FirestoreTransaction,
  input: Actor & { rates: unknown; opened?: unknown },
): Promise<{ rates: TimeRates; previousRates: TimeRates; ratesId: string }> {
  const problem = ratesProblem(input.rates);
  if (problem) throw new TimeError(400, problem);
  const { role } = await roleOfInTransaction(db, tx, input);
  if (!APPROVERS.includes(role)) throw new TimeError(403, 'Only owners and accountants keep the rates');
  const ref = ratesRef(db, input.workspaceId);
  const previous = (await tx.get(ref)).data()?.rates as TimeRates | undefined;
  // rates sent alone, without what was shown, say nothing about the hours a week and the kinds of work
  // each rate by itself: two people who each set one keep both
  const rates = input.opened && previous ? ratesOf(mergeSavedList(ratesList(input.opened), ratesList(previous), ratesList(input.rates))) : { ...(previous?.weekMinutes ? { weekMinutes: previous.weekMinutes } : {}), ...(previous?.activities ? { activities: previous.activities } : {}), ...input.rates as TimeRates };
  tx.set(ref, { kind: RATES_KIND, workspaceId: input.workspaceId, rates, updatedAt: new Date().toISOString() });
  // undoing the first hours a week, or the first rate of a kind of work, takes them away again
  const previousRates = { ...previous, ...(rates.weekMinutes && !previous?.weekMinutes ? { weekMinutes: {} } : {}), ...(rates.activities && !previous?.activities ? { activities: {} } : {}) };
  return { rates, previousRates, ratesId: ref.id };
}
