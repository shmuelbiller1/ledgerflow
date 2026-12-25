import { OWNERS } from './types';
import { signInRequired } from './sharedRefusals';
import { trimmedText, optionalBool, z } from '../../lib/validation';
import { activeCoveringGrants, mirrorForOutcome } from '../services/platformGrantService';
import { aiCreditsMirrorUpdate } from '../services/platformGrantCredits';
import { claimWaitingGrant } from '../services/waitingGrants';
import { assertEntityCapacity } from '../services/planLimitEnforcement';
import type { CommandDefinition } from './types';

/**
 * The two rows a person needs before any workspace exists to send a command to: their own profile, and the first
 * workspace they own.
 *
 * Both were written from `useLedgerData`'s subscription callbacks — the same `setDoc` a ledger screen used, in an
 * `onSnapshot` that fires whenever the collection is empty. Three things go wrong there and none of them are
 * visible from the screen: two tabs opening at once both see an empty collection and both write, so a person gets
 * two personal workspaces; a failure arrives inside a listener where there is nothing to retry; and the row is
 * written without the audit trail every other row in the product carries.
 *
 * These are `scope: 'person'` commands, the same shape as `groups.*`: they act on the caller's own account, so the
 * runner asks only for a signed-in person. `workspace.create` is the one command whose workspace is the row it
 * writes, which is why it cannot be workspace-scoped.
 */
const text = (max: number) => trimmedText.max(max);

export const userProvisionInput = z.object({}).strict();

export type UserProfileRow = {
  uid: string;
  email: string;
  role: 'client';
  createdAt: string;
};

export type UserProvisionResult = { profile: UserProfileRow; created: boolean };

export const userProvisionCommand: CommandDefinition<typeof userProvisionInput, UserProvisionResult> = {
  name: 'user.provision', apiKeyScope: 'write:workspaces',
  input: userProvisionInput,
  roles: OWNERS,
  scope: 'person',
  async handler(ctx, tx) {
    const ref = ctx.db.collection('users').doc(ctx.actor);
    const snapshot = await tx.get(ref);
    // access an administrator gave to this address before it had an account; the browser runs this once per visit
    await claimWaitingGrant(ctx.db, tx, { uid: ctx.actor, email: ctx.email, emailConfirmed: ctx.user.email_verified === true });
    if (snapshot.exists) {
      // a profile that exists is left exactly as it is: this is the row the person's own name and role live on,
      // and a bootstrap that runs on every sign-in must not reset either
      return { profile: snapshot.data() as UserProfileRow, created: false };
    }
    const profile: UserProfileRow = {
      uid: ctx.actor,
      email: ctx.email || '',
      role: 'client',
      createdAt: new Date().toISOString(),
    };
    tx.set(ref, profile);
    return { profile, created: true };
  },
  async preview(ctx) {
    const snapshot = await ctx.db.collection('users').doc(ctx.actor).get();
    return snapshot.exists
      ? { title: 'Your profile is already set up', lines: ['Nothing will be written'] }
      : { title: 'Create your profile', lines: [ctx.email || ctx.actor, 'A person profile, not a workspace role'] };
  },
  audit(_input, result) {
    return result.created
      ? { action: 'USER_PROVISIONED', entityType: 'users', entityId: result.profile.uid, description: 'Created the person profile on first sign-in' }
      : null;
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Create the signed-in person’s own profile row if it is missing; do not use it to change a name, an email or a role — those are set elsewhere.',
    example: {},
    refusals: [
      { code: 'INVALID_INPUT', when: 'The input carries any field.', next: 'Send an empty object: the profile is built from the signed-in person.' },
      signInRequired,
    ],
    next: [{ command: 'workspace.create', label: 'Open your first workspace' }],
  },
};

export const workspaceCreateInput = z.object({
  name: text(120).optional(),
  businessType: text(40).optional(),
  /** the new book's currency: asked for, never assumed — a book with no currency cannot price anything */
  currency: text(3).length(3),
  /**
   * The caller's single personal workspace: the same row every time. Asking twice returns the one they have
   * instead of opening a second empty book, and it keeps working after that workspace is deleted or purged,
   * because the answer is read from the row and not from a replay of an old request.
   */
  personal: optionalBool,
}).strict();
type WorkspaceCreateInput = z.output<typeof workspaceCreateInput>;

export type WorkspaceRow = { id: string; uid: string; name: string; businessType: string; currency: string; createdAt: string; ownerEmail?: string; ownerName?: string; rolloutControls?: Record<string, never> };
export type WorkspaceCreateResult = { workspace: WorkspaceRow; created: boolean };

/**
 * The row id of a person's personal workspace.
 *
 * base64url so the id is injective: `personal-` plus the uid with punctuation stripped could give two people the
 * same row, and this is the one row whose id is derived rather than generated.
 */
const personalWorkspaceId = (uid: string) => `personal-${Buffer.from(uid, 'utf8').toString('base64url')}`;

export const workspaceCreateCommand: CommandDefinition<typeof workspaceCreateInput, WorkspaceCreateResult> = {
  name: 'workspace.create', apiKeyScope: 'write:workspaces',
  input: workspaceCreateInput,
  roles: OWNERS,
  scope: 'person',
  async handler(ctx, tx, input: WorkspaceCreateInput) {
    // the caller owns what it creates, on the same field the database's `lf_ws_role` already reads
    const ref = ctx.db.collection('workspaces').doc(input.personal ? personalWorkspaceId(ctx.actor) : undefined);
    if (input.personal) {
      const existing = await tx.get(ref);
      if (existing.exists) {
        // the row is the answer: no write, no audit line, and the person is never left without a workspace because
        // a request they made last month is on record
        return { workspace: { id: ref.id, ...(existing.data() as Omit<WorkspaceRow, 'id'>) }, created: false };
      }
    }
    const workspace: WorkspaceRow = {
      id: ref.id,
      uid: ctx.actor,
      name: input.name || 'Personal Workspace',
      businessType: input.businessType || 'personal',
      currency: input.currency.toUpperCase(),
      createdAt: new Date().toISOString(),
      ownerEmail: ctx.email || '',
      ownerName: String((ctx.user as { name?: string }).name || ''),
      // H04 (#1470): every rollout control starts off; an owner turns each kind on separately.
      rolloutControls: {},
    };
    const { id: _rowId, ...row } = workspace;
    // CR6: owned workspaces count against the person's effective plan entity allowance (first book always allowed).
    await assertEntityCapacity(tx, ctx.db, ctx.actor, ref.id, new Date());
    // A covering grant follows the person into their new workspace (review P2): live enforcement
    // already honours it, and the stored mirror is what the seat gate reads — without this the
    // future-workspace grant could never deliver unlimited access through the UI. All reads come
    // before the write (transaction rule).
    const covering = await activeCoveringGrants(ctx.db, [ctx.actor], ref.id, new Date(), tx);
    const mirror = covering.length
      ? { ...mirrorForOutcome(row as Record<string, unknown>, covering, null, new Date().toISOString()), ...aiCreditsMirrorUpdate(row as Record<string, unknown>, covering, new Date()) }
      : {};
    tx.set(ref, { ...row, ...mirror });
    return { workspace, created: true };
  },
  async preview(ctx, input: WorkspaceCreateInput) {
    const existing = input.personal
      ? await ctx.db.collection('workspaces').doc(personalWorkspaceId(ctx.actor)).get()
      : undefined;
    if (existing?.exists) return { title: 'You already have your personal workspace', lines: ['Nothing will be written'] };
    return {
      title: `Open the workspace “${input.name || 'Personal Workspace'}”`,
      lines: [
        'You are its owner; no books, accounts or documents are created with it',
        `Books open in ${input.currency.toUpperCase()}`,
      ],
    };
  },
  audit(_input, result) {
    return result.created
      ? {
        action: 'WORKSPACE_CREATED',
        entityType: 'workspaces',
        entityId: result.workspace.id,
        description: `Opened the workspace “${result.workspace.name}”`,
        details: { name: result.workspace.name, currency: result.workspace.currency },
      }
      : null;
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Open a new empty workspace that you own; do not use it to copy, import or seed another workspace’s books — an import is its own command.',
    example: { name: 'Personal Workspace', businessType: 'personal', currency: 'USD', personal: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The currency is not three letters, or the input carries unexpected fields.', next: 'Send a name, a business type and a three-letter currency: the workspace’s amounts are kept in it, so there is no default.' },
      { code: 'ENTITY_CAPACITY_EXCEEDED', when: 'The person already owns the number of workspaces their plan allows.', next: 'Upgrade the workspace plan in Settings → Billing & Plan to create more workspaces.' },
      signInRequired,
    ],
    next: [{ command: 'workspace.modules', label: 'Choose which screens this workspace shows' }],
  },
};
