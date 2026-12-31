/**
 * OR-9 (docs/PLAN.md §23 step 1): a connected app tells us what is wrong, missing or unclear. It becomes an ordinary
 * support ticket of the person who connected the app, marked with the app's name: the person sees it under Support, and
 * gets our answer there. It changes nothing in the books.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { AGENT_GRANTS_COLLECTION, AgentGrantRefused, requireAgentOperation, type AgentGrantContext, type AgentGrantRecord } from '../auth/agentGrant';
import { redactForLogs } from '../../lib/logRedaction';
import { PARTNER_REPORTS_PER_DAY, type PartnerSupportReportView } from '../../lib/agentPartnerContract';
import { sha256 } from './agentPartner';
import { writeServerAuditLog } from './auditLogService';
import { cutLongNumbers } from './partnerRecordView';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);

export const partnerSupportReportInput = z.object({
  kind: z.enum(['problem', 'missing', 'unclear']).describe('problem = it does not work or a figure is wrong; missing = you could not do something the person asked for; unclear = an answer or description misled you.'),
  title: text(5, 150).describe('One short sentence.'),
  details: text(10, 3000).describe('What you tried, step by step, and what came back. Leave out names, amounts and text from the books; use a made-up example.'),
  expected: text(1, 1000).optional().describe('What you or the person expected instead.'),
  tool: text(1, 100).optional().describe('The tool, action or report it is about.'),
  correlationId: text(1, 100).optional().describe('The correlationId of the answer that was wrong, so we can find it.'),
}).strict();

const TAG = { problem: 'bug', missing: 'missing', unclear: 'unclear' } as const;
/** An app's own key or token, also between underscores, where the filter for the logs does not see it. */
const APP_KEY = /lf[a-z]{0,2}_[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g;
/** Secrets and long numbers never reach support, whatever the app writes. */
const clean = (value: string) => cutLongNumbers(redactForLogs(value.replace(APP_KEY, '[REDACTED]')));

export async function partnerReportToSupport(db: Firestore, context: AgentGrantContext, raw: unknown, now = Date.now()): Promise<PartnerSupportReportView> {
  requireAgentOperation(context, 'support.report');
  const parsed = partnerSupportReportInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Give the kind, a title and the details of what happened', 400, 'INVALID_INPUT', parsed.error.issues);
  const { kind, title, details, expected, tool, correlationId } = parsed.data;
  // The same report sent again, also on another day, is the same ticket.
  const id = `agent-${sha256([context.grant.id, kind, title.toLowerCase().replace(/\s+/g, ' '), details].join('\u001f')).slice(0, 40)}`;
  const at = new Date(now).toISOString();
  const day = at.slice(0, 10);
  const app = clean(context.grant.clientName).slice(0, 60);
  const body = [
    `Sent by the connected app "${app}" (${kind}).`, clean(details),
    ...(expected ? [`Expected: ${clean(expected)}`] : []), ...(tool ? [`About: ${clean(tool)}`] : []), ...(correlationId ? [`Request: ${clean(correlationId)}`] : []),
  ].join('\n\n');
  let created = false;
  await db.runTransaction(async tx => {
    created = false;
    const grantRef = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
    const ticketRef = db.collection('supportTickets').doc(id);
    const grant = (await tx.get(grantRef)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    if ((await tx.get(ticketRef)).exists) return;
    const count = grant.supportReports?.day === day ? grant.supportReports.count : 0;
    if (count >= PARTNER_REPORTS_PER_DAY) {
      throw new AgentGrantRefused(`This connection sent ${PARTNER_REPORTS_PER_DAY} reports today. Tell the person what is left, and send it tomorrow.`, 429, 'SUPPORT_REPORT_LIMIT', { limit: PARTNER_REPORTS_PER_DAY });
    }
    tx.set(grantRef, { ...grant, supportReports: { day, count: count + 1 } }, { merge: false });
    tx.set(ticketRef, {
      id, workspaceId: context.workspaceId, uid: context.personId, subject: `${app}: ${clean(title)}`.slice(0, 200), status: 'open', priority: 'normal',
      tags: ['connected app', TAG[kind]], createdAt: at, updatedAt: at, lastMessageAt: at, lastMessageBy: context.personId, unreadForUser: false, unreadForAdmin: true,
    });
    tx.set(db.collection('supportMessages').doc(`${id}-message`), {
      ticketId: id, workspaceId: context.workspaceId, authorUid: context.personId, authorRole: 'user', body, createdAt: at,
    });
    await writeServerAuditLog({
      workspaceId: context.workspaceId, uid: context.personId, action: 'SUPPORT_TICKET_OPENED', entityType: 'supportTickets', entityId: id,
      details: { description: `The connected app ${app} reported something to support` },
    }, { db, tx });
    created = true;
  });
  return { reportId: id, created, message: created ? 'Support has it. The person sees the report and the answer under Support.' : 'Support already has this report.' };
}
