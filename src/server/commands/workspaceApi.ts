import { OWNERS } from './types';
import { ownerRoleRequired } from './sharedRefusals';
import crypto from 'node:crypto';
import { optionalNonempty, nonempty, unknownDict, z } from '../../lib/validation';
import { WorkspaceSchema } from '../../schemas';
import { NEW_WORKSPACE_MODULES } from '../../lib/modules';
import { assertEntityCapacity } from '../services/planLimitEnforcement';
import { writeServerAuditLog } from '../services/auditLogService';
import { AuthError, authAdmin } from '../auth/supabaseAuth';
import { CommandRefusal } from '../utils/commandExecutor';
import { HttpError } from '../auth/requestUser';
import { countWorkspaceOwners } from '../services/workspaceOwners';
import { workspaceMemberIds } from '../../areas/platform/domain/workspaceMembership';
import { resolveWorkspaceSeatPolicy } from '../services/workspaceSeatPolicy';
import { restoreWorkspaceBackup, type RestoreResult } from '../services/workspaceRestoreService';
import type { AnyCommandDefinition, CommandDefinition } from './types';

const memberAddInput = z.object({ memberUid: optionalNonempty, email: optionalNonempty }).strict()
  .refine(v => v.memberUid || v.email, 'Either memberUid or email must be provided');
type MembersResult = { workspaceId: string; memberUid: string; members: string[]; changed: boolean; ownershipTransferredTo?: string };

export const workspaceMemberAddCommand: CommandDefinition<typeof memberAddInput, MembersResult, string> = {
  name: 'workspace.addmember', apiKeyScope: 'write:workspaces', input: memberAddInput, roles: OWNERS, capacity: 'seats',
  async prepare(_ctx, input) {
    if (input.memberUid) return input.memberUid;
    // PQ-4: someone without an account is invited (workspace.invite), never added under an id made up from their
    // email; any other failure of the lookup is an error, not a reason to invent a member
    try { return (await authAdmin.getUserByEmail(input.email!)).uid; } catch (err) {
      if (err instanceof AuthError && err.code === 'auth/user-not-found') {
        throw new CommandRefusal('No account uses this email yet. Send an invitation instead.', 404, 'NO_ACCOUNT');
      }
      throw err;
    }
  },
  async handler(ctx, tx) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const data = (await tx.get(ref)).data();
    if (!data) throw new HttpError('Workspace not found', 404);
    const uid = ctx.prepared as string;
    // Materialize the current canonical roster before adding an explicit `members` array.
    // Otherwise a legacy role-only workspace would lose every existing role-only member.
    const memberList: string[] = workspaceMemberIds(data);
    const changed = !memberList.includes(uid);
    if (changed) {
      // CR5: the capacity gate is the friendly early answer; this commit-boundary check is the
      // one that holds under concurrency and uses the same effective-plan and seat-count rule.
      const seat = await resolveWorkspaceSeatPolicy(ctx.db, ctx.workspaceId, data, new Date(), tx);
      if (!seat.bypassed && seat.usedSeats >= seat.maxSeats) {
        throw new CommandRefusal(`Payment Required: Plan user seat limit reached (${seat.usedSeats}/${seat.maxSeats}). Upgrade workspace plan to invite more team members.`, 402, 'SEAT_CAPACITY_EXCEEDED');
      }
      memberList.push(uid);
      tx.update(ref, { members: memberList, updatedAt: new Date().toISOString() });
    }
    return { workspaceId: ctx.workspaceId, memberUid: uid, members: memberList, changed };
  },
  async preview(_ctx, input) { return { title: 'Add a workspace member', lines: [input.memberUid || input.email!, 'The member list changes; no role is assigned'] }; },
  // MB1: every actual membership grant is audited once, transactionally with the change. A no-op
  // (the member was already present) or an idempotent replay returns null, so a retry never writes
  // a second row; only a real change does. The lookup the owner used (email) is recorded so the grant
  // is traceable, but no finer personal detail than the address they typed is logged.
  audit(input, result) {
    if (!result.changed) return null;
    const details: Record<string, unknown> = { addedUid: result.memberUid, memberCount: result.members.length };
    if (input && typeof input.email === 'string' && input.email) details.emailLookup = input.email;
    return {
      action: 'MEMBER_ADDED',
      entityType: 'workspace',
      entityId: result.workspaceId,
      description: `Member ${result.memberUid} added to workspace`,
      details,
    };
  },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Add a person to a workspace by user id or email; do not use it to assign a role, which is a separate action.', example: { memberUid: 'user_123' }, refusals: [
    ownerRoleRequired,
    { code: 'INVALID_INPUT', when: 'Neither user id nor email is given.', next: 'Send one of them.' },
    { code: 'NO_ACCOUNT', when: 'No account uses the email.', next: 'Invite the person with workspace.invite.' },
  ] },
};

const memberRemoveInput = z.object({ memberUid: nonempty }).strict();
export const workspaceMemberRemoveCommand: CommandDefinition<typeof memberRemoveInput, MembersResult> = {
  name: 'workspace.removemember', apiKeyScope: 'write:workspaces', input: memberRemoveInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const data = (await tx.get(ref)).data();
    if (!data) throw new HttpError('Workspace not found', 404);
    const { count, ownerUids } = countWorkspaceOwners(data);
    if (ownerUids.includes(input.memberUid) && count <= 1) throw new HttpError('Cannot demote or remove the last owner of the workspace.', 400);
    // The creator is an implicit owner because workspace.uid resolves to owner everywhere. Removing
    // only their members/roles entries would therefore report success while preserving full access.
    // Hand that authoritative owner identity to an existing co-owner in the same transaction.
    const ownershipTransferredTo = data.uid === input.memberUid
      ? ownerUids.find(uid => uid !== input.memberUid)
      : undefined;
    if (data.uid === input.memberUid && !ownershipTransferredTo) {
      throw new HttpError('Cannot remove the workspace creator until another owner can receive ownership.', 400);
    }
    const hadMembers = Array.isArray(data.members);
    const roles = { ...(data.roles || {}) }; delete roles[input.memberUid];
    const admins = { ...((data.admins && typeof data.admins === 'object' && !Array.isArray(data.admins)) ? data.admins as Record<string, unknown> : {}) };
    delete admins[input.memberUid];
    const nextData = {
      ...data,
      roles,
      admins,
      ...(hadMembers ? { members: (data.members as unknown[]).filter(member => member !== input.memberUid) } : {}),
      ...(ownershipTransferredTo ? { uid: ownershipTransferredTo } : {}),
    };
    const members = workspaceMemberIds(nextData);
    const apiKeys = await tx.get(ctx.db.collection('apiKeys').where('workspaceId', '==', ctx.workspaceId).where('uid', '==', input.memberUid));
    for (const key of apiKeys.docs) tx.delete(key.ref);
    // PR-037: a delegation must not outlive its delegator or its delegate, so drop every grant that
    // names the removed member on either side before the workspace row is written.
    const delegates = Array.isArray(data.approvalDelegates) ? data.approvalDelegates as Array<{ from: string; to: string; until: string }> : [];
    const keptDelegates = delegates.filter(d => d.from !== input.memberUid && d.to !== input.memberUid);
    // R4: a removed member's address must not stay on a scheduled report in this workspace.
    const removedProfile = (await tx.get(ctx.db.collection('users').doc(input.memberUid))).data();
    const removedEmail = typeof removedProfile?.email === 'string' ? removedProfile.email.trim().toLowerCase() : '';
    const scheduledReports = Array.isArray(data.scheduledReports) && removedEmail
      ? (data.scheduledReports as Array<Record<string, unknown>>).map(schedule => {
          if (!schedule || typeof schedule !== 'object' || !Array.isArray(schedule.recipients)) return schedule;
          return { ...schedule, recipients: (schedule.recipients as unknown[]).filter(to => typeof to !== 'string' || to.trim().toLowerCase() !== removedEmail) };
        })
      : undefined;
    tx.update(ref, {
      ...(hadMembers ? { members } : {}), roles, approvalDelegates: keptDelegates,
      ...(data.admins !== undefined ? { admins } : {}),
      ...(ownershipTransferredTo ? { uid: ownershipTransferredTo } : {}),
      ...(scheduledReports ? { scheduledReports } : {}),
      updatedAt: new Date().toISOString(),
    });
    return { workspaceId: ctx.workspaceId, memberUid: input.memberUid, members, changed: true, ...(ownershipTransferredTo ? { ownershipTransferredTo } : {}) };
  },
  async preview(ctx, input) {
    const workspace = (await ctx.db.collection('workspaces').doc(ctx.workspaceId).get()).data();
    const transfer = workspace?.uid === input.memberUid
      ? countWorkspaceOwners(workspace).ownerUids.find(uid => uid !== input.memberUid)
      : undefined;
    return { title: 'Remove a workspace member', lines: [input.memberUid, ...(transfer ? [`Workspace ownership transfers to ${transfer}`] : []), 'Their workspace role is removed too; the last owner cannot be removed'] };
  },
  audit(_input, result) {
    const details = { removedUid: result.memberUid, description: `Member ${result.memberUid} removed from workspace`, ...(result.ownershipTransferredTo ? { ownershipTransferredTo: result.ownershipTransferredTo } : {}) };
    return { action: 'MEMBER_REMOVED', entityType: 'workspace', entityId: result.workspaceId, description: details.description, details };
  },
  inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Remove a member and their workspace role; removing the creator transfers workspace ownership to an existing co-owner, and the last owner cannot be removed.', example: { memberUid: 'user_123' }, refusals: [
    ownerRoleRequired,
    { code: 'CONFLICT', when: 'The member is the last owner.', next: 'Add another owner first.' },
  ] },
};

const restoreInput = z.object({ backup: z.unknown() }).strict();
export const workspaceRestoreBackupCommand: CommandDefinition<typeof restoreInput, RestoreResult> = {
  name: 'workspace.restorebackup', apiKeyScope: 'write:workspaces', input: restoreInput, roles: OWNERS, maxAttempts: 16,
  async handler(ctx, tx, input) { return restoreWorkspaceBackup(ctx.db, ctx.workspaceId, input.backup, { uid: ctx.actor, email: ctx.email }, tx); },
  async preview() { return { title: 'Restore a workspace backup', lines: ['Replace the restorable records in this workspace; closed-period and backup integrity checks apply', 'Uploaded file bytes are not restored'] }; },
  // The restore service writes its detailed audit in the same transaction as the replacement.
  audit() { return null; }, inverse() { return null; }, risk: 'high',
  describe: { sentence: 'Replace the workspace books with a backup exported by the server; do not use it to undo one record, because it replaces the restorable workspace records.', example: { backup: { schemaVersion: 1 } }, refusals: [
    ownerRoleRequired,
    { code: 'CONFLICT', when: 'Closed books or a foreign record prevent replacement.', next: 'Use a valid current backup for this workspace.' },
  ] },
};

const workspaceProvisionInput = z.object({ fields: unknownDict }).strict();
export const workspaceApiCreateCommand: CommandDefinition<typeof workspaceProvisionInput, { workspace: Record<string, unknown> }> = {
  name: 'workspace.apicreate', apiKeyScope: 'write:workspaces', input: workspaceProvisionInput, scope: 'person', roles: OWNERS, denyWorkspaceApiKey: true, apiKeyAllowed: true,
  async handler(ctx, tx, input) {
    if (ctx.user.developerWorkspaceId) throw new HttpError('Forbidden: Workspace-scoped API keys cannot create workspaces', 403);
    // `workspace.create` asks for the currency and this must not be looser than it (AI #1 audit, #1287):
    // the schema's USD default would silently open a dollar book for an API caller who meant another money.
    const asked = (input.fields as { currency?: unknown }).currency;
    if (typeof asked !== 'string' || !/^[A-Za-z]{3}$/.test(asked.trim())) {
      throw new HttpError('Validation Error: currency: say the three-letter currency the new workspace keeps its amounts in', 400);
    }
    const validation = WorkspaceSchema.safeParse({ ...input.fields, currency: asked.trim().toUpperCase(), id: undefined, uid: ctx.actor, admins: undefined, isClosed: false, lockDate: undefined, createdAt: new Date().toISOString() });
    if (!validation.success) throw new HttpError('Validation Error: ' + validation.error.issues.map(e => `${e.path.join('.')}: ${e.message}`).join(', '), 400);
    const newId = `ws_${crypto.randomUUID().replace(/-/g, '')}`;
    const workspace = { modules: NEW_WORKSPACE_MODULES, ...validation.data, id: newId, uid: ctx.actor, createdAt: validation.data.createdAt || new Date().toISOString() };
    const ref = ctx.db.collection('workspaces').doc(newId);
    if ((await tx.get(ref)).exists) throw new HttpError('Workspace ID already exists', 409);
    await assertEntityCapacity(tx, ctx.db, ctx.actor, newId, new Date());
    tx.create(ref, workspace);
    // Person-scope audit must name the newly created workspace, not person:<uid>.
    await writeServerAuditLog({ workspaceId: newId, uid: ctx.actor, email: ctx.email, action: 'WORKSPACE_CREATED', entityType: 'workspace', entityId: newId, details: { description: `Created workspace "${workspace.name}"`, currency: workspace.currency } }, { db: ctx.db, tx });
    return { workspace };
  },
  async preview(_ctx, input) { return { title: 'Create a workspace', lines: [`Name: ${String(input.fields.name || '')}`, 'The signed-in person owns the new workspace'] }; },
  audit() { return null; }, inverse() { return null; }, risk: 'normal',
  describe: { sentence: 'Create a new workspace for the signed-in person through the developer API; do not use it to edit an existing workspace.', example: { fields: { name: 'New books', currency: 'USD' } }, refusals: [
    { code: 'FORBIDDEN', when: 'The API key is restricted to an existing workspace.', next: 'Sign in as a person or use an unscoped key.' },
    { code: 'INVALID_INPUT', when: 'The workspace fields fail validation.', next: 'Correct the workspace fields.' },
    { code: 'ENTITY_CAPACITY_EXCEEDED', when: 'The person already owns the number of workspaces their plan allows.', next: 'Upgrade the workspace plan in Settings → Billing & Plan to create more workspaces.' },
  ] },
};

export const WORKSPACE_API_COMMANDS: AnyCommandDefinition[] = [workspaceMemberAddCommand, workspaceMemberRemoveCommand, workspaceRestoreBackupCommand, workspaceApiCreateCommand];
