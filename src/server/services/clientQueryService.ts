import { workspaceIn } from '../db/oneSaving';
import { booksCurrency, documentCurrency } from '../../lib/bookCurrency';
import { entryCurrencyTotal } from '../../lib/txFilters';
import type { Transaction } from '../../types';
import crypto from 'crypto';
import { notifyMentions } from './mentionService';
import type { Firestore } from '../db/firestore';
import { workspaceRole } from '../../lib/periodLock';
import { workspaceMemberIds } from '../../lib/notifications';
import {
  ASKER_ROLES, MAX_MESSAGES, MAX_OPEN_PER_ENTRY, questionProblem, replyProblem,
  type ClientQuery, type ClientQueryMessage,
} from '../../lib/clientQueries';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';
import { commandStageId } from '../db/pg/commandStage';
import { maskCardNumbers } from '../../lib/cardNumberMask';

/**
 * Client queries (BD-07): owners, accountants and bookkeepers ask about an entry; any member answers
 * (the owner, usually); the asker follows up or closes it. Only the server writes `clientQueries`
 * (members read it), so who may do what is decided here. Each step notifies the other side and is
 * in the audit trail.
 */
export class QueryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

interface Actor { workspaceId: string; uid: string; email?: string }
type Tx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];

async function memberRole(db: Firestore, t: Tx, input: Actor) {
  const ws = await workspaceIn(db, t, input.workspaceId);
  if (!ws) throw new QueryError(404, 'Workspace not found');
  if (!workspaceMemberIds(ws as never).includes(input.uid)) throw new QueryError(403, 'Only members of this workspace see its questions');
  return { ws, role: workspaceRole(ws as never, input.uid) };
}

const short = (text: string, n = 80) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** A new question on an entry of this workspace. */
export async function askQuery(
  db: Firestore,
  input: Actor & { transactionId: string; question: string },
  options?: { tx?: Tx; onPreparedNotify?: (fn: () => Promise<void>) => void },
): Promise<ClientQuery> {
  const run = <R>(work: (t: Tx) => Promise<R>): Promise<R> =>
    options?.tx ? work(options.tx) : db.runTransaction(work);

  const { query, sendPostCommitNotifications } = await run(async t => {
    const problem = questionProblem(input.question);
    if (problem) throw new QueryError(400, problem);
    const question = maskCardNumbers(input.question.trim());
    const { ws, role } = await memberRole(db, t, input);
    if (!ASKER_ROLES.includes(role)) throw new QueryError(403, 'Viewers answer questions but do not ask them');
    const entry = (await t.get(db.collection('transactions').doc(input.transactionId))).data();
    if (!entry || entry.workspaceId !== input.workspaceId) throw new QueryError(404, 'That entry is not in this workspace');
    const open = await t.get(db.collection('clientQueries').where('workspaceId', '==', input.workspaceId).where('transactionId', '==', input.transactionId));
    if (open.docs.filter(d => d.data().status !== 'closed').length >= MAX_OPEN_PER_ENTRY) {
      throw new QueryError(409, `This entry already has ${MAX_OPEN_PER_ENTRY} open questions; close one first`);
    }
    const now = new Date().toISOString();
    const id = commandStageId(db, 'clientQueries', () => `cq_${crypto.randomBytes(10).toString('hex')}`);
    const data: Omit<ClientQuery, 'id'> = {
      workspaceId: input.workspaceId,
      transactionId: input.transactionId,
      entry: {
        date: String(entry.date || '').slice(0, 10),
        description: maskCardNumbers(String(entry.description || entry.payee || '')).slice(0, 200),
        amountCents: Math.abs(entryCurrencyTotal(entry as Transaction, booksCurrency(ws))),
        currency: documentCurrency(entry, ws),
      },
      askedBy: input.uid,
      ...(input.email ? { askedByEmail: input.email } : {}),
      askedAt: now,
      status: 'open',
      messages: [{ uid: input.uid, ...(input.email ? { email: input.email } : {}), text: question, at: now }],
      updatedAt: now,
    };
    const created: ClientQuery = { id, ...data };
    t.set(db.collection('clientQueries').doc(id), data);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'CLIENT_QUERY_ASKED', entityType: 'transactions', entityId: input.transactionId,
      details: { description: `Asked about "${short(created.entry.description || input.transactionId)}": ${short(question, 120)}`, queryId: id },
    }, { db, tx: t });
    const what = `${created.entry.date} · ${created.entry.description || 'an entry'} · ${formatCurrency(created.entry.amountCents, created.entry.currency)}`;
    return {
      query: created,
      sendPostCommitNotifications: async () => {
        await notify(db, {
          workspaceId: input.workspaceId, kind: 'query.asked', title: 'A question about an entry',
          message: `${what}: ${short(question, 200)}`, eventKey: `query:${created.id}:0`, recordId: created.id, actorUid: input.uid,
        });
        await notifyMentions(db, { workspaceId: input.workspaceId, text: question, actorUid: input.uid, actorEmail: input.email, where: `A question about ${what}`, recordId: created.id, eventKey: `query:${created.id}:0`, kind: 'mention.query' });
      },
    };
  });

  if (options?.onPreparedNotify) {
    options.onPreparedNotify(sendPostCommitNotifications);
  } else {
    await sendPostCommitNotifications();
  }
  return query;
}

export async function askQueryInTransaction(
  db: Firestore,
  t: Tx,
  input: Actor & { transactionId: string; question: string },
): Promise<{ query: ClientQuery; sendPostCommitNotifications: () => Promise<void> }> {
  let sendPostCommitNotifications = async () => {};
  const query = await askQuery(db, input, {
    tx: t,
    onPreparedNotify(fn) {
      sendPostCommitNotifications = fn;
    },
  });
  return { query, sendPostCommitNotifications };
}

/**
 * An answer, or the asker's follow-up. An answer from anyone but the asker marks the question
 * answered; a follow-up from the asker puts it back to waiting.
 */
export async function replyToQueryInTransaction(
  db: Firestore,
  t: Tx,
  input: Actor & { queryId: string; text: string },
): Promise<{ query: ClientQuery; sendPostCommitNotifications: () => Promise<void> }> {
  const problem = replyProblem(input.text);
  if (problem) throw new QueryError(400, problem);
  const text = maskCardNumbers(input.text.trim());
  await memberRole(db, t, input);
  const ref = db.collection('clientQueries').doc(input.queryId);
  const current = (await t.get(ref)).data() as Omit<ClientQuery, 'id'> | undefined;
  if (!current || current.workspaceId !== input.workspaceId) throw new QueryError(404, 'That question is not in this workspace');
  if (current.status === 'closed') throw new QueryError(409, 'This question is closed; ask a new one');
  const messages = Array.isArray(current.messages) ? current.messages : [];
  if (messages.length >= MAX_MESSAGES) throw new QueryError(409, 'This conversation is long enough; close it and ask a new question');
  const now = new Date().toISOString();
  const message: ClientQueryMessage = { uid: input.uid, ...(input.email ? { email: input.email } : {}), text, at: now };
  const fromAsker = current.askedBy === input.uid;
  const next = { messages: [...messages, message], status: fromAsker ? 'open' as const : 'answered' as const, updatedAt: now };
  t.update(ref, next);
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: fromAsker ? 'CLIENT_QUERY_FOLLOW_UP' : 'CLIENT_QUERY_ANSWERED', entityType: 'transactions', entityId: current.transactionId,
    details: { description: `${fromAsker ? 'Followed up on' : 'Answered'} the question about "${short(current.entry?.description || current.transactionId)}": ${short(text, 120)}`, queryId: input.queryId },
  }, { db, tx: t });
  const query: ClientQuery = { ...current, ...next, id: input.queryId };
  return {
    query,
    sendPostCommitNotifications: async () => {
      await notify(db, {
        workspaceId: input.workspaceId,
        kind: fromAsker ? 'query.asked' : 'query.answered',
        title: fromAsker ? 'A follow-up question about an entry' : 'Your question was answered',
        message: `${query.entry?.description || 'An entry'}: ${short(text, 200)}`,
        eventKey: `query:${input.queryId}:${query.messages.length - 1}`, recordId: input.queryId, actorUid: input.uid,
      });
      await notifyMentions(db, { workspaceId: input.workspaceId, text, actorUid: input.uid, actorEmail: input.email, where: `About ${query.entry?.description || 'an entry'}`, recordId: input.queryId, eventKey: `query:${input.queryId}:${query.messages.length - 1}`, kind: 'mention.query' });
    },
  };
}

export async function replyToQuery(db: Firestore, input: Actor & { queryId: string; text: string }): Promise<ClientQuery> {
  const { query, sendPostCommitNotifications } = await db.runTransaction(t => replyToQueryInTransaction(db, t, input));
  await sendPostCommitNotifications();
  return query;
}

/** Done with it: the asker, an owner or an accountant closes a question. */
export async function closeQueryInTransaction(db: Firestore, t: Tx, input: Actor & { queryId: string }): Promise<void> {
  const { role } = await memberRole(db, t, input);
  const ref = db.collection('clientQueries').doc(input.queryId);
  const current = (await t.get(ref)).data() as Omit<ClientQuery, 'id'> | undefined;
  if (!current || current.workspaceId !== input.workspaceId) throw new QueryError(404, 'That question is not in this workspace');
  if (current.askedBy !== input.uid && role !== 'owner' && role !== 'accountant') {
    throw new QueryError(403, 'Only the person who asked, an owner or an accountant closes a question');
  }
  if (current.status === 'closed') return;
  const now = new Date().toISOString();
  t.update(ref, { status: 'closed', closedBy: input.uid, closedAt: now, updatedAt: now });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'CLIENT_QUERY_CLOSED', entityType: 'transactions', entityId: current.transactionId,
    details: { description: `Closed the question about "${short(current.entry?.description || current.transactionId)}"`, queryId: input.queryId },
  }, { db, tx: t });
}

export async function closeQuery(db: Firestore, input: Actor & { queryId: string }): Promise<void> {
  await db.runTransaction(t => closeQueryInTransaction(db, t, input));
}
