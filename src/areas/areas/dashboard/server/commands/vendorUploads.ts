/**
 * G-17 (#1207) step 3: staff decide what a vendor sent through their link (`docs/design/G-17-vendor-portal-upload.md` §3).
 *
 * - **Accept** makes a **draft** bill through `bill.create`'s own prepare and commit (the checks every other
 *   bill gets), for the link's vendor, in the books' currency, with the file linked to it. The vendor's text
 *   (invoice number, amount, note) is kept on the bill only as hints in `metadata.vendorUpload`; nothing is
 *   read as money, so the draft's amount is 0 until a person fills it in. A draft posts nothing.
 * - **Reject** keeps the row with the reason; the file is marked to be deleted 30 days later.
 *
 * Owners, accountants and bookkeepers, signed in as a person (`peopleOnly`). Both re-read the upload inside
 * the transaction, so two people deciding at once cannot both win.
 */
import { z } from 'zod';
import type { AnyCommandDefinition, CommandAuditSummary, CommandContext, CommandDefinition } from './types';
import { billCreateCommand } from './documents';
import { VENDOR_UPLOADS } from '../services/vendorPortalService';
import { workspaceToday } from '../../lib/approvalDelegation';

const ROLES = ['owner', 'accountant', 'bookkeeper'] as const;
const REJECTED_FILE_DAYS = 30;

const refusal = (message: string, status: number, code: string) => Object.assign(new Error(message), { status, code });
const notFound = () => refusal('That upload is not in this workspace.', 404, 'NOT_FOUND');
const decided = (status: string) => refusal(`That upload was already ${status}.`, 409, 'CONFLICT');

interface UploadRow {
  workspaceId?: string;
  vendorId?: string;
  status?: string;
  reference?: string;
  documentId?: string;
  invoiceNumber?: string | null;
  amountText?: string | null;
  note?: string | null;
}

type Ctx = Omit<CommandContext, 'prepared' | 'afterCommit'>;

/** The upload, if it is this workspace's and still waiting for a decision. */
function pendingUpload(ctx: Ctx, snapshot: { data(): unknown }): UploadRow {
  const row = snapshot.data() as UploadRow | undefined;
  if (!row || row.workspaceId !== ctx.workspaceId) throw notFound();
  if (row.status !== 'pending') throw decided(String(row.status));
  return row;
}

const uploadRef = (ctx: Ctx, uploadId: string) => ctx.db.collection(VENDOR_UPLOADS).doc(uploadId);

export const vendorUploadAcceptInput = z.object({
  workspaceId: z.string().min(1).max(200).optional(),
  uploadId: z.string().min(1).max(200),
}).strict();

type AcceptPrepared = { bill: unknown; billInput: z.output<typeof billCreateCommand.input> };
type BillMade = Awaited<ReturnType<typeof billCreateCommand.handler>>;
type AcceptResult = { uploadId: string; billId: string; reference: string; bill: BillMade };

const vendorGone = () => refusal('The vendor of this upload is no longer in this workspace, or is blocked. Reject it instead.', 409, 'CONFLICT');
const usableVendor = (ctx: Ctx, vendor: Record<string, unknown> | undefined): vendor is Record<string, unknown> =>
  !!vendor && vendor.workspaceId === ctx.workspaceId && vendor.status !== 'blocked';

export const vendorUploadAcceptCommand: CommandDefinition<typeof vendorUploadAcceptInput, AcceptResult, AcceptPrepared, CommandAuditSummary[]> = {
  name: 'vendorupload.accept', apiKeyScope: 'write:transactions',
  input: vendorUploadAcceptInput,
  roles: ROLES,
  peopleOnly: true,
  async prepare(ctx, input) {
    const upload = pendingUpload(ctx, await uploadRef(ctx, input.uploadId).get());
    const vendor = (await ctx.db.collection('vendors').doc(String(upload.vendorId)).get()).data();
    if (!usableVendor(ctx, vendor)) throw vendorGone();
    const today = workspaceToday(ctx.workspace, new Date().toISOString());
    const currency = typeof ctx.workspace.currency === 'string' && ctx.workspace.currency ? ctx.workspace.currency : undefined;
    const billInput = billCreateCommand.input.parse({
      bill: {
        workspaceId: ctx.workspaceId,
        vendorId: upload.vendorId,
        ...(typeof vendor.name === 'string' ? { vendorName: vendor.name.slice(0, 200) } : {}),
        date: today,
        dueDate: today,
        status: 'draft',
        amountCents: 0,
        ...(currency ? { currency } : {}),
        metadata: {
          vendorUpload: {
            uploadId: input.uploadId,
            documentId: upload.documentId ?? null,
            reference: upload.reference ?? null,
            // what the vendor typed, shown as hints only — never copied into the amount
            hints: { invoiceNumber: upload.invoiceNumber ?? null, amountText: upload.amountText ?? null, note: upload.note ?? null },
          },
        },
      },
    });
    return { bill: await billCreateCommand.prepare!(ctx, billInput), billInput };
  },
  async handler(ctx, tx, input) {
    const upload = pendingUpload(ctx, await tx.get(uploadRef(ctx, input.uploadId)));
    // every read before the first write (the bill's commit writes)
    const docRef = upload.documentId ? ctx.db.collection('documents').doc(upload.documentId) : null;
    const document = docRef ? (await tx.get(docRef)).data() : undefined;
    // the vendor again, inside the transaction: it may have been deleted or blocked since `prepare`
    if (!usableVendor(ctx, (await tx.get(ctx.db.collection('vendors').doc(String(upload.vendorId)))).data())) throw vendorGone();
    const prepared = ctx.prepared as AcceptPrepared;
    const made = await billCreateCommand.handler({ ...ctx, prepared: prepared.bill }, tx, prepared.billInput);
    const billId = made.documentId;
    const now = new Date().toISOString();
    tx.update(uploadRef(ctx, input.uploadId), { status: 'accepted', decidedBy: ctx.actor, decidedAt: now, billId });
    if (docRef && document?.workspaceId === ctx.workspaceId) tx.update(docRef, { linkedCollection: 'bills', linkedId: billId, updatedAt: now });
    return { uploadId: input.uploadId, billId, reference: String(upload.reference ?? ''), bill: made };
  },
  async preview(_ctx, input) {
    return {
      title: `Accept upload ${input.uploadId} as a draft bill`,
      lines: ['A draft bill is made for the vendor, with the file attached', 'The amount stays 0 until you fill it in; a draft posts nothing'],
    };
  },
  // the bill's own audit line too, as if `bill.create` had run on its own (audit of G-17 step 3)
  audit(_input, result) {
    const accepted: CommandAuditSummary = {
      action: 'VENDOR_UPLOAD_ACCEPTED',
      entityType: VENDOR_UPLOADS,
      entityId: result.uploadId,
      description: `Accepted vendor upload ${result.reference || result.uploadId} as draft bill ${result.billId}`,
      details: { billId: result.billId, reference: result.reference },
    };
    const billLine = billCreateCommand.audit({} as never, result.bill);
    return [accepted, ...(Array.isArray(billLine) ? billLine : billLine ? [billLine] : [])];
  },
  // webhook subscribers to `bill.created` hear about this bill like any other
  emits(_input, result) {
    return { type: 'bill.created', entityType: 'bill', entityId: result.billId, payload: { documentNumber: result.bill.documentNumber, source: 'vendor_portal', vendorUploadId: result.uploadId } };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Accept a file a vendor sent through their upload link: it becomes a draft bill for that vendor with the file attached. Nothing is posted; fill in and post the draft like any bill.',
    example: { uploadId: 'vu_123' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The upload is not in this workspace.', next: 'Reload the inbox.' },
      { code: 'CONFLICT', when: 'The upload was already accepted or rejected, or its vendor is gone.', next: 'Reload the inbox; reject an upload whose vendor is gone.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper.' },
    ],
    next: [{ command: 'bill.update', label: 'Fill in the draft bill' }],
  },
};

export const vendorUploadRejectInput = z.object({
  workspaceId: z.string().min(1).max(200).optional(),
  uploadId: z.string().min(1).max(200),
  reason: z.string().trim().min(1).max(500),
}).strict();

type RejectResult = { uploadId: string; reference: string };

export const vendorUploadRejectCommand: CommandDefinition<typeof vendorUploadRejectInput, RejectResult> = {
  name: 'vendorupload.reject', apiKeyScope: 'write:transactions',
  input: vendorUploadRejectInput,
  roles: ROLES,
  peopleOnly: true,
  async prepare(ctx, input) {
    pendingUpload(ctx, await uploadRef(ctx, input.uploadId).get());
  },
  async handler(ctx, tx, input) {
    const upload = pendingUpload(ctx, await tx.get(uploadRef(ctx, input.uploadId)));
    const docRef = upload.documentId ? ctx.db.collection('documents').doc(upload.documentId) : null;
    const document = docRef ? (await tx.get(docRef)).data() : undefined;
    const now = new Date();
    tx.update(uploadRef(ctx, input.uploadId), { status: 'rejected', decidedBy: ctx.actor, decidedAt: now.toISOString(), reason: input.reason });
    if (docRef && document?.workspaceId === ctx.workspaceId) {
      tx.update(docRef, { deleteAfter: new Date(now.getTime() + REJECTED_FILE_DAYS * 86_400_000).toISOString(), updatedAt: now.toISOString() });
    }
    return { uploadId: input.uploadId, reference: String(upload.reference ?? '') };
  },
  async preview(_ctx, input) {
    return { title: `Reject upload ${input.uploadId}`, lines: [`Reason: ${input.reason}`, `The file is deleted after ${REJECTED_FILE_DAYS} days; no bill is made`] };
  },
  audit(input, result) {
    return {
      action: 'VENDOR_UPLOAD_REJECTED',
      entityType: VENDOR_UPLOADS,
      entityId: result.uploadId,
      description: `Rejected vendor upload ${result.reference || result.uploadId}`,
      details: { reference: result.reference, reason: input.reason },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Reject a file a vendor sent through their upload link, with the reason; no bill is made and the file is deleted after 30 days.',
    example: { uploadId: 'vu_123', reason: 'Not our invoice' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The upload is not in this workspace.', next: 'Reload the inbox.' },
      { code: 'CONFLICT', when: 'The upload was already accepted or rejected.', next: 'Reload the inbox.' },
      { code: 'INVALID_INPUT', when: 'No reason was given, or it is longer than 500 characters.', next: 'Say briefly why.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is a viewer.', next: 'Ask an owner, accountant or bookkeeper.' },
    ],
  },
};

export const VENDOR_UPLOAD_COMMANDS: AnyCommandDefinition[] = [vendorUploadAcceptCommand, vendorUploadRejectCommand];
