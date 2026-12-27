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
import { emailInvoice, isSuppressed, logEmailEvent } from '../../../server/services/documentEmailService';
import { isMailConfigured } from '../../../server/services/mailer';
import { notify } from '../../../server/services/notificationService';
import { deferEffects } from '../../../server/services/sandboxEffects';
import { CommandRefusal } from '../../../server/utils/commandExecutor';
import { requestPayloadHash } from '../../../server/utils/idempotency';
import { getTrustedAppUrl } from '../../../server/utils/urlHelper';
import { EmailSendError, invoiceEmailText, NOT_ISSUED, signatureForSending, todayOf } from '../server/invoiceEmailText';

export const invoiceEmailInput = z.object({
  invoiceId: recordId,
  template: z.enum(['invoice', 'reminder']).default('invoice').describe('invoice: the invoice itself; reminder: ask for what is late'),
  subject: z.string().trim().min(1).max(MAX_SUBJECT).optional().describe('left out: the words these books use'),
  body: z.string().trim().min(1).max(MAX_BODY).optional().describe('plain text, with {{customer}}, {{number}}, {{amount_due}}, {{due_date}}, {{days_overdue}}, {{company}} and {{link}} filled in when it is sent'),
}).strict();
type Input = z.output<typeof invoiceEmailInput>;
type Read = { exists: boolean; data(): unknown };

/** `basis`: what the person approved. Another address, amount or template is read again before it goes out. */
type Asked = { id: string; to: string; subject: string; shown: string[]; basis: string };

const NOT_SET_UP = 'Email is not set up yet, so nothing can be sent. Approve this after an owner has set it up.';
const NO_INVOICE = 'This invoice is not in the selected workspace.';
const NO_CUSTOMER = 'The customer of this invoice is not in the selected workspace.';
const refused = (message: string, status = 409, code = 'CONFLICT') => new CommandRefusal(message, status, code);

function writtenEmail(ctx: Pick<CommandContext, 'workspace' | 'workspaceId' | 'actor'>, input: Input, invoice: DocumentData, customer: DocumentData | undefined): Asked {
  if (NOT_ISSUED.has(String(invoice.status))) throw refused(invoice.status === 'draft' ? 'Save the invoice as final (not a draft) before sending it' : `The invoice is ${String(invoice.status)}`);
  const strange = unknownPlaceholders(`${input.subject ?? ''} ${input.body ?? ''}`).join(', ');
  if (strange) throw refused(`These words in brackets are not known: ${strange}`, 400, 'INVALID_INPUT');
  const to = String(customer?.email || '').trim().toLowerCase();
  if (!isEmailShape(to)) throw refused('The customer has no valid email address');
  try {
    signatureForSending(ctx.workspace, invoice, ctx.actor);
    const { message, facts, words } = invoiceEmailText({ workspace: ctx.workspace, invoice, customer, ...input, link: '[link to the invoice]' });
    if (input.template === 'reminder') {
      if (!(facts.outstandingCents > 0)) throw refused('Nothing is open on this invoice, so there is nothing to remind of.');
      if (!(facts.daysOverdue > 0)) throw refused('This invoice is not late yet, so no reminder is written.');
      const metadata = invoice.metadata as { lastReminderAt?: string } | undefined;
      if (String(metadata?.lastReminderAt || '').slice(0, 10) === facts.today) throw refused('A reminder for this invoice already went out today.');
    }
    const paper = againstPreference(customer as never);
    return { id: input.invoiceId, to, subject: message.subject, basis: requestPayloadHash([to, facts.outstandingCents, facts.currency, words]),
      shown: [`To: ${to}`, `Subject: ${message.subject}`, ...message.text.split('\n').filter(line => line.trim()), 'The invoice is attached as a PDF', ...(paper ? ['This customer asked for paper, not email'] : [])] };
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

/** The person approved it and it did not go: they are told, and it stands in the invoice's own list of emails. */
async function tellNotSent(ctx: CommandContext, input: Input, asked: Asked, number: string, error: unknown) {
  const why = error instanceof Error ? error.message : String(error);
  // what the provider answered (502) is in the list already
  if (!(error instanceof EmailSendError && error.status === 502)) {
    await logEmailEvent(ctx.db, { workspaceId: ctx.workspaceId, documentType: 'invoice', documentId: input.invoiceId, invoiceId: input.invoiceId, template: input.template, subject: asked.subject, recipient: asked.to, sentBy: ctx.actor, event: 'failed', error: why.slice(0, 300) });
  }
  await notify(ctx.db, { workspaceId: ctx.workspaceId, workspace: ctx.workspace, kind: 'email.not_sent', title: `The email about invoice ${number} was not sent`, message: why.slice(0, 300), eventKey: `email.not_sent:${input.invoiceId}:${new Date().toISOString()}`, recordId: input.invoiceId });
}

export const invoiceEmailCommand: CommandDefinition<typeof invoiceEmailInput, Asked> = {
  name: 'invoice.email', apiKeyScope: 'write:workspaces',
  // the scope is there because every command has one: a key is refused, as only a person may let an email go
  peopleOnly: true,
  input: invoiceEmailInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('invoices').doc(input.invoiceId);
    const invoice = own<DocumentData>(ctx, await tx.get(ref) as unknown as Read, NO_INVOICE);
    const customer = invoice.customerId ? own<DocumentData>(ctx, await tx.get(ctx.db.collection('customers').doc(String(invoice.customerId))) as unknown as Read, NO_CUSTOMER) : undefined;
    const asked = writtenEmail(ctx, input, invoice, customer);
    // two emails of one kind approved together, or by two people at once, are one
    const day = todayOf(ctx.workspace), stamp = `${input.template}:${day}`;
    if ((invoice.metadata as { emailApproved?: string } | undefined)?.emailApproved === stamp) throw refused('An email like this for this invoice was already approved today.');
    if (!ctx.db.sandboxId) {
      if (!isMailConfigured()) throw refused(NOT_SET_UP, 503, 'EMAIL_NOT_SET_UP');
      if (await isSuppressed(ctx.db, asked.to)) throw refused(`${asked.to} bounced or reported an earlier email as spam; update the customer's email address`);
    } else if (!isMailConfigured()) asked.shown.push(NOT_SET_UP);
    tx.update(ref, { metadata: { ...(invoice.metadata as object | undefined ?? {}), emailApproved: stamp } });
    const number = String(invoice.number || input.invoiceId);
    deferEffects(ctx.db, [{ kind: 'email', action: 'invoice', target: asked.to }], ctx.afterCommit, async () => {
      try {
        await emailInvoice(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, baseUrl: getTrustedAppUrl(), to: asked.to, ...input });
      } catch (error) {
        await tellNotSent(ctx, input, asked, number, error);
        // so it can be approved again once the reason is gone
        const now = (await ref.get()).data();
        if (now?.metadata?.emailApproved === stamp) await ref.update({ metadata: { ...now.metadata, emailApproved: null } });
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
      { code: 'EMAIL_NOT_SET_UP', when: 'A person approves it before email is set up for LedgerFlow.', next: 'Keep the draft and tell the person: it can be approved after an owner has set email up.' },
      { code: 'INVALID_INPUT', when: 'The text holds a word in brackets that is not known.', next: 'Use only the ones listed for the text.' },
      { code: 'NOT_FOUND', when: 'The invoice or its customer is not in this workspace.', next: 'Choose an invoice of this workspace.' },
    ],
  },
};

export const INVOICE_EMAIL_COMMANDS: AnyCommandDefinition[] = [invoiceEmailCommand];
