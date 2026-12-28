/**
 * CRM lead commands (docs/design/CRM.md §3): create, update, remove.
 * A lead is not a customer: none of these commands touches customers, estimates, invoices or the ledger.
 */
import { HttpError } from '../../../server/auth/requestUser';
import type { CommandContext, CommandDefinition } from '../../../server/commands/types';
import { refuseIfChangedSinceOpened } from '../../../server/services/documentChangedMeanwhile';
import { optionalDict, recordId, z } from '../../../lib/validation';
import { leadDuplicateWarnings, type LeadWarning } from '../domain/rules';
import type { Lead } from '../model';
import { compact, memberOrRefuse, mergeRecordMetadata, metadataProblem, notFound, optionalText, refuse, workspaceOf, leadScopeOrMissing } from '../server/shared';

const optionalShort = (max: number) => z.string().trim().max(max).optional();
const leadFields = {
  name: z.string().trim().min(1).max(200),
  companyName: optionalShort(200),
  email: optionalShort(320),
  phone: optionalShort(60),
  taxNumber: optionalShort(60),
  source: optionalShort(80),
  ownerUid: recordId.optional(),
  notes: optionalShort(4000),
  metadata: optionalDict,
};
const leadCreateSchema = z.object({ lead: z.object(leadFields).strict() }).strict();
const leadUpdateSchema = z.object({ id: recordId, data: z.object(leadFields).partial().strict(), opened: optionalDict }).strict();
const leadRemoveSchema = z.object({ id: recordId }).strict();

export type LeadResult = { lead: Lead; warnings?: LeadWarning[] };

async function partiesOf(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<import('../../../server/db/firestore').Transaction, 'get'>) {
  const [leads, customers] = await Promise.all([
    tx.get(ctx.db.collection('leads').where('workspaceId', '==', ctx.workspaceId)),
    tx.get(ctx.db.collection('customers').where('workspaceId', '==', ctx.workspaceId)),
  ]);
  return {
    leads: leads.docs.map(doc => ({ ...(doc.data() as Record<string, unknown>), id: doc.id })),
    customers: customers.docs.map(doc => ({ ...(doc.data() as Record<string, unknown>), id: doc.id })),
  };
}

/** Duplicate warning from the workspace's other leads and customers; never blocks a save. */
export async function duplicateWarnings(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<import('../../../server/db/firestore').Transaction, 'get'>, input: { email?: string; phone?: string; taxNumber?: string }, exceptLeadId?: string): Promise<LeadWarning[]> {
  const { leads, customers } = await partiesOf(ctx, tx);
  return leadDuplicateWarnings(input, leads, customers, exceptLeadId);
}

export const crmLeadCreateCommand: CommandDefinition<typeof leadCreateSchema, LeadResult> = {
  name: 'crm.leadcreate',
  apiKeyScope: 'write:customers',
  input: leadCreateSchema,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input) {
    const workspace = await workspaceOf(ctx, tx);
    const fields = input.lead;
    const problem = metadataProblem(fields.metadata);
    if (problem) refuse(problem, 400, 'INVALID_INPUT');
    const ownerUid = fields.ownerUid ? memberOrRefuse(workspace, fields.ownerUid) : ctx.actor;
    const id = ctx.db.collection('leads').doc().id;
    const now = new Date().toISOString();
    const record: Lead = {
      id, uid: ctx.actor, workspaceId: ctx.workspaceId,
      name: fields.name.trim(),
      ...compact({
        companyName: optionalText(fields.companyName), email: optionalText(fields.email), phone: optionalText(fields.phone),
        taxNumber: optionalText(fields.taxNumber), source: optionalText(fields.source), ownerUid, notes: optionalText(fields.notes),
        metadata: fields.metadata ? mergeRecordMetadata(undefined, fields.metadata) : undefined,
      }),
      createdBy: ctx.actor, createdAt: now, updatedAt: now,
    };
    const warnings = await duplicateWarnings(ctx, tx, { email: record.email, phone: record.phone, taxNumber: record.taxNumber }, id);
    tx.create(ctx.db.collection('leads').doc(id), record);
    return { lead: record, ...(warnings.length ? { warnings } : {}) };
  },
  async preview(_ctx, input) {
    return { title: `Add lead ${input.lead.name}`, lines: [input.lead.companyName || 'No company yet', input.lead.email || 'No email'] };
  },
  audit(_input, result) {
    return { action: 'CRM_LEAD_CREATED', entityType: 'leads', entityId: result.lead.id, description: `Added lead "${result.lead.name}"` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Add a sales lead before it is a customer; do not use this command to create a customer, a deal or an invoice.',
    example: { lead: { name: 'Dana Levi', companyName: 'Northwind Ltd', email: 'dana@example.test', source: 'Referral' } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A field is missing, too long, or is metadata the command does not own.', next: 'Correct the lead details and retry.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to add the lead.' },
    ],
    next: [{ command: 'crm.dealcreate', label: 'Make a deal' }],
  },
};

export const crmLeadUpdateCommand: CommandDefinition<typeof leadUpdateSchema, LeadResult> = {
  name: 'crm.leadupdate',
  apiKeyScope: 'write:customers',
  input: leadUpdateSchema,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input) {
    const snapshot = await tx.get(ctx.db.collection('leads').doc(input.id));
    const current = snapshot.data() as Lead | undefined;
    if (!snapshot.exists || !current || current.workspaceId !== ctx.workspaceId) return notFound('lead');
    const workspace = await workspaceOf(ctx, tx);
    leadScopeOrMissing(ctx, workspace);
    const problem = metadataProblem(input.data.metadata);
    if (problem) refuse(problem, 400, 'INVALID_INPUT');
    refuseIfChangedSinceOpened(input.opened, current as unknown as Record<string, unknown>, input.data as Record<string, unknown>);
    const data = input.data;
    const patch: Record<string, unknown> = compact({
      ...(data.name !== undefined ? { name: data.name.trim() } : {}),
      companyName: data.companyName !== undefined ? optionalText(data.companyName) : undefined,
      email: data.email !== undefined ? optionalText(data.email) : undefined,
      phone: data.phone !== undefined ? optionalText(data.phone) : undefined,
      taxNumber: data.taxNumber !== undefined ? optionalText(data.taxNumber) : undefined,
      source: data.source !== undefined ? optionalText(data.source) : undefined,
      notes: data.notes !== undefined ? optionalText(data.notes) : undefined,
      ownerUid: data.ownerUid !== undefined ? memberOrRefuse(workspace, data.ownerUid) : undefined,
      metadata: data.metadata ? mergeRecordMetadata(current.metadata, data.metadata) : undefined,
    });
    // An emptied optional text field is removed from the stored lead.
    for (const key of ['companyName', 'email', 'phone', 'taxNumber', 'source', 'notes'] as const) {
      if (data[key] !== undefined && patch[key] === undefined) patch[key] = null;
    }
    const now = new Date().toISOString();
    const updated = { ...current, ...patch, updatedAt: now } as Lead;
    const warnings = await duplicateWarnings(ctx, tx, updated, input.id);
    tx.update(ctx.db.collection('leads').doc(input.id), { ...patch, updatedAt: now });
    return { lead: updated, ...(warnings.length ? { warnings } : {}) };
  },
  async preview(_ctx, input) {
    return { title: `Change lead ${input.id}`, lines: [Object.keys(input.data).join(', ') || 'No changes'] };
  },
  audit(_input, result) {
    return { action: 'CRM_LEAD_UPDATED', entityType: 'leads', entityId: result.lead.id, description: `Changed lead "${result.lead.name}"` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Change the details of an existing sales lead; do not use this command to create a deal or turn the lead into a customer.',
    example: { id: 'lead_123', data: { email: 'dana@example.test', source: 'Referral' } },
    refusals: [
      { code: 'NOT_FOUND', when: 'The lead is missing or is in another workspace.', next: 'Reload the leads and choose one in this workspace.' },
      { code: 'CONFLICT', when: 'A colleague changed the lead after the copy the caller opened.', next: 'Reload the lead and review the change before saving again.' },
      { code: 'INVALID_INPUT', when: 'A field or metadata key is one the command does not own.', next: 'Send only lead details and notes.' },
    ],
  },
};

export const crmLeadRemoveCommand: CommandDefinition<typeof leadRemoveSchema, { id: string }> = {
  name: 'crm.leadremove',
  apiKeyScope: 'write:customers',
  input: leadRemoveSchema,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('leads').doc(input.id);
    const snapshot = await tx.get(ref);
    const current = snapshot.data() as Lead | undefined;
    if (!snapshot.exists || !current || current.workspaceId !== ctx.workspaceId) return notFound('lead');
    leadScopeOrMissing(ctx, await workspaceOf(ctx, tx));
    tx.delete(ref);
    return { id: input.id };
  },
  async preview(_ctx, input) {
    return { title: `Remove lead ${input.id}`, lines: ['Deals keep their own fields; no customer, invoice or payment changes.'] };
  },
  audit(_input, result) {
    return { action: 'CRM_LEAD_REMOVED', entityType: 'leads', entityId: result.id, description: `Removed lead ${result.id}` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Remove a sales lead only; do not use this command to remove a customer, a deal, an invoice or a payment.',
    example: { id: 'lead_123' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The lead is missing or is in another workspace.', next: 'Reload the leads and choose one in this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to remove the lead.' },
    ],
  },
};

export const CRM_LEAD_COMMANDS = [crmLeadCreateCommand, crmLeadUpdateCommand, crmLeadRemoveCommand] as const;

export { HttpError };
