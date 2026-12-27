/**
 * An email about an invoice, written by a connected app or an assistant, that goes out only when a person approves it (owner,
 * 27 Dec 2026). The person reads the address, the subject and the whole text first. It always goes to the address kept on the
 * customer, never to one the app gives, and it is on no list of what may be recorded without a person (recordingRules.ts).
 */
import { MAX_BODY, MAX_SUBJECT, unknownPlaceholders } from '../../../lib/emailTemplates';
import { againstPreference } from '../../../lib/delivery';
import { isEmailShape } from '../../../lib/textShape';
import { recordId, z } from '../../../lib/validation';
import type { AnyCommandDefinition, CommandContext, CommandDefinition } from '../../../server/commands/types';
import type { DocumentData } from '../../../server/db/firestore';
import { emailInvoice, isSuppressed } from '../../../server/services/documentEmailService';
import { isMailConfigured } from '../../../server/services/mailer';
import { deferEffects } from '../../../server/services/sandboxEffects';
import { CommandRefusal } from '../../../server/utils/commandExecutor';
import { requestPayloadHash } from '../../../server/utils/idempotency';
import { logger } from '../../../server/utils/logger';
import { getTrustedAppUrl } from '../../../server/utils/urlHelper';
import { tellApprovedEmailTrouble } from '../server/approvedEmails';
import { APPROVED_LINK, approvedInvoice, EmailSendError, invoiceEmailText, NOT_ISSUED, signatureForSending, todayOf } from '../server/invoiceEmailText';

export const invoiceEmailInput = z.object({
  invoiceId: recordId,
  template: z.enum(['invoice', 'reminder']).default('invoice').describe('invoice: the invoice itself; reminder: ask for what is late'),
  subject: z.string().trim().min(1).max(MAX_SUBJECT).optional().describe('left out: the words these books use'),
  body: z.string().trim().min(1).max(MAX_BODY).optional().describe('plain text, with {{customer}}, {{number}}, {{amount_due}}, {{due_date}}, {{days_overdue}}, {{company}} and {{link}} filled in when it is sent'),
}).strict();
type Input = z.output<typeof invoiceEmailInput>;
type Read = { exists: boolean; data(): unknown };

/** `basis`: what the person approved. Another address, amount or template is read again before it goes out. */
type Asked = { id: string; to: string; subject: string; text: string; shown: string[]; basis: string; invoice: string; held: boolean };

const NOT_SET_UP = 'Email is not set up yet, so nothing can be sent. Approve this after an owner has set it up.';
const NO_INVOICE = 'This invoice is not in the selected workspace.';
const NO_CUSTOMER = 'The customer of this invoice is not in the selected workspace.';
const refused = (message: string, status = 409, code = 'CONFLICT') => new CommandRefusal(message, status, code);
/** Letters that show nothing, or turn the direction of what follows: the person would approve something else than is sent. */
const HIDDEN = /[\u00ad\u061c\u200b\u2060-\u2064\u3164\ufeff\u202a-\u202e\u2066-\u2069]|[\u{e0000}-\u{e007f}]/u;
const LINK = /\{\{\s*link\s*\}\}/gi;
/** The real link is longer than the words that stand for it. */
const ROOM_FOR_LINK = 300;

function writtenEmail(ctx: Pick<CommandContext, 'workspace' | 'actor'>, input: Input, invoice: DocumentData, customer: DocumentData | undefined): Asked {
  if (NOT_ISSUED.has(String(invoice.status))) throw refused(invoice.status === 'draft' ? 'Save the invoice as final (not a draft) before sending it' : `The invoice is ${String(invoice.status)}`);
  const own = `${input.subject ?? ''} ${input.body ?? ''}`, strange = unknownPlaceholders(own).join(', ');
  if (strange) throw refused(`These words in brackets are not known: ${strange}`, 400, 'INVALID_INPUT');
  if (input.subject?.match(LINK) || (input.body?.match(LINK) ?? []).length > 1) throw refused('Put the link once, and only in the text.', 400, 'INVALID_INPUT');
  const to = String(customer?.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) throw refused('The customer has no valid email address');
  try {
    const { held } = signatureForSending(ctx.workspace, invoice, ctx.actor);
    const { message, facts, words } = invoiceEmailText({ workspace: ctx.workspace, invoice, customer, ...input, link: APPROVED_LINK });
    // the finished words, so a name on the record cannot hide any either
    if (HIDDEN.test(`${message.subject} ${message.text}`)) throw refused('The text holds hidden letters that a person cannot see. Write it without them.', 400, 'INVALID_INPUT');
    if (message.text.length > MAX_BODY - ROOM_FOR_LINK) throw refused('The email is too long. Write it shorter.', 400, 'INVALID_INPUT');
    if (input.template === 'reminder') {
      if (!(facts.outstandingCents > 0)) throw refused('Nothing is open on this invoice, so there is nothing to remind of.');
      if (!(facts.daysOverdue > 0)) throw refused('This invoice is not late yet, so no reminder is written.');
      const metadata = invoice.metadata as { lastReminderAt?: string } | undefined;
      if (String(metadata?.lastReminderAt || '').slice(0, 10) === facts.today) throw refused('A reminder for this invoice already went out today.');
    }
    const { subject, text } = message;
    return { id: input.invoiceId, to, subject, text, invoice: approvedInvoice(invoice), held, basis: requestPayloadHash([to, facts.outstandingCents, facts.currency, words]),
      shown: [`To: ${to}`, `Subject: ${subject}`, ...text.split('\n').filter(line => line.trim()), 'The invoice comes with it as a PDF, and a button opens it',
        ...(held ? ['Sending this also approves the invoice, which is over the approval limit'] : []),
        ...(againstPreference(customer as never) ? ['This customer asked for paper, not email'] : [])] };
  } catch (error) {
    if (error instanceof EmailSendError) throw refused(error.message, error.status);
    throw error;
  }
}

const emailTitle = (to: string) => `Email to ${to}`;

function own<T extends DocumentData>(ctx: Pick<CommandContext, 'workspaceId'>, found: Read, missing: string): T {
  const row = found.data() as T | undefined;
  if (!found.exists || row?.workspaceId !== ctx.workspaceId) throw refused(missing, 404, 'NOT_FOUND');
  return row as T;
}

/** One row in the send log for each invoice, kind and day, written with the yes: it keeps the same email from going out twice. */
const claimOf = (ctx: Pick<CommandContext, 'workspaceId'>, input: Input, day: string) =>
  `approved-${requestPayloadHash([ctx.workspaceId, input.invoiceId, input.template, day])}`;

/** The person approved it and it did not go: they are told, and the row says why. What did go is never called unsent. */
async function afterTrouble(ctx: CommandContext, claimId: string, number: string, invoiceId: string, error: unknown) {
  const why = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  const claim = ctx.db.collection('emailEvents').doc(claimId);
  const { event, attempt } = (await claim.get()).data() ?? {};
  if (event === 'sent') { logger.warn('approved email sent, its invoice not updated', { invoiceId, error: why }); return; }
  // stopped before the provider was asked: it may be approved again
  if (event === 'pending') await claim.update({ event: 'failed', error: why });
  await tellApprovedEmailTrouble(ctx.db, { workspaceId: ctx.workspaceId, invoiceId, number, claim: `${claimId}-${Number(attempt) || 1}`, unknown: event === 'ambiguous' || event === 'sending', why: error instanceof EmailSendError ? why : '' });
}

export const invoiceEmailCommand: CommandDefinition<typeof invoiceEmailInput, Asked> = {
  name: 'invoice.email', apiKeyScope: 'write:workspaces',
  // the scope is there because every command has one: a key is refused, as only a person may let an email go
  peopleOnly: true,
  input: invoiceEmailInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const invoice = own<DocumentData>(ctx, await tx.get(ctx.db.collection('invoices').doc(input.invoiceId)) as unknown as Read, NO_INVOICE);
    const customer = invoice.customerId ? own<DocumentData>(ctx, await tx.get(ctx.db.collection('customers').doc(String(invoice.customerId))) as unknown as Read, NO_CUSTOMER) : undefined;
    // the books as this draft leaves them: a name changed by an earlier step is in the words
    const workspace = ((await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data() ?? ctx.workspace) as Record<string, unknown>;
    const asked = writtenEmail({ workspace, actor: ctx.actor }, input, invoice, customer);
    const claimId = claimOf(ctx, input, todayOf(workspace)), claimRef = ctx.db.collection('emailEvents').doc(claimId);
    const number = String(invoice.number || input.invoiceId);
    if (ctx.db.sandboxId) {
      if (!isMailConfigured()) asked.shown.push(NOT_SET_UP);
    } else {
      if (!isMailConfigured()) throw refused(NOT_SET_UP, 503, 'EMAIL_NOT_SET_UP');
      if (await isSuppressed(ctx.db, asked.to)) throw refused(`${asked.to} bounced or reported an earlier email as spam; update the customer's email address`);
      const claim = (await tx.get(claimRef)).data();
      if (claim && claim.event !== 'failed' && claim.event !== 'retry-authorized') throw refused('An email like this for this invoice was already approved today.');
      tx.set(claimRef, {
        id: claimId, workspaceId: ctx.workspaceId, documentType: 'invoice', documentId: input.invoiceId, invoiceId: input.invoiceId, documentNumber: number, ...(invoice.customerId ? { customerId: String(invoice.customerId) } : {}),
        template: input.template, subject: asked.subject, recipient: asked.to, sentBy: ctx.actor, approved: true, event: 'pending', attempt: (Number(claim?.attempt) || 0) + 1, timestamp: new Date().toISOString(),
        ...(claim?.reconciledBy ? { reconciledBy: claim.reconciledBy } : {}),
        ...(claim?.reconciledAt ? { reconciledAt: claim.reconciledAt } : {}),
        ...(claim?.evidence ? { evidence: claim.evidence } : {}),
      });
    }
    deferEffects(ctx.db, [{ kind: 'email', action: 'invoice', target: asked.to }], ctx.afterCommit, async () => {
      try {
        await emailInvoice(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, baseUrl: getTrustedAppUrl(), to: asked.to, ...input, approved: { claimId, subject: asked.subject, text: asked.text, invoice: asked.invoice, held: asked.held } });
      } catch (error) {
        await afterTrouble(ctx, claimId, number, input.invoiceId, error);
      }
    });
    return asked;
  },
  async preview(ctx, input) {
    const invoice = own<DocumentData>(ctx, await ctx.db.collection('invoices').doc(input.invoiceId).get() as unknown as Read, NO_INVOICE);
    const customer = invoice.customerId ? own<DocumentData>(ctx, await ctx.db.collection('customers').doc(String(invoice.customerId)).get() as unknown as Read, NO_CUSTOMER) : undefined;
    const asked = writtenEmail(ctx, input, invoice, customer);
    return { title: emailTitle(asked.to), lines: asked.shown };
  },
  audit(input, result) {
    return { action: 'INVOICE_EMAIL_APPROVED', entityType: 'invoices', entityId: result.id, description: emailTitle(result.to), details: { template: input.template, subject: result.subject } };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Write an email to a customer about an invoice, or a reminder that it is late; it goes out only when a person approves it. Do not use it to make or change the invoice.',
    example: { invoiceId: 'inv_123', template: 'reminder', subject: 'Invoice {{number}} is late', body: 'Hello {{customer}},\n\n{{amount_due}} was due on {{due_date}}. You can see the invoice here:\n\n{{link}}\n\n{{company}}' },
    refusals: [
      { code: 'CONFLICT', when: 'The invoice is a draft, void or waits for an approval, nothing on it is late, the customer has no working email address, or one was already approved today.', next: 'Tell the person the reason. The address is kept on the customer.' },
      { code: 'EMAIL_NOT_SET_UP', when: 'A person approves it before email is set up.', next: 'Keep the draft and tell the person: it can be approved after an owner has set email up.' },
      { code: 'INVALID_INPUT', when: 'The text holds a word in brackets that is not known.', next: 'Use only the ones listed for the text.' },
      { code: 'NOT_FOUND', when: 'The invoice or its customer is not in this workspace.', next: 'Choose an invoice of this workspace.' },
    ],
  },
};

export const INVOICE_EMAIL_COMMANDS: AnyCommandDefinition[] = [invoiceEmailCommand];
