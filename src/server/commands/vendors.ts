import { WRITERS } from './types';
import { notify } from '../services/notificationService';
import { id200, trimmedText, optionalBool, trimmedNonempty, optionalDict, optionalId200, trimmedId200, optionalText200, optionalText100, optionalText500, z } from '../../lib/validation';

import { CHANGED_SINCE_OPENED, refuseIfChangedSinceOpened } from '../services/documentChangedMeanwhile';
import { HttpError } from '../auth/requestUser';
import { mergeMetadataPatch } from '../../lib/metadataPatch';
import type { CommandContext, CommandDefinition } from './types';

const optionalVendorId = id200.refine(id => !id.includes('/'), 'Vendor id cannot contain a slash').optional();
const requiredVendorId = id200.refine(id => !id.includes('/'), 'Vendor id cannot contain a slash');
const vendorWorkspaceId = optionalId200;

/** A view-only copy shows "••••1234": saving that would lose the number (#1029). */
const taxNumberText = optionalText100.refine(value => !value?.includes('••••'), 'Type the full tax number');

const VendorRecordSchema = z.object({
  id: optionalVendorId,
  workspaceId: vendorWorkspaceId,
  name: trimmedId200,
  category: trimmedText.max(100).optional(),
  email: z.string().max(320).optional(),
  phone: optionalText100,
  website: optionalText500,
  taxId: taxNumberText,
  taxNumber: taxNumberText,
  paymentTerms: optionalText100,
  terms: optionalText100,
  billsExpected: optionalBool,
  type: optionalText100,
  status: trimmedNonempty.max(40).optional(),
  pipelineStage: optionalText100,
  is1099: optionalBool,
  isForeign: optionalBool,
  rating: z.number().finite().optional(),
  tags: z.array(z.string().max(100)).max(200).optional(),
  metadata: optionalDict,
  address: z.string().max(2000).optional(),
  currency: z.string().max(10).optional(),
  deliveryMethod: z.string().max(40).optional(),
  contacts: z.array(z.unknown()).max(500).optional(),
  noteLog: z.array(z.unknown()).max(500).optional(),
  notes: z.string().max(10000).optional(),
  importBatchId: optionalText200,
  bankDetails: z.object({
    accountName: optionalText200,
    accountNumber: optionalText200,
    routingCode: optionalText100,
  }).strict().optional(),
}).strict();

const VendorUpdateDataSchema = VendorRecordSchema
  .omit({ id: true, workspaceId: true, importBatchId: true })
  .partial();

export const vendorCreateInput = z.object({ vendor: VendorRecordSchema }).strict();
export const vendorUpdateInput = z.object({
  id: requiredVendorId,
  data: VendorUpdateDataSchema,
  /** the record as the screen showed it, with its `updatedAt`: a colleague's later change is then not put back unseen */
  opened: optionalDict,
}).strict();

type VendorCreateInput = z.output<typeof vendorCreateInput>;
type VendorUpdateInput = z.output<typeof vendorUpdateInput>;
type VendorResult = { vendor: Record<string, unknown> };

function assertVendorWorkspace(workspaceId: string, value: string | undefined): void {
  if (value && value !== workspaceId) throw new HttpError('Input workspaceId must match the command workspace', 400);
}

function assertVendorBankAuthority(ctx: Pick<CommandContext, 'user' | 'role'>): void {
  if (ctx.user.usedApiKeyId || ctx.user.developerWorkspaceId || ctx.user.aal !== 'aal2') {
    throw new HttpError('Sign in with two-factor authentication to change vendor bank details.', 403);
  }
  if (!['owner', 'accountant'].includes(ctx.role)) {
    throw new HttpError('Only owners and accountants can change vendor bank details.', 403);
  }
}

export const vendorCreateCommand: CommandDefinition<typeof vendorCreateInput, VendorResult> = {
  name: 'vendor.create', apiKeyScope: 'write:vendors',
  input: vendorCreateInput,
  roles: WRITERS,
  async authorizeInput(ctx, input) {
    if (input.vendor.bankDetails !== undefined) assertVendorBankAuthority(ctx);
  },
  async handler(ctx, tx, input: VendorCreateInput) {
    const vendor = input.vendor;
    assertVendorWorkspace(ctx.workspaceId, vendor.workspaceId);
    const id = vendor.id || ctx.db.collection('vendors').doc().id;
    const ref = ctx.db.collection('vendors').doc(id);
    if ((await tx.get(ref)).exists) throw Object.assign(new HttpError(`Vendor ${id} already exists`, 409), { code: 'DUPLICATE_RECORD' });
    const now = new Date().toISOString();
    const record = {
      ...vendor,
      id,
      uid: ctx.actor,
      workspaceId: ctx.workspaceId,
      category: vendor.category || 'Standard',
      balanceCents: 0,
      createdAt: now,
      updatedAt: now,
    };
    tx.create(ref, record);
    return { vendor: record };
  },
  async preview(ctx, input) {
    assertVendorWorkspace(ctx.workspaceId, input.vendor.workspaceId);
    return { title: `Create vendor ${input.vendor.name}`, lines: [input.vendor.name, input.vendor.category || 'Standard'] };
  },
  audit(_input, result) {
    return {
      action: 'VENDOR_CREATED',
      entityType: 'vendors',
      entityId: String(result.vendor.id),
      description: `Created vendor "${String(result.vendor.name)}"`,
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Create a vendor contact for bills and payments; do not use this command to record a bill payment or change a vendor balance.',
    next: [{ command: 'bill.create', label: 'Record a bill' }],
    example: { vendor: { name: 'Paper Co', category: 'Office Supplies', currency: 'USD' } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The vendor name or a supplied profile field is invalid.', next: 'Correct the vendor details and retry.' },
      { code: 'DUPLICATE_RECORD', when: 'The supplied vendor id is already used.', next: 'Choose a new id or load the existing vendor.' },
    ],
  },
};

function sameBank(a: unknown, b: unknown): boolean {
  const read = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
  return ['accountName', 'accountNumber', 'routingCode'].every(k => String(read(a)[k] ?? '') === String(read(b)[k] ?? ''));
}

/** Bank details for the trail: the holder's name and the last four characters of each number. */
function maskedBank(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object') return null;
  const bank = value as { accountName?: unknown; accountNumber?: unknown; routingCode?: unknown };
  const tail = (v: unknown) => (typeof v === 'string' && v ? `••••${v.length > 4 ? v.slice(-4) : ''}` : '');
  return { accountName: String(bank.accountName ?? ''), accountNumber: tail(bank.accountNumber), routingCode: tail(bank.routingCode) };
}

export const vendorUpdateCommand: CommandDefinition<typeof vendorUpdateInput, VendorResult> = {
  name: 'vendor.update', apiKeyScope: 'write:vendors', peopleOnly: true,
  input: vendorUpdateInput,
  // Q7: bookkeepers edit ordinary vendor details; bank details still need owner/accountant with aal2.
  roles: WRITERS,
  async authorizeInput(ctx, input) {
    if (input.data.bankDetails !== undefined) assertVendorBankAuthority(ctx);
  },
  async handler(ctx, tx, input: VendorUpdateInput) {
    const ref = ctx.db.collection('vendors').doc(input.id);
    const snapshot = await tx.get(ref);
    const current = snapshot.data();
    if (!current || current.workspaceId !== ctx.workspaceId) throw Object.assign(new HttpError('Vendor not found in this workspace', 404), { code: 'NOT_FOUND' });
    refuseIfChangedSinceOpened(input.opened, current, input.data);
    const patch = {
      ...input.data,
      ...(input.data.metadata !== undefined
        ? { metadata: mergeMetadataPatch(current.metadata, input.data.metadata) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    tx.update(ref, patch);
    const vendor = { ...current, ...patch };
    const before = maskedBank(current.bankDetails);
    const after = maskedBank((vendor as { bankDetails?: unknown }).bankDetails);
    // compared unmasked: two numbers can end in the same four digits
    // field by field: the stored object's key order differs from the request's
    if (sameBank(current.bankDetails, (vendor as { bankDetails?: unknown }).bankDetails)) return { vendor };
    // payments are routed by these: every owner hears of it once it is saved, the one acting included
    // (a stolen session or key would be that owner)
    ctx.afterCommit(async () => {
      await notify(ctx.db, {
        workspaceId: ctx.workspaceId, kind: 'security.bank_details_changed',
        title: 'Supplier bank details changed',
        message: `The bank details of "${String((vendor as { name?: unknown }).name || input.id)}" were changed. Check them before the next payment.`,
        recordId: input.id, eventKey: `bankdetails:${input.id}:${patch.updatedAt}`,
      });
    });
    return { vendor, bankChange: { before, after } };
  },
  async preview(ctx, input) {
    const vendor = (await ctx.db.collection('vendors').doc(input.id).get()).data();
    if (!vendor || vendor.workspaceId !== ctx.workspaceId) throw new HttpError('Vendor not found in this workspace', 404);
    return {
      title: `Update vendor ${String(input.data.name || vendor.name || input.id)}`,
      lines: Object.keys(input.data).length ? Object.keys(input.data).sort((a, b) => a.localeCompare(b, 'en')) : ['No profile fields changed'],
    };
  },
  audit(_input, result) {
    // PR-031: payment-critical bank details must be auditable: what they were and became, never a full number
    const vendor = result.vendor;
    const change = (result as { bankChange?: unknown }).bankChange;
    const details: Record<string, unknown> = change ? { bankChange: change } : {};
    return {
      action: 'VENDOR_UPDATED',
      entityType: 'vendors',
      entityId: String(vendor.id),
      description: `Updated vendor "${String(vendor.name)}"`,
      details,
    };
  },
  inverse() { return null; },
  risk: 'high',
  describe: {
    sentence: 'Update a vendor profile without changing its server-managed balance or recording a bill payment.',
    next: [{ command: 'bill.create', label: 'Record a bill' }],
    example: { id: 'vendor_123', data: { email: 'ap@example.test', category: 'Office Supplies' } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The vendor id or one of the supplied fields is invalid.', next: 'Correct the vendor details and retry.' },
      { code: 'NOT_FOUND', when: 'The vendor is not in the selected workspace.', next: 'Reload the workspace and choose an existing vendor.' },
      CHANGED_SINCE_OPENED,
    ],
  },
};
