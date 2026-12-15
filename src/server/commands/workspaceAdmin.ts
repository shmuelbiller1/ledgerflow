import { WRITERS, ACCOUNTANTS, OWNERS } from './types';
import { nonempty, unknownDict, optionalBool, optionalIsoDayShape, optionalId200, trimmedLabel120, z } from '../../lib/validation';
/**
 * Workspace writes that were still hand-written in `workspaceRoutes.ts` (the last batch of the
 * CMD-1 conversion): applying a chart-of-accounts template, importing records and undoing an import,
 * changing someone's role, inviting a person, and scheduling the workspace's deletion.
 *
 * Three shapes here, each the runner's:
 * - the template, the import and the undo hold their write in the runner's transaction; the service
 *   did its own reads in a `prepare…` step, so the audit line commits with the write;
 * - the role change and the invite read the workspace before the transaction and re-read it inside
 *   (`tx.get`); what the person is told afterwards is an `afterCommit` side effect, so a rolled-back
 *   change sends no notice, and a replayed one sends none twice;
 * - scheduling a deletion says a closed period is irrelevant (no date), yet it is still a role-gated
 *   write an owner makes, so the runner's membership and role gates apply as they did on the route.
 */

import { alertOwnerAdded } from '../services/securityAlertService';
import { generateInviteToken } from '../../lib/inviteManager';
import { seatLimitFor } from '../../lib/plans';
import { retentionFor, scheduledPurgeAt } from '../../lib/retention';
import { notify } from '../services/notificationService';
import { prepareAccountTemplate, applyTemplateInTransaction } from '../services/templateService';
import {
  prepareImportRecords, importRecordsInTransaction, prepareUndoImport, undoImportInTransaction, ImportError,
  type ImportRecordsInput, type PreparedImport,
} from '../services/recordImportService';
import { countWorkspaceOwners } from '../services/workspaceOwners';
import { workspaceBillingBypassed, workspaceGrantState, workspaceOwnerUids } from '../services/platformGrantService';
import { resolveEffectiveEntitlement } from '../../lib/entitlements';
import { HttpError } from '../auth/requestUser';
import { isWorkspaceMemberData } from '../db/firestore';
import type { CommandContext, CommandDefinition } from './types';

const ROLE_LABEL: Record<string, string> = { owner: 'Owner', accountant: 'Accountant', bookkeeper: 'Bookkeeper', viewer: 'Viewer' };

/** A refusal the route had its own status for (the seat cap, the last owner, a missing workspace). */
export class WorkspaceAdminError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'WorkspaceAdminError';
  }
}

// --------------------------------------------------------------------------- apply a chart template

export const workspaceApplyTemplateInput = z.object({
  templateId: nonempty.max(100).optional(),
  accounts: z.array(unknownDict).max(500).optional(),
}).refine(b => Boolean(b.templateId) !== Boolean(b.accounts), 'Send either templateId or accounts');

type ApplyTemplateInput = z.output<typeof workspaceApplyTemplateInput>;
type TemplateResult = { created: number; removed: number; kept: number };

export const workspaceApplyTemplateCommand: CommandDefinition<typeof workspaceApplyTemplateInput, TemplateResult> = {
  name: 'workspace.applytemplate', apiKeyScope: 'write:workspaces',
  input: workspaceApplyTemplateInput,
  roles: ACCOUNTANTS,
  async prepare(_ctx, input: ApplyTemplateInput) {
    return prepareAccountTemplate(input);
  },
  async handler(ctx, tx, input: ApplyTemplateInput) {
    return applyTemplateInTransaction(ctx.db, tx, { workspaceId: ctx.workspaceId, uid: ctx.actor, ...input }, ctx.prepared as ReturnType<typeof prepareAccountTemplate>);
  },
  async preview(_ctx, input: ApplyTemplateInput) {
    const prepared = prepareAccountTemplate(input);
    return {
      title: input.templateId ? `Apply the ${input.templateId} chart of accounts` : 'Apply the sent chart of accounts',
      lines: [
        `${prepared.accounts.length} account(s) in the template`,
        'A workspace with no entries yet gets these in place of its current accounts; otherwise only missing ones are added',
        ...(prepared.topology ? ['The dashboard layout follows the template'] : []),
      ],
    };
  },
  // the legacy route wrote no line for a template and neither does this: one write, one record
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Replace a new workspace\'s chart of accounts with a template\'s, or add the template\'s missing accounts to a workspace that already has entries; do not use it to edit one account — use accounts.update.',
    example: { templateId: 'consulting' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'Both templateId and accounts are sent, or neither, or no account is valid.', next: 'Send either a templateId or the accounts, at least one with a name and a type.' },
      { code: 'NOT_FOUND', when: 'No such template, or the workspace does not exist.', next: 'Choose a listed template.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or accountant.', next: 'Ask an owner or accountant to apply it.' },
    ],
  },
};

// --------------------------------------------------------------------------- import records

export const workspaceImportRecordsInput = z.object({
  kind: z.enum(['customers', 'vendors', 'items', 'accounts']),
  rows: z.array(z.record(z.string(), z.string().max(5000))).min(1).max(2000),
  openingDate: optionalIsoDayShape,
  dryRun: optionalBool,
  /** J-3: per row number, for a customer or vendor that is already there: skip (default), update, or add anyway */
  duplicates: z.record(z.string().regex(/^\d{1,5}$/), z.enum(['skip', 'update', 'create'])).optional(),
}).strict();

type ImportInput = z.output<typeof workspaceImportRecordsInput>;
type ImportResult = {
  kind: string; created: number; skipped: unknown[]; errors: unknown[]; openingStockCents: number;
  /** J-3 */ updated: number; matches: unknown[];
  dryRun: boolean; batchId: string | null; openingTransactionId: string | null;
};

export const workspaceImportRecordsCommand: CommandDefinition<typeof workspaceImportRecordsInput, ImportResult, { prepped: PreparedImport; allowAccounts: boolean }> = {
  name: 'workspace.importrecords', apiKeyScope: 'write:workspaces',
  input: workspaceImportRecordsInput,
  roles: WRITERS,
  async prepare(ctx, input: ImportInput) {
    // only owners and accountants may change the chart of accounts, whoever imports
    const allowAccounts = ['owner', 'accountant'].includes(ctx.role);
    const prepped = await prepareImportRecords(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, ...input } as ImportRecordsInput);
    return { prepped, allowAccounts };
  },
  async handler(ctx, tx, input: ImportInput) {
    const { prepped, allowAccounts } = ctx.prepared as { prepped: PreparedImport; allowAccounts: boolean };
    if (input.kind === 'accounts' && !allowAccounts) {
      throw new ImportError(403, 'Only owners and accountants can change the chart of accounts');
    }
    // The service writes the import's own `records_imported` line inside this same transaction (it
    // already gives the batch as the entity), so the runner adds no second line for one write: `audit`
    // below answers null. That is why the audit line and the rows commit together.
    return importRecordsInTransaction(ctx.db, tx, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, ...input } as ImportRecordsInput, prepped) as Promise<ImportResult>;
  },
  async preview(ctx, input: ImportInput) {
    const prepped = await prepareImportRecords(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, ...input } as ImportRecordsInput);
    return {
      title: `Import ${input.rows.length} row(s) of ${input.kind}`,
      lines: [
        `${prepped.prepared.records.length} row(s) look good`,
        ...(prepped.prepared.errors.length ? [`${prepped.prepared.errors.length} row(s) have problems`] : []),
        input.dryRun ? 'This is a check only: nothing is saved' : 'All rows are saved together, or none',
      ],
    };
  },
  // the service's own line is the record (see the handler)
  audit() { return null; },
  inverse(_input, result) {
    return result.batchId ? { command: 'workspace.undoimport', input: { batchId: result.batchId } } : null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Create customers, vendors, items or accounts from a spreadsheet in one go, skipping the ones that already exist; for a customer or vendor already there (same name, email or tax number) `duplicates` can say, per row, to update it with the file\'s values or add it anyway. Do not use it to change one record — use its own update command.',
    example: { kind: 'customers', rows: [{ Name: 'Acme, Inc.' }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A row is unusable, the file is empty, or it is longer than the row limit.', next: 'Check the rows the error lists and send them again.' },
      { code: 'FORBIDDEN', when: 'A bookkeeper imports accounts.', next: 'Ask an owner or accountant to import the chart.' },
    ],
  },
};

export const workspaceUndoImportInput = z.object({
  batchId: z.string().regex(/^imp_[0-9a-f]{16}$/, 'Unknown import'),
}).strict();

type UndoImportResult = { kind: string; removed: number; kept: string[]; reversalTransactionId: string | null };

export const workspaceUndoImportCommand: CommandDefinition<typeof workspaceUndoImportInput, UndoImportResult, { allowAccounts: boolean }> = {
  name: 'workspace.undoimport', apiKeyScope: 'write:workspaces',
  input: workspaceUndoImportInput,
  roles: WRITERS,
  async prepare(ctx, input) {
    await prepareUndoImport(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, batchId: input.batchId, allowAccounts: false });
    return { allowAccounts: ['owner', 'accountant'].includes(ctx.role) };
  },
  async handler(ctx, tx, input) {
    const allowAccounts = (ctx.prepared as { allowAccounts: boolean }).allowAccounts;
    return undoImportInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, batchId: input.batchId, allowAccounts,
    }) as Promise<UndoImportResult>;
  },
  async preview(ctx, input) {
    await prepareUndoImport(ctx.db, { workspaceId: ctx.workspaceId, uid: ctx.actor, email: ctx.email, batchId: input.batchId, allowAccounts: false });
    return {
      title: 'Undo an import',
      lines: ['Records nothing uses yet are removed', 'Records already used on documents are kept, and listed'],
    };
  },
  // the service writes `records_import_undone` with the batch as its entity, inside this transaction
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Remove the records an import created, keeping any that are already in use; do not use it to delete one record — use its own delete command.',
    example: { batchId: 'imp_0123456789abcdef' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The batch id is not one of ours.', next: 'Send the batch id the import answered with.' },
      { code: 'NOT_FOUND', when: 'Nothing is left from that import, or it belongs to another workspace.', next: 'Check the import in this workspace.' },
      { code: 'FORBIDDEN', when: 'A bookkeeper undoes an accounts import.', next: 'Ask an owner or accountant to undo the chart import.' },
    ],
  },
};

// --------------------------------------------------------------------------- change a role

export const workspaceUpdateRoleInput = z.object({
  role: z.enum(['owner', 'accountant', 'bookkeeper', 'viewer']),
  targetUid: optionalId200,
}).strict();

type UpdateRoleResult = { targetUid: string; role: string; previousRole: string };

export const workspaceUpdateRoleCommand: CommandDefinition<typeof workspaceUpdateRoleInput, UpdateRoleResult> = {
  name: 'workspace.updaterole', apiKeyScope: 'write:workspaces',
  // #840: who may run the workspace, and whether it is deleted, is a signed-in owner's decision, not an API key's
  peopleOnly: true,
  input: workspaceUpdateRoleInput,
  roles: OWNERS,
  async prepare(_ctx, input) {
    // the uid comes from the path (PATCH) or the body (POST); the route resolved the pair before parsing
    return { targetUid: input.targetUid || '' };
  },
  async handler(ctx, tx, input) {
    const targetUid = (input.targetUid || (ctx.prepared as { targetUid: string }).targetUid) as string;
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const data = (await tx.get(ref)).data();
    if (!data) throw new WorkspaceAdminError(404, 'Workspace not found', 'WORKSPACE_NOT_FOUND');
    // #840: a role is changed for someone already in the workspace; a stranger (or a blank id) joins through an invite
    if (!targetUid || !isWorkspaceMemberData(data, { uid: targetUid }, ctx.workspaceId)) {
      throw new WorkspaceAdminError(404, 'That person is not a member of this workspace. Invite them instead (workspace.invite).', 'NOT_A_MEMBER');
    }
    const { count, ownerUids } = countWorkspaceOwners(data);
    const previousRole = (data.roles as Record<string, string> | undefined)?.[targetUid] || (data.uid === targetUid ? 'owner' : 'viewer');
    // the creator always counts as owner, so never store another role for them; protect the last owner too
    if (input.role !== 'owner' && (data.uid === targetUid || (ownerUids.includes(targetUid) && count <= 1))) {
      throw new WorkspaceAdminError(400, 'Cannot demote the person who created the workspace, or its last owner.', 'LAST_OWNER_PROTECTION');
    }
    // PR-037: a delegation must not outlive its delegator or its delegate. Drop grants the target gave
    // (they are no longer an owner/accountant to hand authority over), and grants to the target that
    // would now hand approval to a viewer.
    const delegates = Array.isArray(data.approvalDelegates) ? data.approvalDelegates as Array<{ from: string; to: string; until: string }> : [];
    const approving = (r: string) => r === 'owner' || r === 'accountant';
    const nextRole = input.role;
    const keptDelegates = delegates.filter((d) => {
      if (d.from === targetUid && !approving(nextRole)) return false;
      if (d.to === targetUid && nextRole === 'viewer') return false;
      return true;
    });
    tx.update(ref, { roles: { ...((data.roles as Record<string, string>) || {}), [targetUid]: input.role }, approvalDelegates: keptDelegates, updatedAt: new Date().toISOString() });
    // S-15: the person is told their new role, not when they changed it themselves; after the commit,
    // so a rolled-back change says nothing and a replayed one says it once
    if (previousRole !== input.role) {
      const label = (r: string) => ROLE_LABEL[r] || r;
      ctx.afterCommit(async () => {
        await notify(ctx.db, {
          workspaceId: ctx.workspaceId, kind: 'member.role_changed', title: `Your role is now ${label(input.role)}`,
          message: `In this workspace you are now ${label(input.role)} (before: ${label(previousRole)}). What you can see and change follows the new role.`,
          eventKey: `role:${targetUid}:${previousRole}:${input.role}:${Date.now()}`, actorUid: ctx.actor, onlyUids: [targetUid],
        });
      });
    }
    // SEC-12: every owner hears that the circle of owners grew
    if (input.role === 'owner' && previousRole !== 'owner') {
      ctx.afterCommit(async () => {
        await alertOwnerAdded(ctx.db, { workspaceId: ctx.workspaceId, email: ctx.user?.email, targetUid, previousRole });
      });
    }
    return { targetUid, role: input.role, previousRole };
  },
  async preview(ctx, input) {
    const targetUid = input.targetUid || '';
    const data = (await ctx.db.collection('workspaces').doc(ctx.workspaceId).get()).data() || {};
    const previousRole = (data.roles as Record<string, string> | undefined)?.[targetUid] || (data.uid === targetUid ? 'owner' : 'viewer');
    return {
      title: `Make ${targetUid} ${ROLE_LABEL[input.role] || input.role}`,
      lines: [`Before: ${ROLE_LABEL[previousRole] || previousRole}`, 'They are told and see what their new role allows'],
    };
  },
  audit(_input, result) {
    return {
      action: 'ROLE_CHANGE',
      entityType: 'workspace',
      entityId: result.targetUid,
      description: `${result.targetUid} moved from ${result.previousRole} to ${result.role}`,
      details: { targetUid: result.targetUid, beforeRole: result.previousRole, afterRole: result.role },
    };
  },
  inverse(_input, result) {
    return { command: 'workspace.updaterole', input: { targetUid: result.targetUid, role: result.previousRole } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Change what one member of the workspace may do by giving them another role; do not use it to invite someone — that is workspace.invite.',
    example: { targetUid: 'uid_123', role: 'accountant' },
    refusals: [
      { code: 'LAST_OWNER_PROTECTION', when: 'The person is the creator or the last owner and the new role is not owner.', next: 'Make another owner first, then change this one.' },
      { code: 'NOT_FOUND', when: 'The workspace does not exist, or the person is not one of its members.', next: 'Choose a workspace you own, or invite the person with workspace.invite.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner to change the role.' },
    ],
  },
};

// --------------------------------------------------------------------------- invite a person

/** Invitations still waiting for an answer and not yet expired: each one will take a seat when accepted. */
async function pendingInvites(
  db: CommandContext['db'],
  workspaceId: string,
  read: (query: ReturnType<ReturnType<CommandContext['db']['collection']>['where']>) => Promise<{ docs: Array<{ data(): unknown }> }>,
): Promise<number> {
  const rows = await read(db.collection('invites').where('workspaceId', '==', workspaceId));
  const now = Date.now();
  return rows.docs.filter(doc => {
    const invite = doc.data() as { status?: string; expiresAt?: string };
    return (invite.status ?? 'pending') === 'pending' && !(invite.expiresAt && Date.parse(invite.expiresAt) <= now);
  }).length;
}

export const workspaceInviteInput = z.object({
  email: z.string().email().max(200),
  role: z.enum(['owner', 'accountant', 'bookkeeper', 'viewer']).default('viewer'),
}).strict();

type InviteResult = { invite: { id?: string; inviteId?: string; workspaceId: string; email: string; role: string; expiresAt: string; token: string; status: string } };

export const workspaceInviteCommand: CommandDefinition<typeof workspaceInviteInput, InviteResult, { maxSeats: number; usedSeats: number }> = {
  name: 'workspace.invite', apiKeyScope: 'write:workspaces',
  // #840: who may run the workspace, and whether it is deleted, is a signed-in owner's decision, not an API key's
  peopleOnly: true,
  input: workspaceInviteInput,
  roles: OWNERS,
  async prepare(ctx) {
    const data = (await ctx.db.collection('workspaces').doc(ctx.workspaceId).get()).data();
    if (!data) throw new WorkspaceAdminError(404, 'Workspace not found', 'WORKSPACE_NOT_FOUND');
    const members: string[] = Array.isArray(data.members) ? data.members : [];
    // #1335 B7: resolve the effective plan the same way /status and workspaceUsage do, so an
    // expired grant (whose mirrored plan the sweep has not cleared yet) does not let invitations
    // through at the mirrored plan's seats while the screens report the effective plan's
    const grantState = await workspaceGrantState(ctx.db, data, ctx.workspaceId);
    const effective = resolveEffectiveEntitlement(
      { ...data, id: ctx.workspaceId, ownerUids: workspaceOwnerUids(data), plan: String(data.plan ?? 'free').toLowerCase() },
      grantState.covering,
      new Date(),
    );
    // plan's seats, at least 5; bypass billing has no cap — the one seat-limit rule (#1335 B7)
    const maxSeats = seatLimitFor(effective.effectivePlan, data.maxSeats);
    // unique people: the creator is counted once (ACC-1b); a pending invitation holds a seat too (#840)
    const usedSeats = new Set([...members, String(data.uid || 'owner')]).size
      + await pendingInvites(ctx.db, ctx.workspaceId, query => query.get());
    const bypassed = await workspaceBillingBypassed(ctx.db, data, ctx.workspaceId);
    if (!bypassed && usedSeats >= maxSeats) {
      throw new WorkspaceAdminError(402, `Payment Required: Workspace seat limit reached (${usedSeats}/${maxSeats} seats used). Upgrade plan to invite more team members.`, 'SEAT_LIMIT_REACHED');
    }
    return { maxSeats, usedSeats, bypassed };
  },
  async handler(ctx, tx, input) {
    const invite = generateInviteToken(ctx.workspaceId, input.email, input.role);
    // the seats may have filled between the check and the commit: re-read inside the transaction
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const data = (await tx.get(ref)).data();
    if (!data) throw new WorkspaceAdminError(404, 'Workspace not found', 'WORKSPACE_NOT_FOUND');
    const members: string[] = Array.isArray(data.members) ? data.members : [];
    // #840: checked again inside the write, whatever prepare saw, with the pending invitations counted.
    // #1335 B7: the same effective-plan resolution as prepare — an expired grant's mirrored plan
    // must not let the write through at seats the screens no longer report.
    const grantState = await workspaceGrantState(ctx.db, data, ctx.workspaceId, new Date(), tx);
    const effective = resolveEffectiveEntitlement(
      { ...data, id: ctx.workspaceId, ownerUids: workspaceOwnerUids(data), plan: String(data.plan ?? 'free').toLowerCase() },
      grantState.covering,
      new Date(),
    );
    const seatsNow = new Set([...members, String(data.uid || 'owner')]).size
      + await pendingInvites(ctx.db, ctx.workspaceId, query => tx.get(query) as never);
    const bypassed = await workspaceBillingBypassed(ctx.db, data, ctx.workspaceId, new Date(), tx);
    const maxSeatsNow = seatLimitFor(effective.effectivePlan, data.maxSeats);
    if (!bypassed && seatsNow >= maxSeatsNow) {
      throw new WorkspaceAdminError(402, `Payment Required: Workspace seat limit reached (${seatsNow}/${maxSeatsNow} seats used). Upgrade plan to invite more team members.`, 'SEAT_LIMIT_REACHED');
    }
    const id = invite.id || invite.token;
    tx.set(ctx.db.collection('invites').doc(id), { ...invite, invitedByUid: ctx.actor, createdAt: new Date().toISOString() });
    ctx.afterCommit(async () => {
      await notify(ctx.db, {
        workspaceId: ctx.workspaceId, kind: 'member.invited',
        title: `${invite.email} was invited`,
        message: `Invited as ${invite.role} by ${ctx.email || 'a team member'}.`,
        eventKey: `member.invited:${id}`, actorUid: ctx.actor,
      });
    });
    return { invite: { ...invite, id } };
  },
  async preview(ctx, input) {
    return { title: `Invite ${input.email}`, lines: [`As ${ROLE_LABEL[input.role] || input.role}`, 'The invitation says who sent it and which workspace it is for'] };
  },
  audit(_input, result) {
    return {
      action: 'INVITE_SENT',
      entityType: 'workspace',
      entityId: result.invite.id || result.invite.token,
      description: `Invite sent to ${result.invite.email} with role ${result.invite.role}`,
      details: { email: result.invite.email, role: result.invite.role, inviteId: result.invite.id },
    };
  },
  inverse(_input, result) {
    const inviteId = result.invite.id;
    return inviteId ? { command: 'workspace.revokeinvite', input: { inviteId } } : null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Invite one person by e-mail to join this workspace in a role; do not use it to mint an API key — that is apikey.provision.',
    example: { email: 'sam@example.com', role: 'bookkeeper' },
    refusals: [
      { code: 'PAYMENT_REQUIRED', when: 'The plan has no free seat left.', next: 'Upgrade the plan or remove a member first.' },
      { code: 'NOT_FOUND', when: 'The workspace does not exist.', next: 'Choose a workspace you own.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner to invite them.' },
    ],
  },
};

// --------------------------------------------------------------------------- schedule the deletion

export const workspaceScheduleDeletionInput = z.object({}).strict();

type ScheduleDeletionResult = { scheduledPurgeAt: string; graceDays: number };

export const workspaceScheduleDeletionCommand: CommandDefinition<typeof workspaceScheduleDeletionInput, ScheduleDeletionResult> = {
  name: 'workspace.scheduledeletion', apiKeyScope: 'write:workspaces',
  // #840: who may run the workspace, and whether it is deleted, is a signed-in owner's decision, not an API key's
  peopleOnly: true,
  input: workspaceScheduleDeletionInput,
  roles: OWNERS,
  async handler(ctx, tx) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const data = (await tx.get(ref)).data();
    if (!data) throw new WorkspaceAdminError(404, 'Workspace not found', 'WORKSPACE_NOT_FOUND');
    const now = new Date();
    // the workspace's own recovery window, as the retention screen reads it (`scheduledPurgeAt`)
    const graceDays = retentionFor(data).deletionGraceDays;
    const purgeAt = scheduledPurgeAt(data, now);
    tx.update(ref, {
      status: 'pending_deletion',
      deletedAt: now.toISOString(),
      scheduledPurgeAt: purgeAt,
      updatedAt: now.toISOString(),
    });
    return { scheduledPurgeAt: purgeAt, graceDays };
  },
  async preview() {
    return {
      title: 'Schedule this workspace for deletion',
      lines: ['Nothing is removed at once: the workspace stops accepting changes', 'An owner can restore it inside the recovery window'],
    };
  },
  audit(_input, result) {
    return {
      action: 'WORKSPACE_DELETION_SCHEDULED',
      entityType: 'workspace',
      entityId: 'self',
      description: `Workspace marked for deletion, scheduled for purge on ${result.scheduledPurgeAt}`,
      details: { scheduledPurgeAt: result.scheduledPurgeAt },
    };
  },
  inverse(_input, result) {
    return result ? { command: 'workspace.canceldeletion', input: {} } : null;
  },
  risk: 'normal',
  describe: {
    sentence: 'Schedule this workspace for deletion after its recovery window, keeping the books readable until then; do not use it to remove one record.',
    example: {},
    refusals: [
      { code: 'NOT_FOUND', when: 'The workspace does not exist.', next: 'Choose an existing workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner to schedule it.' },
    ],
  },
};

/**
 * The chart as a template, kept for the next workspace.
 *
 * "Save current workspace as template" was `addDoc(collection(db, 'customTemplates'), …)` from the tab: the `uid`, the
 * `createdAt` and the whole account list were whatever the open page had in memory — an account added in another tab
 * ten seconds ago was missing, and an account archived there was still in the snapshot. The template is then offered
 * by `workspace.applytemplate`, so a stale capture becomes a wrong chart in a *new* workspace.
 *
 * So the accounts are read here, at the moment of the save, from the workspace's own chart (active ones only — a
 * template of an archived account would resurrect it), and the owner and the clock come from the session.
 */
export const workspaceSaveTemplateInput = z.object({
  name: trimmedLabel120,
}).strict();

type SaveTemplateInput = z.output<typeof workspaceSaveTemplateInput>;
export type TemplateSaved = { id: string; name: string; accounts: number };

export const workspaceSaveTemplateCommand: CommandDefinition<typeof workspaceSaveTemplateInput, TemplateSaved> = {
  name: 'workspace.savetemplate', apiKeyScope: 'write:workspaces',
  input: workspaceSaveTemplateInput,
  roles: ACCOUNTANTS,
  async handler(ctx: CommandContext, tx, input: SaveTemplateInput) {
    const workspaceSnapshot = await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId));
    const workspace = (workspaceSnapshot.data() || {}) as Record<string, unknown>;
    const chart = await ctx.db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get();
    const accounts = chart.docs
      .map((doc: { data: () => unknown }) => doc.data() as Record<string, unknown>)
      .filter((account: Record<string, unknown>) => !account.archived && account.isActive !== false)
      .map((account: Record<string, unknown>) => ({ code: account.code, name: account.name, type: account.type, category: account.category }));
    if (accounts.length === 0) {
      throw Object.assign(new HttpError('An empty chart cannot be saved as a template.', 409), { code: 'CONFLICT' });
    }
    const ref = ctx.db.collection('customTemplates').doc();
    tx.set(ref, {
      name: input.name,
      industry: String(workspace.businessType || 'generic'),
      accounts,
      analyticalTopology: workspace.analyticalTopology || {},
      uid: ctx.actor,
      createdAt: new Date().toISOString(),
    });
    return { id: ref.id, name: input.name, accounts: accounts.length };
  },
  async preview(_ctx: CommandContext, input: SaveTemplateInput) {
    return { title: `Save this chart as “${input.name}”`, lines: ['Only active accounts are kept.'] };
  },
  audit(_input: SaveTemplateInput, result: TemplateSaved) {
    return {
      action: 'WORKSPACE_TEMPLATE_SAVED',
      entityType: 'customTemplates',
      entityId: result.id,
      description: `Saved the chart as the template ${result.name}`,
      details: { name: result.name, accounts: result.accounts },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Capture this workspace’s active chart as a reusable template; do not use it to change the chart — saving a template writes nothing to the books.',
    example: { name: 'Signed-up clone' },
    refusals: [
      { code: 'CONFLICT', when: 'The workspace has no active accounts to capture.', next: 'Add accounts first, or start the new workspace from a built-in template.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask a workspace owner or accountant to save the template.' },
    ],
    next: [{ command: 'workspace.applytemplate', label: 'Start a new workspace from it' }],
  },
};
