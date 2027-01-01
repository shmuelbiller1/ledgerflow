import { WRITERS, ACCOUNTANTS, OWNERS } from './types';
import type { WorkspaceBranding } from '../../lib/brandingConstants';
import { id200, optionalBool, nonempty, optionalAny, nonnegativeSafeInteger, optionalId200, optionalText200, z } from '../../lib/validation';
import { viewerForbidden, bookkeeperForbidden } from './sharedRefusals';
/**
 * Workspace housekeeping that changes records but posts nothing: merging two accounts or two contacts,
 * removing a contact nothing refers to, saving or removing a journal template, turning on two-step login
 * for everyone and the two-person rule, and previewing or sending a scheduled report.
 *
 * Every one of these already had its work in a service — `accountMergeService`,
 * `contactMergeService`, `twoStepPolicyService`, `scheduledReportService` — so the command is the
 * registered door in front of it: a name, a schema, the roles, a read-only preview and the runner's
 * workspace and role checks in one order. None declares `dated`: nothing here posts an entry, and a
 * merge's own service checks the periods of the records it moves.
 *
 * The two merges have a preview address of their own that writes nothing (`POST …/merge/preview`), and
 * they are one-way in practice (a merge cannot be told apart from records that were always one), so
 * `inverse()` is null throughout.
 */
import crypto from 'crypto';

import { mergeAccounts, previewAccountMerge } from '../services/accountMergeService';
import { deleteContact, mergeContacts } from '../services/contactMergeService';
import { withLabelFamily } from '../../areas/accounting/server/labelFamilies';
import { setRequireTwoStep, setTwoPersonRule } from '../services/twoStepPolicyService';
import { previewSchedule, sendScheduleNow } from '../services/scheduledReportService';
import { createPortalLink, revokePayLink, revokePortalLink } from '../services/customerPortalService';
import { createSignLink } from '../services/estimateSignService';
import { todayIn } from '../services/postingContextLoader';
import { commandStageId } from '../db/pg/commandStage';
import { writeServerAuditLog } from '../services/auditLogService';
import { JOURNAL_TEMPLATE_KIND, MAX_TEMPLATE_LINES, templateProblem, type JournalTemplate } from '../../lib/journalTemplates';
import { contactsLookAlike } from '../../lib/contactLikeness';
import type { AnyCommandDefinition, CommandContext, CommandDefinition } from './types';

const customerMissing = { code: 'NOT_FOUND', when: 'The customer is not in this workspace.', next: 'Reload the customer list.' };

const id = id200;
const identity = z.object({ workspaceId: optionalId200 });

// --------------------------------------------------------------------------- account.merge

const accountMergeFields = z.object({ fromId: id, intoId: id }).strict();

export const accountMergeInput = identity.merge(accountMergeFields).strict();

export const accountMergeCommand: CommandDefinition<typeof accountMergeInput, Record<string, unknown>> = {
  name: 'account.merge', apiKeyScope: 'write:workspaces', peopleOnly: true,
  input: accountMergeInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx, input) {
    return mergeAccounts(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, fromId: input.fromId, intoId: input.intoId,
    }, { tx, afterCommit: work => ctx.afterCommit(work) }) as unknown as Record<string, unknown>;
  },
  async preview(_ctx, input) {
    return {
      title: `Merge account ${input.fromId} into ${input.intoId}`,
      lines: ['Every record that used the first account is moved to the second', 'The first account is then removed; this cannot be undone'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Merge two chart accounts, moving everything the first one holds into the second and removing it; do not use it to correct one entry — that is a journal edit.',
    example: { fromId: 'acc_old', intoId: 'acc_new' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'An account is missing, or the two are the same.', next: 'Name the account to move from and the one to keep.' },
      { code: 'CONFLICT', when: 'One of the accounts is locked, is the workspace bank account, or a record it holds is in a closed period.', next: 'Reopen the period or pick another account.' },
      bookkeeperForbidden,
    ],
  },
};

export const accountMergePreviewCommand: CommandDefinition<typeof accountMergeInput, Record<string, unknown>> = {
  ...accountMergeCommand,
  name: 'account.mergepreview', apiKeyScope: 'write:workspaces', peopleOnly: true,
  async handler(ctx, _tx, input) {
    return previewAccountMerge(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, fromId: input.fromId, intoId: input.intoId,
    }) as unknown as Record<string, unknown>;
  },
  audit() { return null; },
  describe: {
    ...accountMergeCommand.describe,
    sentence: 'Say what merging two chart accounts would change, without changing anything; run account.merge to do it.',
  },
};

// --------------------------------------------------------------------------- contact.merge / contact.delete

const contactSide = z.enum(['customer', 'vendor']);

export const contactMergeInput = identity.extend({
  side: contactSide, keepId: id, mergeId: id,
  /** Needed when the two share no name, email or tax number (they look like two different companies). */
  confirmSameBusiness: optionalBool,
}).strict();

export const contactMergeCommand: CommandDefinition<typeof contactMergeInput, Record<string, unknown>> = {
  name: 'contact.merge', apiKeyScope: 'write:workspaces', peopleOnly: true,
  input: contactMergeInput,
  roles: ACCOUNTANTS,
  async handler(ctx, tx, input) {
    return mergeContacts(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, side: input.side, keepId: input.keepId, mergeId: input.mergeId,
      confirmSameBusiness: input.confirmSameBusiness,
    }, tx) as Promise<Record<string, unknown>>;
  },
  async preview(ctx, input) {
    const collection = input.side === 'vendor' ? 'vendors' : 'customers';
    const read = async (contactId: string) => {
      const data = (await ctx.db.collection(collection).doc(contactId).get()).data();
      return data && data.workspaceId === ctx.workspaceId ? data : undefined;
    };
    const [keep, dup] = await Promise.all([read(input.keepId), read(input.mergeId)]);
    const different = keep && dup && !contactsLookAlike(keep, dup);
    return {
      title: `Merge the ${input.side} ${String(dup?.name || input.mergeId)} into ${String(keep?.name || input.keepId)}`,
      lines: [
        ...(different ? [`Warning: these share no name, email or tax number, so they look like two different companies.${input.confirmSameBusiness ? ' confirmSameBusiness is set — verify they are the same business before accepting.' : ' The merge will be refused unless the person confirms they are the same business.'}`] : []),
        'Invoices, bills, payments and the balance move to the one that is kept', 'The other is removed; this cannot be undone',
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Merge two duplicate customers or vendors into the one to keep, moving their documents and balance; do not use it to correct a name — edit the contact.',
    example: { side: 'customer', keepId: 'cus_1', mergeId: 'cus_2' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The side is not customer or vendor, or an id is missing.', next: 'Name the side and both ids.' },
      { code: 'CONFLICT', when: 'The two are the same record, or one is referred to by something a merge cannot move, or they share no name, email or tax number and the person has not confirmed they are the same business.', next: 'Pick the record to keep, or ask the person to confirm they are the same business (confirmSameBusiness).' },
      bookkeeperForbidden,
    ],
  },
};

// `checkOnly` is the address's ?check=1: may this be deleted? Nothing is deleted, so it changes the
// answer only, never the permission (the same roles delete for real).
export const contactDeleteInput = identity.extend({ side: contactSide, id, checkOnly: optionalBool }).strict();

export const contactDeleteCommand: CommandDefinition<typeof contactDeleteInput, Record<string, unknown>> = {
  name: 'contact.delete', apiKeyScope: 'write:workspaces', peopleOnly: true,
  input: contactDeleteInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    // the address also answers "may this be deleted?" (?check=1) without deleting; the handler keeps
    // that choice, because it only changes the answer, not the permission
    const checkOnly = Boolean(input.checkOnly);
    await deleteContact(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, side: input.side, id: input.id, checkOnly,
    }, tx);
    return checkOnly ? { deletable: true } : {};
  },
  async preview(_ctx, input) {
    return { title: `Delete the ${input.side} ${input.id}`, lines: ['Only a contact that nothing refers to can be deleted', 'If anything refers to it, the answer says what does'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Delete a customer or vendor that nothing refers to; do not use it to remove one that has documents — merge it into another instead.',
    example: { side: 'vendor', id: 'ven_1' },
    refusals: [
      { code: 'CONFLICT', when: 'A document, payment or balance still refers to the contact.', next: 'Merge it into another contact, or remove what refers to it first.' },
      { code: 'NOT_FOUND', when: 'No such customer or vendor in this workspace.', next: 'Reload the list.' },
      viewerForbidden,
    ],
  },
};

// --------------------------------------------------------------------------- journal template save / remove

const MAX_LINES = MAX_TEMPLATE_LINES;
const cents = nonnegativeSafeInteger;

export const journalTemplateSaveInput = identity.extend({
  name: z.string().max(60),
  description: optionalText200,
  adjusting: optionalBool,
  lines: z.array(z.object({
    accountId: nonempty.max(127),
    debitCents: cents,
    creditCents: cents,
    dimensions: z.record(z.string().max(64), z.string().max(120)).optional(),
  }).strict()).max(MAX_LINES),
}).strict();

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

export const journalTemplateSaveCommand: CommandDefinition<typeof journalTemplateSaveInput, Record<string, unknown>> = {
  name: 'journaltemplate.save', apiKeyScope: 'write:transactions',
  input: journalTemplateSaveInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    const accounts = await tx.get(ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId));
    // the template's own rule (balanced, at least two lines, every account in this workspace), in its words
    const problem = templateProblem(input, new Set(accounts.docs.map(doc => doc.id)));
    if (problem) throw Object.assign(new Error(problem), { status: 400 });
    const existingDocs = await tx.get(ctx.db.collection('documents').where('workspaceId', '==', ctx.workspaceId).where('kind', '==', JOURNAL_TEMPLATE_KIND));
    const existing = existingDocs.docs.map(doc => ({ ...(doc.data() as JournalTemplate), id: doc.id })).sort((a, b) => a.name.localeCompare(b.name)).find(template => sameName(template.name, input.name));
    const now = new Date().toISOString();
    const templateId = existing?.id || commandStageId(ctx.db, 'documents', () => `jt_${crypto.randomBytes(8).toString('hex')}`);
    const template: JournalTemplate = {
      id: templateId, workspaceId: ctx.workspaceId, kind: JOURNAL_TEMPLATE_KIND,
      name: input.name.trim(), description: (input.description || '').trim(), adjusting: Boolean(input.adjusting),
      lines: input.lines, createdBy: existing?.createdBy || ctx.actor, createdAt: existing?.createdAt || now, updatedAt: now,
    };
    {
      tx.set(ctx.db.collection('documents').doc(templateId), template);
      await writeServerAuditLog({
        workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email,
        action: existing ? 'journalTemplate.replaced' : 'journalTemplate.saved',
        entityType: 'journalTemplates', entityId: templateId,
        details: { description: `${existing ? 'Replaced' : 'Saved'} the journal template "${template.name}" (${template.lines.length} lines)`, name: template.name },
      }, { db: ctx.db, tx });
    }
    return { template, replaced: Boolean(existing), previousTemplate: existing };
  },
  async preview(_ctx, input) {
    return {
      title: `Save the journal template "${input.name.trim()}"`,
      lines: [`${input.lines.length} ${input.lines.length === 1 ? 'line' : 'lines'}`, 'A template posts nothing; it only fills the journal form'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save a journal-entry template under a name, replacing one of the same name; do not use it to post — a template only fills the form.',
    example: { name: 'Monthly depreciation', lines: [{ accountId: 'acc_exp', debitCents: 10000, creditCents: 0 }, { accountId: 'acc_acc', debitCents: 0, creditCents: 10000 }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The lines do not balance, there are fewer than two, or an account is not in this workspace.', next: 'Balance the lines and use this workspace\'s accounts.' },
      viewerForbidden,
    ],
  },
};

export const journalTemplateRemoveInput = identity.extend({ templateId: id }).strict();

export const journalTemplateRemoveCommand: CommandDefinition<typeof journalTemplateRemoveInput, Record<string, unknown>> = {
  name: 'journaltemplate.remove', apiKeyScope: 'write:transactions',
  input: journalTemplateRemoveInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('documents').doc(input.templateId);
    const removed = await (async () => {
      const snap = await tx.get(ref);
      const template = snap.exists ? snap.data() as Partial<JournalTemplate> : undefined;
      if (!template || template.workspaceId !== ctx.workspaceId || template.kind !== JOURNAL_TEMPLATE_KIND) return false;
      tx.delete(ref);
      await writeServerAuditLog({
        workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, action: 'journalTemplate.removed',
        entityType: 'journalTemplates', entityId: input.templateId,
        details: { description: `Removed the journal template "${template.name || input.templateId}"`, name: template.name || null },
      }, { db: ctx.db, tx });
      return template;
    })();
    // the handler's 404, in its words
    if (!removed) throw Object.assign(new Error('That template is not in this workspace (already removed?)'), { status: 404 });
    return { template: removed };
  },
  async preview(_ctx, input) {
    return { title: `Remove the journal template ${input.templateId}`, lines: ['Templates post nothing, so no entry changes'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Remove a saved journal template; nothing in the books changes, because a template only filled the form.',
    example: { templateId: 'jt_1a2b3c4d5e6f7a8b' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The template is not in this workspace, or was already removed.', next: 'Reload the template list.' },
      viewerForbidden,
    ],
  },
};

// --------------------------------------------------------------------------- security.two-step / security.two-person

export const twoStepInput = identity.extend({ required: z.boolean() }).strict();

export const twoStepCommand: CommandDefinition<typeof twoStepInput, Record<string, unknown>> = {
  name: 'security.twostep', apiKeyScope: 'write:workspaces',
  input: twoStepInput,
  roles: OWNERS,
  peopleOnly: true,
  allowPlatformAdmin: true,
  async handler(ctx, _tx, input) {
    return setRequireTwoStep(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, aal: ctx.user.aal, required: input.required,
    }) as Promise<Record<string, unknown>>;
  },
  async preview(_ctx, input) {
    return {
      title: input.required ? 'Require two-step login for everyone' : 'Stop requiring two-step login',
      lines: ['Every member of this workspace is affected', 'Someone who has not set up an authenticator must do so before their next sign-in'],
    };
  },
  audit() { return null; },
  inverse(input) { return { command: 'security.twostep', input: { required: !input.required } }; },
  risk: 'high',
  describe: {
    sentence: 'Require (or stop requiring) two-step login for everyone in the workspace; do not use it to turn on your own second factor — that is your account settings.',
    example: { required: true },
    refusals: [
      { code: 'FORBIDDEN', when: 'The caller is not an owner, or has not confirmed two-step login themselves.', next: 'Ask an owner who signs in with two steps.' },
    ],
  },
};

export const twoPersonInput = identity.extend({ on: z.boolean() }).strict();

export const twoPersonCommand: CommandDefinition<typeof twoPersonInput, Record<string, unknown>> = {
  name: 'security.twoperson', apiKeyScope: 'write:workspaces',
  input: twoPersonInput,
  roles: OWNERS,
  peopleOnly: true,
  allowPlatformAdmin: true,
  async handler(ctx, _tx, input) {
    return setTwoPersonRule(ctx.db, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, aal: ctx.user.aal, on: input.on,
    }) as Promise<Record<string, unknown>>;
  },
  async preview(_ctx, input) {
    return {
      title: input.on ? 'Turn on the two-person rule' : 'Turn off the two-person rule',
      lines: ['A payment or pay run must then be prepared by one person and approved by another', 'Whoever prepares it can no longer approve it'],
    };
  },
  audit() { return null; },
  inverse(input) { return { command: 'security.twoperson', input: { on: !input.on } }; },
  risk: 'high',
  describe: {
    sentence: 'Turn the two-person rule on or off, so that whoever prepares a payment or pay run cannot also approve it; do not use it to approve one — that is the approve command.',
    example: { on: true },
    refusals: [{ code: 'FORBIDDEN', when: 'The caller is not an owner.', next: 'Ask a workspace owner.' }],
  },
};

// --------------------------------------------------------------------------- portal and signing links

/**
 * A customer's portal link and an estimate's signing link are both a secret the server mints for
 * someone outside the workspace. Making one is a write — it grants access to a page — and putting it
 * away is the inverse, so this is the one pair in this batch that undoes cleanly. Neither can be
 * answered from a preview: the link is what the record holds, and reading it twice would mail the same
 * address a link that was never saved.
 */
export const portalLinkCreateInput = identity.extend({ customerId: id, worldId: id.optional() }).strict();

export const portalLinkCreateCommand: CommandDefinition<typeof portalLinkCreateInput, Record<string, unknown>> = {
  name: 'portal.linkcreate', apiKeyScope: 'write:workspaces',
  input: portalLinkCreateInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    return createPortalLink(ctx.db, {
      workspaceId: ctx.workspaceId, customerId: input.customerId, uid: ctx.actor, email: ctx.email, worldId: input.worldId,
    }, tx) as Promise<Record<string, unknown>>;
  },
  async preview(_ctx, input) {
    return {
      title: `Make a portal link for customer ${input.customerId}`,
      lines: ['The customer can see their invoices, estimates and balance without signing in', 'Anyone holding the link can see them until it is turned off'],
    };
  },
  audit() { return null; },
  inverse(input) { return { command: 'portal.linkrevoke', input: { customerId: input.customerId } }; },
  risk: 'normal',
  describe: {
    sentence: 'Mint the private link a customer uses to see their own invoices and balance; do not send it to anyone but that customer — it is a way into their account.',
    example: { customerId: 'cus_1' },
    refusals: [
      customerMissing,
      viewerForbidden,
    ],
  },
};

export const portalLinkRevokeInput = identity.extend({ customerId: id }).strict();

export const portalLinkRevokeCommand: CommandDefinition<typeof portalLinkRevokeInput, Record<string, unknown>> = {
  name: 'portal.linkrevoke', apiKeyScope: 'write:workspaces',
  input: portalLinkRevokeInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    await revokePortalLink(ctx.db, { workspaceId: ctx.workspaceId, customerId: input.customerId, uid: ctx.actor, email: ctx.email }, tx);
    return {};
  },
  async preview(_ctx, input) {
    return { title: `Turn off the portal link for customer ${input.customerId}`, lines: ['The link stops working immediately', 'A new one can be made later'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Turn off a customer\'s portal link so it stops working; do not use it to hide an invoice — void or correct the invoice instead.',
    example: { customerId: 'cus_1' },
    refusals: [
      customerMissing,
      viewerForbidden,
    ],
  },
};

export const invoicePayLinkRevokeInput = identity.extend({ invoiceId: id }).strict();

export const invoicePayLinkRevokeCommand: CommandDefinition<typeof invoicePayLinkRevokeInput, Record<string, unknown>> = {
  name: 'invoice.paylinkrevoke', apiKeyScope: 'write:workspaces',
  input: invoicePayLinkRevokeInput,
  roles: WRITERS,
  async handler(ctx, tx, input) {
    await revokePayLink(ctx.db, { workspaceId: ctx.workspaceId, invoiceId: input.invoiceId, uid: ctx.actor, email: ctx.email }, tx);
    return {};
  },
  async preview(_ctx, input) {
    return { title: `Turn off the payment link for invoice ${input.invoiceId}`, lines: ['The link stops working immediately', 'A new one can be made later'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Turn off an invoice\'s public payment link so it stops working; do not use it to void or correct the invoice itself.',
    example: { invoiceId: 'inv_1' },
    refusals: [
      { code: 'NOT_FOUND', when: 'No such invoice in this workspace.', next: 'Reload the invoice list.' },
      viewerForbidden,
    ],
  },
};

export const signLinkCreateInput = identity.extend({ estimateId: id }).strict();

export const signLinkCreateCommand: CommandDefinition<typeof signLinkCreateInput, Record<string, unknown>> = {
  name: 'estimate.signlink',
  input: signLinkCreateInput,
  apiKeyScope: 'write:workspaces',
  roles: WRITERS,
  async handler(ctx, tx, input) {
    const today = todayIn(typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : undefined);
    return createSignLink(ctx.db, {
      workspaceId: ctx.workspaceId, estimateId: input.estimateId, uid: ctx.actor, email: ctx.email,
    }, today, tx) as Promise<Record<string, unknown>>;
  },
  async preview(_ctx, input) {
    return {
      title: `Make a signing link for estimate ${input.estimateId}`,
      lines: ['The customer can read the estimate and sign it once', 'Signing records who signed, when, and from where'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Mint the private link a customer uses to read and sign one estimate; do not use it to send an invoice — invoices have their own send.',
    example: { estimateId: 'est_1' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The estimate is not in this workspace, or is not one that can be signed.', next: 'Reload the estimate.' },
      viewerForbidden,
    ],
  },
};

// --------------------------------------------------------------------------- workspace branding

export const brandingSaveInput = identity.extend({
  /** validated by the branding schema itself, so an issue's own sentence reaches the screen */
  branding: z.unknown(),
}).loose();

function namesHowToPay(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 6) return false;
  if (Array.isArray(value)) return value.some(item => namesHowToPay(item, depth + 1));
  return Object.entries(value as Record<string, unknown>).some(([key, inner]) => key === 'howToPay' || namesHowToPay(inner, depth + 1));
}

function assertBrandingPaymentAuthority(ctx: Pick<CommandContext, 'role'>, input: unknown): void {
  if (namesHowToPay(input) && ctx.role !== 'owner') {
    throw Object.assign(new Error('Only a workspace owner can change the payment details printed on invoices.'), { status: 403, code: 'ROLE_REQUIRED' });
  }
}

export const brandingSaveCommand: CommandDefinition<typeof brandingSaveInput, { branding: unknown }> = {
  name: 'workspace.branding', apiKeyScope: 'write:workspaces', peopleOnly: true,
  input: brandingSaveInput,
  roles: ACCOUNTANTS,
  async authorizeInput(ctx, input) {
    assertBrandingPaymentAuthority(ctx, input);
  },
  async handler(ctx, tx, input) {
    const { BrandingSchema } = await import('../../lib/branding');
    const { compactBranding, howToPayChange, keepUnmentioned } = await import('../services/brandingService');
    const parsed = BrandingSchema.safeParse(input.branding);
    // the address answered a malformed body with the first issue's own sentence; the route still does
    if (!parsed.success) throw parsed.error;
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const stored = (await tx.get(ref)).data()?.branding;
    const branding = keepUnmentioned(input.branding, compactBranding(parsed.data), stored);
    const payment = howToPayChange(stored, branding);
    if (payment && ctx.role !== 'owner') {
      throw Object.assign(new Error('Only a workspace owner can change the payment details printed on invoices.'), { status: 403, code: 'ROLE_REQUIRED' });
    }
    tx.update(ref, { branding, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email || '',
      action: 'BRANDING_UPDATED', entityType: 'workspace', entityId: ctx.workspaceId,
      details: {
        description: payment ? 'Document branding changed, with the payment details on invoices' : 'Document branding changed',
        ...payment,
        ...(branding.companyName ? { companyName: branding.companyName } : {}),
        logo: Boolean(branding.logoDataUrl), color: branding.color || null, termsFor: Object.keys(branding.terms || {}),
      },
    }, { db: ctx.db, tx });
    return { branding };
  },
  async preview(_ctx, input) {
    const branding = (input.branding || {}) as { logoDataUrl?: unknown; color?: unknown };
    return {
      title: 'Save the document branding',
      lines: [branding.logoDataUrl ? 'With the uploaded logo' : 'Without a logo', 'It applies to every invoice, estimate and statement made from now on'],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Save the logo, colour, address, footer and payment terms printed on documents; it changes what documents look like, never what they say.',
    example: { branding: { color: '#1F6FEB', footer: 'Thank you' } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The logo is too large or not an image, the colour is not a hex colour, or a field is not one of the branding fields.', next: 'Fix the field the answer names.' },
      bookkeeperForbidden,
    ],
  },
};

// --------------------------------------------------------------------------- report schedule preview / send-now

export const reportSchedulePreviewInput = identity.extend({
  report: optionalAny,
  frequency: optionalAny,
}).loose();

export const reportSchedulePreviewCommand: CommandDefinition<typeof reportSchedulePreviewInput, Record<string, unknown>> = {
  name: 'reportschedule.preview', apiKeyScope: 'write:workspaces',
  input: reportSchedulePreviewInput,
  roles: ACCOUNTANTS,
  async handler(ctx, _tx, input) {
    return previewSchedule(ctx.db, {
      workspaceId: ctx.workspaceId, report: input.report, frequency: input.frequency,
    }) as Promise<Record<string, unknown>>;
  },
  async preview() {
    return { title: 'Show the email a schedule would send', lines: ['Nothing is sent and nothing is saved'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Show the report email a schedule would send, before it is saved; nothing is sent.',
    example: { report: 'pl', frequency: 'monthly' },
    refusals: [bookkeeperForbidden],
  },
};

export const reportScheduleSendInput = identity.extend({ scheduleId: id }).strict();

export const reportScheduleSendCommand: CommandDefinition<typeof reportScheduleSendInput, Record<string, unknown>> = {
  name: 'reportschedule.send', apiKeyScope: 'write:workspaces',
  input: reportScheduleSendInput,
  roles: ACCOUNTANTS,
  // a transaction that is tried again must not send the email again: what is sent stays with the request
  async prepare() { return {}; },
  async handler(ctx, _tx, input) {
    const once = ctx.prepared as { sent?: Promise<Record<string, unknown>> };
    once.sent ??= sendScheduleNow(ctx.db, { workspaceId: ctx.workspaceId, scheduleId: input.scheduleId });
    return once.sent;
  },
  async preview(_ctx, input) {
    return { title: `Send the scheduled report ${input.scheduleId} now`, lines: ['It goes to the people on the schedule, now, in addition to its usual time'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Send a scheduled report now, in addition to its own time; do not use it to re-send one that already went — check the schedule first.',
    example: { scheduleId: 'sched_1' },
    refusals: [
      { code: 'NOT_FOUND', when: 'No schedule with that id in this workspace.', next: 'Reload the schedules.' },
      bookkeeperForbidden,
    ],
  },
};

export const brandingProfilesSaveInput = identity.extend({
  /** { labels: { "dimension:node": branding } }; each label's branding is checked by the branding schema */
  profiles: optionalAny,
  /** or one label: its key, its new branding (empty or null removes it), and what the editor saw (stale check) */
  label: optionalText200,
  branding: optionalAny,
  expected: optionalAny,
}).loose();

/**
 * AUP-01: per-label branding (workspace.brandingProfiles). Each label key is "dimension:node" and its value is a
 * branding override checked by the same schema as the books' branding; PDFs for documents on that label (or a
 * label under it) use it, and the books' branding fills in what it leaves blank. workspace.branding is untouched.
 */
export const brandingProfilesSaveCommand: CommandDefinition<typeof brandingProfilesSaveInput, { profiles: unknown }> = {
  name: 'workspace.brandingprofiles', apiKeyScope: 'write:workspaces', peopleOnly: true,
  input: brandingProfilesSaveInput,
  roles: ACCOUNTANTS,
  async authorizeInput(ctx, input) {
    assertBrandingPaymentAuthority(ctx, input);
  },
  async handler(ctx, tx, input) {
    const { BrandingSchema } = await import('../../lib/branding');
    const { compactBranding, howToPayChange, keepUnmentioned } = await import('../services/brandingService');
    const { brandingProfilesProblem } = await import('../../lib/entityBranding');
    const checked = (key: string, value: unknown) => {
      const parsed = BrandingSchema.safeParse(value);
      if (!parsed.success) throw Object.assign(new Error(`${key}: ${parsed.error.issues[0]?.message || 'check the branding fields'}`), { status: 400, code: 'INVALID_INPUT' });
      return compactBranding(parsed.data);
    };
    const invalid = (problem: string | null) => { if (problem) throw Object.assign(new Error(problem), { status: 400, code: 'INVALID_INPUT' }); };
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    // one label at a time ({ label, branding, expected }) is read and changed inside one transaction, so two people
    // saving different labels keep both; the whole-map form ({ profiles }) still replaces everything
    const profiles = await (async (t: typeof tx) => {
      const books = (await t.get(ref)).data();
      let labels: Record<string, unknown> = {};
      const storedLabels = ((books?.brandingProfiles || {}) as { labels?: Record<string, unknown> }).labels || {};
      if (typeof input.label === 'string') {
        const key = input.label;
        invalid(brandingProfilesProblem({ labels: { [key]: {} } } as never));
        labels = { ...storedLabels };
        if (!(key in labels) && Object.keys(labels).length >= 500) invalid('At most 500 labels can have their own branding');
        if (input.expected !== undefined && JSON.stringify(labels[key] ?? null) !== JSON.stringify(input.expected ?? null)) {
          throw Object.assign(new Error('This label\'s branding changed while you were editing. Reload to see the newer version.'), { status: 409, code: 'CONFLICT' });
        }
        // only null (or nothing) removes the label; anything else must pass the branding rules
        const compact = input.branding === null || input.branding === undefined ? {} : keepUnmentioned(input.branding, checked(key, input.branding), labels[key]);
        if (Object.keys(compact).length) labels[key] = compact; else delete labels[key];
      } else {
        const raw = (input.profiles && typeof input.profiles === 'object' ? input.profiles : {}) as { labels?: Record<string, unknown> };
        invalid(brandingProfilesProblem(raw as never));
        for (const [key, value] of Object.entries(raw.labels || {}).slice(0, 500)) {
          const compact = keepUnmentioned(value, checked(key, value), storedLabels[key]);
          if (Object.keys(compact).length) labels[key] = compact;
        }
      }
      const next = Object.keys(labels).length ? { labels } : {};
      const payment = Object.fromEntries([...new Set([...Object.keys(storedLabels), ...Object.keys(labels)])]
        .flatMap(key => { const change = howToPayChange(storedLabels[key], labels[key] as WorkspaceBranding | undefined); return change ? [[key, change]] : []; }));
      if (Object.keys(payment).length && ctx.role !== 'owner') {
        throw Object.assign(new Error('Only a workspace owner can change the payment details printed on invoices.'), { status: 403, code: 'ROLE_REQUIRED' });
      }
      const taxProfiles = await withLabelFamily(ctx.db, t, ctx.workspaceId, { ...books, brandingProfiles: next });
      t.update(ref, { brandingProfiles: next, ...(taxProfiles ? { taxProfiles } : {}), updatedAt: new Date().toISOString() });
      await writeServerAuditLog({
        workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email || '',
        action: 'BRANDING_PROFILES_UPDATED', entityType: 'workspace', entityId: ctx.workspaceId,
        details: { description: Object.keys(payment).length ? 'Branding per label changed, with the payment details on invoices' : 'Branding per label changed', labels: Object.keys(labels), ...(Object.keys(payment).length ? { howToPay: payment } : {}) },
      }, { db: ctx.db, tx: t });
      return next;
    })(tx);
    return { profiles };
  },
  async preview(_ctx, input) {
    const labels = Object.keys(((input.profiles || {}) as { labels?: object }).labels || {});
    return { title: 'Save the branding per label', lines: [labels.length ? `Labels with their own branding: ${labels.join(', ')}` : 'No label overrides: every document uses the books\' branding'] };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Save the branding a label (for example one branch or one brand) prints on its documents instead of the books\' branding; it changes what documents look like, never what they say.',
    example: { profiles: { labels: { 'brand:A': { color: '#0E7C66', footer: 'Brand A' } } } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A label key is not "dimension:node", or a label\'s branding fails the branding rules.', next: 'Fix the label or field the answer names.' },
      bookkeeperForbidden,
    ],
  },
};

export const WORKSPACE_HOUSEKEEPING_COMMANDS: AnyCommandDefinition[] = [
  accountMergeCommand, accountMergePreviewCommand,
  contactMergeCommand, contactDeleteCommand,
  journalTemplateSaveCommand, journalTemplateRemoveCommand,
  twoStepCommand, twoPersonCommand, brandingSaveCommand, brandingProfilesSaveCommand,
  reportSchedulePreviewCommand, reportScheduleSendCommand,
  portalLinkCreateCommand, portalLinkRevokeCommand, invoicePayLinkRevokeCommand, signLinkCreateCommand,
];
