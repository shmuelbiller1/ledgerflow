/**
 * #1470 E17 (docs/PLAN.md §22): a connected app asks what it cannot know, all at once and never twice. The person answers
 * them together in the app with a short reply or one of the answers offered; the app reads the answers with its status.
 * An answer changes nothing in the books: the app then prepares the work, which waits like any other. Turning an answer
 * into a rule is the person's own `autorule.create`.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, requireAgentOperation, type AgentGrantContext, type AgentGrantRecord,
} from '../auth/agentGrant';
import { LEDGER_WRITER_ROLES, roleInWorkspace } from '../middleware/requireLedgerWriter';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { documentCurrency } from '../../lib/bookCurrency';
import {
  PARTNER_ANSWERS_PER_CALL, PARTNER_OPEN_QUESTIONS_MAX, PARTNER_QUESTIONS_ID, PARTNER_QUESTIONS_PER_CALL,
  type PartnerQuestion, type PartnerQuestionsView, type PartnerStatusView, type WaitingQuestions,
} from '../../lib/agentPartnerContract';
import { requirePartnerWriter, sha256 } from './agentPartner';
import { asItStands, ownRow, tellWaiting } from './agentWaiting';
import { writeServerAuditLog } from './auditLogService';
import { cutLongNumbers } from './partnerRecordView';
import { getTrustedAppUrl } from '../utils/urlHelper';

const KEPT = 200;
const id = z.string().trim().min(1).max(200);

export const partnerAskInput = z.object({
  questions: z.array(z.object({
    question: z.string().trim().min(5).max(500).describe('One plain question a person can answer in a few words.'),
    choices: z.array(z.object({
      label: z.string().trim().min(1).max(120),
      accountId: id.optional().describe('When the answer means "put it on this account": the id of that account in the books.'),
    }).strict()).max(8).optional().describe('Likely answers, so the person can press one instead of typing.'),
    bankLineId: id.optional().describe('The bank line the question is about; the person sees its date, text and amount.'),
  }).strict()).min(1).max(PARTNER_QUESTIONS_PER_CALL),
}).strict();

export const answerQuestionsInput = z.object({
  answers: z.array(z.object({
    grantId: id, id,
    answer: z.string().trim().max(500).optional(),
    accountId: id.optional(),
    skip: z.literal(true).optional(),
  }).strict().refine(row => row.skip || row.answer || row.accountId, 'Give an answer, or skip the question')).min(1).max(PARTNER_ANSWERS_PER_CALL),
}).strict();

/** The same words about the same bank line are the same question, whenever the app asks. */
const questionId = (grantId: string, question: string, bankLineId = '') =>
  `q_${sha256([grantId, question.toLowerCase().replace(/\s+/g, ' '), bankLineId].join('\u001f')).slice(0, 32)}`;

function reviewLink(workspaceId: string): string {
  const path = `/?${new URLSearchParams({ sandboxId: PARTNER_QUESTIONS_ID, workspaceId, draft: PARTNER_QUESTIONS_ID })}#sandbox-review`;
  try { return `${getTrustedAppUrl()}${path}`; } catch { return path; }
}

async function requireAccounts(db: Firestore, workspaceId: string, ids: Array<string | undefined>): Promise<void> {
  for (const accountId of new Set(ids.filter(value => value !== undefined))) {
    const account = await ownRow(db, 'chartAccounts', accountId, workspaceId);
    if (!account || account.isArchived) throw new AgentGrantRefused('That account is not in these books', 404, 'ACCOUNT_NOT_FOUND', { accountId });
  }
}

/** What the app may see of a question: never who answered it. */
const forApp = ({ answeredBy: _who, ...row }: PartnerQuestion): PartnerQuestion => row;

export async function partnerAskQuestions(db: Firestore, context: AgentGrantContext, raw: unknown, now = Date.now()): Promise<PartnerQuestionsView> {
  requireAgentOperation(context, 'drafts.prepare');
  requirePartnerWriter(context, 'This person’s role cannot prepare work');
  const parsed = partnerAskInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused(`Ask 1 to ${PARTNER_QUESTIONS_PER_CALL} questions, each in a few plain words`, 400, 'INVALID_INPUT', parsed.error.issues);
  const at = new Date(now).toISOString();
  await requireAccounts(db, context.workspaceId, parsed.data.questions.flatMap(row => (row.choices ?? []).map(choice => choice.accountId)));
  for (const { bankLineId } of parsed.data.questions) {
    if (bankLineId && !await ownRow(db, 'bankLines', bankLineId, context.workspaceId)) throw new AgentGrantRefused('That bank line is not in these books', 404, 'NOT_FOUND', { bankLineId });
  }
  const asked = new Map(parsed.data.questions.map(row => {
    const question = cutLongNumbers(row.question);
    const key = questionId(context.grant.id, question, row.bankLineId);
    return [key, {
      id: key, question, status: 'open', askedAt: at, ...(row.bankLineId ? { bankLineId: row.bankLineId } : {}),
      ...(row.choices?.length ? { choices: row.choices.map(choice => ({ ...choice, label: cutLongNumbers(choice.label) })) } : {}),
    } satisfies PartnerQuestion];
  }));
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  const done = new Set((await asItStands(db, context.workspaceId, context.grant.questions ?? [])).filter(({ row }) => row.status === 'not_needed').map(({ row }) => row.id));
  let rows: PartnerQuestion[] = []; let added = 0;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId || grant.status !== 'active') throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const kept = (grant.questions ?? []).map(row => (row.status === 'open' && done.has(row.id) ? { ...row, status: 'not_needed' as const } : row));
    const fresh = [...asked.values()].filter(row => !kept.some(old => old.id === row.id));
    const open = [...kept, ...fresh].filter(row => row.status === 'open');
    if (fresh.length && open.length > PARTNER_OPEN_QUESTIONS_MAX) {
      throw new AgentGrantRefused('Too many questions already wait for an answer. Read the answers first.', 409, 'WORK_REQUEST_LIMIT', { limit: PARTNER_OPEN_QUESTIONS_MAX });
    }
    // the oldest answered ones make room, never one that still waits
    const all = [...kept, ...fresh]; let over = all.length - KEPT;
    const next = all.filter(row => row.status === 'open' || over-- <= 0);
    rows = all.filter(row => asked.has(row.id)); added = fresh.length;
    if (fresh.length) tx.set(ref, { ...grant, questions: next }, { merge: false });
  });
  if (added) await tellWaiting(db, context.grant, context.workspace, {
    title: `${context.grant.clientName} has ${added === 1 ? 'a question' : `${added} questions`} for you`, message: 'You can answer them together. Nothing is recorded.',
  }, now);
  return { questions: (await asItStands(db, context.workspaceId, rows)).map(({ row }) => forApp(row)), reviewUrl: reviewLink(context.workspaceId), recorded: false };
}

/** All of a connection's questions as one status row, those that wait first. */
export async function questionsStatus(db: Firestore, context: AgentGrantContext): Promise<PartnerStatusView | null> {
  const rows = (await asItStands(db, context.workspaceId, context.grant.questions ?? [])).map(({ row }) => forApp(row));
  if (!rows.length) return null;
  const open = rows.filter(row => row.status === 'open');
  const latest = rows.flatMap(row => [row.askedAt, row.answeredAt ?? '']).sort(byCodeUnit).at(-1)!;
  return {
    id: PARTNER_QUESTIONS_ID, kind: 'questions', status: open.length ? 'awaiting_person_answer' : 'answered', reviewUrl: reviewLink(context.workspaceId),
    questions: [...open, ...rows.filter(row => row.status !== 'open').reverse()], createdAt: rows.at(-1)!.askedAt, updatedAt: latest,
  };
}

/** Who answers: the person the app works for, and the owners of the books. */
function mayAnswer(workspace: Record<string, unknown>, uid: string, grant: AgentGrantRecord, now: number): boolean {
  const role = roleInWorkspace(workspace, uid);
  return grant.status === 'active' && Date.parse(grant.expiresAt) > now && (role === 'owner' || (grant.personId === uid && LEDGER_WRITER_ROLES.includes(role)));
}

export async function waitingQuestions(db: Firestore, workspace: Record<string, unknown>, workspaceId: string, uid: string, now = Date.now()): Promise<WaitingQuestions[]> {
  const grants = (await db.collection(AGENT_GRANTS_COLLECTION).where('workspaceId', '==', workspaceId).get()).docs.map(doc => doc.data() as AgentGrantRecord)
    .filter(grant => mayAnswer(workspace, uid, grant, now) && (grant.questions ?? []).some(row => row.status === 'open'));
  const groups = await Promise.all(grants.map(async grant => ({
    grantId: grant.id, app: grant.clientName,
    questions: (await asItStands(db, workspaceId, (grant.questions ?? []).filter(row => row.status === 'open'))).filter(({ row }) => row.status === 'open')
      .map(({ row, line }) => ({
        id: row.id, question: row.question, askedAt: row.askedAt, ...(row.choices ? { choices: row.choices } : {}),
        ...(line ? { line: { date: String(line.date ?? ''), description: String(line.description ?? ''), ...(line.payee ? { payee: String(line.payee) } : {}), amountCents: Number(line.amountCents) || 0, currency: documentCurrency(line, workspace) } } : {}),
      })),
  })));
  return groups.filter(group => group.questions.length > 0);
}

/** Every answer the person gave, saved together. One that was answered on another screen meanwhile keeps its first answer. */
export async function answerQuestions(db: Firestore, workspace: Record<string, unknown>, workspaceId: string, person: { uid: string; email?: string }, raw: unknown, now = Date.now()): Promise<{ saved: string[] }> {
  const parsed = answerQuestionsInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Give an answer, or skip the question', 400, 'INVALID_INPUT', parsed.error.issues);
  const { answers } = parsed.data;
  await requireAccounts(db, workspaceId, answers.map(row => row.accountId));
  const at = new Date(now).toISOString();
  let saved: string[] = [];
  await db.runTransaction(async tx => {
    saved = [];
    const changed: Array<{ grant: AgentGrantRecord; questions: PartnerQuestion[]; count: number }> = [];
    for (const grantId of new Set(answers.map(row => row.grantId))) {
      const grant = (await tx.get(db.collection(AGENT_GRANTS_COLLECTION).doc(grantId))).data() as AgentGrantRecord | undefined;
      if (!grant || grant.workspaceId !== workspaceId || !mayAnswer(workspace, person.uid, grant, now)) throw new AgentGrantRefused('These questions are no longer there', 404, 'NOT_FOUND');
      const before = saved.length;
      const questions = (grant.questions ?? []).map(row => {
        const given = row.status === 'open' ? answers.find(answer => answer.grantId === grantId && answer.id === row.id) : undefined;
        if (!given) return row;
        saved.push(row.id);
        const reply = given.skip ? {} : { ...(given.answer ? { answer: given.answer } : {}), ...(given.accountId ? { accountId: given.accountId } : {}) };
        return { ...row, status: given.skip ? 'skipped' as const : 'answered' as const, ...reply, answeredAt: at, answeredBy: person.uid };
      });
      if (saved.length > before) changed.push({ grant, questions, count: saved.length - before });
    }
    for (const { grant, questions, count } of changed) {
      tx.set(db.collection(AGENT_GRANTS_COLLECTION).doc(grant.id), { ...grant, questions }, { merge: false });
      await writeServerAuditLog({
        workspaceId, uid: person.uid, ...(person.email ? { email: person.email } : {}), action: 'AGENT_QUESTIONS_ANSWERED', entityType: 'agentGrant', entityId: grant.id,
        details: { description: `Answered ${count === 1 ? 'a question' : `${count} questions`} from ${grant.clientName}` },
      }, { db, tx });
    }
  });
  return { saved };
}
