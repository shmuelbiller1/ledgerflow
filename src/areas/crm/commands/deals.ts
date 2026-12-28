/**
 * CRM deal commands (docs/design/CRM.md §3): create, update, stage move and remove.
 * A deal is expected money only: no command here posts an entry, makes an invoice or changes a customer.
 */
import type { CommandContext, CommandDefinition } from '../../../server/commands/types';
import { CHANGED_SINCE_OPENED, refuseIfChangedSinceOpened } from '../../../server/services/documentChangedMeanwhile';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../../lib/bookCurrency';
import { formatMoney } from '../../../lib/moneyFormat';
import { nonnegativeSafeInteger, optionalDict, recordId, trimmedText, z } from '../../../lib/validation';
import { dealInScope } from '../domain/companyScope';
import { closeDayProblem, labelsProblem, stageAllowed } from '../domain/rules';
import { isClosedStage, type Deal } from '../model';
import { assertInWorkspace, axisNodes, compact, dealScope, memberOrRefuse, mergeRecordMetadata, metadataProblem, notFound, optionalText, refuse, scopedDeal, stagesOf, workspaceOf } from '../server/shared';

const dayShape = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a real date as YYYY-MM-DD');
const moneyShape = nonnegativeSafeInteger;
const currencyShape = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code');
const labelsShape = z.record(z.string().trim().min(1).max(80), z.string().trim().min(1).max(200));
const idOrNull = recordId.nullable().optional();

const dealCreateFields = {
  title: trimmedText.pipe(z.string().min(1).max(200)),
  leadId: idOrNull,
  customerId: idOrNull,
  expectedAmountCents: moneyShape,
  currency: currencyShape.optional(),
  expectedCloseDate: dayShape,
  stage: z.string().trim().min(1).max(40).optional(),
  ownerUid: recordId.optional(),
  lostReason: z.string().trim().max(500).optional(),
  labels: labelsShape.optional(),
};
export const crmDealCreateInput = z.object({ deal: z.object(dealCreateFields).strict() }).strict();
const dealUpdateData = {
  title: trimmedText.pipe(z.string().min(1).max(200)).optional(),
  leadId: idOrNull,
  customerId: idOrNull,
  expectedAmountCents: moneyShape.optional(),
  currency: currencyShape.optional(),
  expectedCloseDate: dayShape.optional(),
  ownerUid: recordId.optional(),
  labels: labelsShape.optional(),
  metadata: optionalDict,
};
export const crmDealUpdateInput = z.object({ id: recordId, data: z.object(dealUpdateData).strict(), opened: optionalDict }).strict();
export const crmDealStageInput = z.object({ dealId: recordId, stage: z.string().trim().min(1).max(40), lostReason: z.string().trim().max(500).optional(), opened: optionalDict }).strict();
export const crmDealRemoveInput = z.object({ dealId: recordId }).strict();

export type DealResult = { deal: Deal };

/** Validated deal labels, or the refusal. Checked for the old and the new record on a change. */
async function checkedLabels(ctx: Pick<CommandContext, 'db' | 'workspaceId'>, tx: Pick<import('../../../server/db/firestore').Transaction, 'get'>, workspace: Record<string, unknown>, labels: Record<string, string>): Promise<void> {
  const problem = labelsProblem(labels, workspace, await axisNodes(ctx, tx));
  if (problem) refuse(problem, 400, 'INVALID_INPUT');
}

function scopedOrRefuse(ctx: Pick<CommandContext, 'db'>, workspace: Record<string, unknown>, labels: Record<string, string>): void {
  if (!dealInScope({ labels }, dealScope(ctx, workspace))) notFound('deal');
}

export const crmDealCreateCommand: CommandDefinition<typeof crmDealCreateInput, DealResult> = {
  name: 'crm.dealcreate',
  apiKeyScope: 'write:customers',
  input: crmDealCreateInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input) {
    const workspace = await workspaceOf(ctx, tx);
    const fields = input.deal;
    const stages = stagesOf(workspace);
    const stage = fields.stage || stages[0]?.id || 'new';
    if (!stageAllowed(stage, stages)) refuse(`"${stage}" is not an open stage of this workspace.`, 400, 'INVALID_INPUT');
    const lostReason = optionalText(fields.lostReason);
    if (stage === 'lost' && !lostReason) refuse('Say why the deal was lost.', 400, 'INVALID_INPUT');
    const dayProblem = closeDayProblem(fields.expectedCloseDate);
    if (dayProblem) refuse(dayProblem, 400, 'INVALID_INPUT');
    const currency = fields.currency || bookCurrencyFrom(workspace);
    if (!currency) refuse(BOOK_CURRENCY_MISSING, 409, 'BOOK_CURRENCY_MISSING');
    const labels = fields.labels || {};
    await checkedLabels(ctx, tx, workspace, labels);
    scopedOrRefuse(ctx, workspace, labels);
    const leadId = fields.leadId || undefined;
    const customerId = fields.customerId || undefined;
    if (leadId) await assertInWorkspace(ctx, tx, 'leads', leadId, 'lead');
    if (customerId) await assertInWorkspace(ctx, tx, 'customers', customerId, 'customer');
    const ownerUid = fields.ownerUid ? memberOrRefuse(workspace, fields.ownerUid) : ctx.actor;
    const id = ctx.db.collection('deals').doc().id;
    const now = new Date().toISOString();
    const closed = isClosedStage(stage);
    const record: Deal = {
      id, uid: ctx.actor, workspaceId: ctx.workspaceId, title: fields.title.trim(),
      ...compact({ leadId, customerId }),
      expectedAmountCents: fields.expectedAmountCents, currency, expectedCloseDate: fields.expectedCloseDate,
      stage, ownerUid, ...(stage === 'lost' ? { lostReason } : {}), labels,
      ...(closed ? { closedAt: now, closedBy: ctx.actor } : {}),
      createdBy: ctx.actor, createdAt: now, updatedAt: now,
    };
    tx.create(ctx.db.collection('deals').doc(id), record);
    return { deal: record };
  },
  async preview(ctx, input) {
    const currency = input.deal.currency || bookCurrencyFrom(ctx.workspace) || '';
    return { title: `Add deal ${input.deal.title}`, lines: [input.deal.expectedCloseDate, `${formatMoney(input.deal.expectedAmountCents, currency)} (expected)`] };
  },
  audit(_input, result) {
    return { action: 'CRM_DEAL_CREATED', entityType: 'deals', entityId: result.deal.id, description: `Added deal "${result.deal.title}"` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Add a sales deal with expected money; do not use this command to create an invoice, post income or mark the deal paid.',
    example: { deal: { title: 'Office refit', expectedAmountCents: 250000, expectedCloseDate: '2027-01-31', labels: {} } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The amount is not whole minor units, the day is not real, the stage is not open, or a label axis or value is missing or inactive.', next: 'Correct the deal details, labels and amount, then retry.' },
      { code: 'NOT_FOUND', when: 'The linked lead or customer is not in this workspace.', next: 'Choose a lead or customer from this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to add the deal.' },
    ],
    next: [{ command: 'crm.dealstage', label: 'Move the deal' }, { command: 'crm.dealestimate', label: 'Make an estimate' }],
  },
};

export const crmDealUpdateCommand: CommandDefinition<typeof crmDealUpdateInput, DealResult> = {
  name: 'crm.dealupdate',
  apiKeyScope: 'write:customers',
  input: crmDealUpdateInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input) {
    const workspace = await workspaceOf(ctx, tx);
    const current = await scopedDeal(ctx, tx, input.id, dealScope(ctx, workspace));
    const data = input.data;
    const problem = metadataProblem(data.metadata);
    if (problem) refuse(problem, 400, 'INVALID_INPUT');
    refuseIfChangedSinceOpened(input.opened, current as unknown as Record<string, unknown>, data as Record<string, unknown>);
    if (data.expectedCloseDate !== undefined) {
      const dayProblem = closeDayProblem(data.expectedCloseDate);
      if (dayProblem) refuse(dayProblem, 400, 'INVALID_INPUT');
    }
    const labels = data.labels !== undefined ? data.labels : current.labels;
    if (data.labels !== undefined) {
      await checkedLabels(ctx, tx, workspace, labels);
      scopedOrRefuse(ctx, workspace, labels);
    }
    if (data.leadId) await assertInWorkspace(ctx, tx, 'leads', data.leadId, 'lead');
    if (data.customerId) await assertInWorkspace(ctx, tx, 'customers', data.customerId, 'customer');
    const patch: Record<string, unknown> = compact({
      ...(data.title !== undefined ? { title: data.title.trim() } : {}),
      expectedAmountCents: data.expectedAmountCents,
      currency: data.currency,
      expectedCloseDate: data.expectedCloseDate,
      ownerUid: data.ownerUid !== undefined ? memberOrRefuse(workspace, data.ownerUid) : undefined,
      labels: data.labels,
      metadata: data.metadata ? mergeRecordMetadata(current.metadata, data.metadata) : undefined,
    });
    if (data.leadId !== undefined) patch.leadId = data.leadId || null;
    if (data.customerId !== undefined) patch.customerId = data.customerId || null;
    const now = new Date().toISOString();
    tx.update(ctx.db.collection('deals').doc(input.id), { ...patch, updatedAt: now });
    return { deal: { ...current, ...patch, updatedAt: now } as Deal };
  },
  async preview(ctx, input) {
    const snapshot = await ctx.db.collection('deals').doc(input.id).get();
    const data = snapshot.data() as { workspaceId?: unknown; title?: unknown } | undefined;
    const title = snapshot.exists && data && data.workspaceId === ctx.workspaceId ? String(data.title || input.id) : input.id;
    return { title: `Change deal ${title}`, lines: [Object.keys(input.data).join(', ') || 'No changes'] };
  },
  audit(_input, result) {
    return { action: 'CRM_DEAL_UPDATED', entityType: 'deals', entityId: result.deal.id, description: `Changed deal "${result.deal.title}"` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Change the expected money, close date, owner, links or labels of a deal; do not use this command to move its stage or post income.',
    example: { id: 'deal_123', data: { expectedAmountCents: 300000, expectedCloseDate: '2027-02-15' } },
    refusals: [
      { code: 'NOT_FOUND', when: 'The deal is missing, in another workspace, or hidden by the company scope.', next: 'Reload the deals and choose one you may see.' },
      { code: 'CONFLICT', when: 'A colleague changed the deal after the copy the caller opened.', next: 'Reload the deal and review the change before saving again.' },
      { code: 'INVALID_INPUT', when: 'A field is one this command does not own, the amount is not whole minor units, or a label is not active.', next: 'Send only deal details allowed here, with active labels.' },
    ],
  },
};

export const crmDealStageCommand: CommandDefinition<typeof crmDealStageInput, DealResult> = {
  name: 'crm.dealstage',
  apiKeyScope: 'write:customers',
  input: crmDealStageInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx: CommandContext, tx, input) {
    const workspace = await workspaceOf(ctx, tx);
    const current = await scopedDeal(ctx, tx, input.dealId, dealScope(ctx, workspace));
    const stages = stagesOf(workspace);
    if (!stageAllowed(input.stage, stages)) refuse(`"${input.stage}" is not an open stage of this workspace.`, 400, 'INVALID_INPUT');
    const lostReason = optionalText(input.lostReason);
    if (input.stage === 'lost' && !lostReason) refuse('Say why the deal was lost.', 400, 'INVALID_INPUT');
    refuseIfChangedSinceOpened(input.opened, current as unknown as Record<string, unknown>, { stage: input.stage, ...(lostReason ? { lostReason } : {}) });
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { stage: input.stage, updatedAt: now };
    if (isClosedStage(input.stage)) {
      patch.closedAt = now;
      patch.closedBy = ctx.actor;
    } else {
      patch.closedAt = null;
      patch.closedBy = null;
    }
    if (input.stage === 'lost') patch.lostReason = lostReason;
    else patch.lostReason = null;
    tx.update(ctx.db.collection('deals').doc(input.dealId), patch);
    const deal = { ...current, ...patch, updatedAt: now } as unknown as Deal;
    if (patch.lostReason === null) delete deal.lostReason;
    if (patch.closedAt === null) { delete deal.closedAt; delete deal.closedBy; }
    return { deal };
  },
  async preview(_ctx, input) {
    return { title: `Move deal ${input.dealId} to ${input.stage}`, lines: [input.lostReason ? `Reason: ${input.lostReason}` : 'Winning or losing posts nothing to the ledger.'] };
  },
  audit(_input, result) {
    return { action: 'CRM_DEAL_STAGE_CHANGED', entityType: 'deals', entityId: result.deal.id, description: `Moved deal "${result.deal.title}" to ${result.deal.stage}` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Move a deal to an open stage, won or lost; do not use this command to make an invoice or record a payment.',
    example: { dealId: 'deal_123', stage: 'won' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The stage is not open, won or lost, or lost has no reason.', next: 'Choose an open stage or won, or give a reason for lost.' },
      CHANGED_SINCE_OPENED,
      { code: 'NOT_FOUND', when: 'The deal is missing, in another workspace, or hidden by the company scope.', next: 'Reload the deals and choose one you may see.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to move the deal.' },
    ],
  },
};

export const crmDealRemoveCommand: CommandDefinition<typeof crmDealRemoveInput, { dealId: string }> = {
  name: 'crm.dealremove',
  apiKeyScope: 'write:customers',
  input: crmDealRemoveInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const workspace = await workspaceOf(ctx, tx);
    const current = await scopedDeal(ctx, tx, input.dealId, dealScope(ctx, workspace));
    tx.delete(ctx.db.collection('deals').doc(current.id));
    return { dealId: input.dealId };
  },
  async preview(_ctx, input) {
    return { title: `Remove deal ${input.dealId}`, lines: ['Linked estimates, invoices and payments are left untouched.'] };
  },
  audit(_input, result) {
    return { action: 'CRM_DEAL_REMOVED', entityType: 'deals', entityId: result.dealId, description: `Removed deal ${result.dealId}` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Remove a deal row only; do not use this command to delete or change an estimate, invoice or payment.',
    example: { dealId: 'deal_123' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The deal is missing, in another workspace, or hidden by the company scope.', next: 'Reload the deals and choose one you may see.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper to remove the deal.' },
    ],
  },
};

export const CRM_DEAL_COMMANDS = [crmDealCreateCommand, crmDealUpdateCommand, crmDealStageCommand, crmDealRemoveCommand] as const;
