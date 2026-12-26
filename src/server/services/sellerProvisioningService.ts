/**
 * #1319 Path A seller provisioning.
 *
 * A seller (an owner using their own workspace, or a workspace-scoped API key with the
 * `write:workspaces` scope for that workspace) provisions a client's independent book (a new
 * workspace). The new book stays owned by the seller's account, can join a group the seller owns
 * and that contains the seller's own workspace, and carries an explicit
 * `provisionedBySeller` marker. It never sets a paid plan, bypass, Stripe field, subscription,
 * price or charge. No client user is created or invited here.
 */
import crypto from 'node:crypto';
import { WorkspaceSchema } from '../../schemas';
import { NEW_WORKSPACE_MODULES } from '../../lib/modules';
import { MAX_GROUP_MEMBERS } from '../../lib/workspaceGroups';

export class SellerProvisioningError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
    this.name = 'SellerProvisioningError';
  }
}

export interface SellerClientWorkspaceInput {
  sellerWorkspaceId: string;
  sellerUid: string;
  sellerEmail?: string;
  /** The API key that provisioned the book, when a key was used. */
  keyId?: string;
  name: string;
  currency: string;
  groupId?: string;
  clientReference?: string;
  now?: string;
}

/** Why a seller may not add a child book to a group, or null. */
export function sellerGroupProblem(group: Record<string, unknown> | undefined, sellerWorkspaceId: string, sellerUid: string): string | null {
  if (!group) return 'Group not found';
  if (group.ownerUid !== sellerUid) return 'Only the group owner can provision a client book into this group';
  const ids = Array.isArray(group.workspaceIds) ? group.workspaceIds as string[] : [];
  if (!ids.includes(sellerWorkspaceId)) return 'The seller workspace must belong to the group before provisioning client books into it';
  if (ids.length >= MAX_GROUP_MEMBERS) return `A group holds ${MAX_GROUP_MEMBERS} workspaces at most`;
  return null;
}

/** Build the new independent client workspace record. Throws SellerProvisioningError on invalid input. */
export function buildProvisionedClientWorkspace(input: SellerClientWorkspaceInput): Record<string, unknown> {
  if (!/^[A-Za-z]{3}$/.test(String(input.currency || '').trim())) {
    throw new SellerProvisioningError(400, 'Say the three-letter currency of the client book', 'INVALID_INPUT');
  }
  const currency = input.currency.trim().toUpperCase();
  const name = String(input.name || '').trim();
  const now = input.now || new Date().toISOString();
  const parsed = WorkspaceSchema.safeParse({ name, currency, isClosed: false, uid: input.sellerUid, createdAt: now });
  if (!parsed.success) {
    throw new SellerProvisioningError(400, 'Validation Error: ' + parsed.error.issues.map(e => `${e.path.join('.')}: ${e.message}`).join(', '), 'INVALID_INPUT');
  }
  const id = `ws_${crypto.randomUUID().replace(/-/g, '')}`;
  const data: Record<string, unknown> = {
    modules: NEW_WORKSPACE_MODULES,
    // H04 (#1470): independent rollout controls start off for a new workspace.
    rolloutControls: {},
    ...parsed.data,
    id,
    uid: input.sellerUid,
    createdAt: now,
    // Server-only provenance. No plan/bypass/stripe/subscription/billing field is written.
    provisionedBySeller: {
      sellerWorkspaceId: input.sellerWorkspaceId,
      sellerUid: input.sellerUid,
      ...(input.sellerEmail ? { sellerEmail: input.sellerEmail } : {}),
      ...(input.keyId ? { keyId: input.keyId } : {}),
      ...(input.clientReference ? { clientReference: input.clientReference.trim().slice(0, 100) } : {}),
      provisionedAt: now,
      path: 'A',
    },
  };
  return data;
}
