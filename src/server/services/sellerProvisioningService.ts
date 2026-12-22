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
  keyId?: string;
  name: string;
  currency: string;
  groupId?: string;
  clientReference?: string;
  now?: string;
}

export function sellerGroupProblem(group: Record<string, unknown> | undefined, sellerWorkspaceId: string, sellerUid: string): string | null {
  if (!group) return 'Group not found';
  if (group.ownerUid !== sellerUid) return 'Only the group owner can provision a client book into this group';
  const ids = Array.isArray(group.workspaceIds) ? group.workspaceIds as string[] : [];
  if (!ids.includes(sellerWorkspaceId)) return 'The seller workspace must belong to the group before provisioning client books into it';
  if (ids.length >= MAX_GROUP_MEMBERS) return `A group holds ${MAX_GROUP_MEMBERS} workspaces at most`;
  return null;
}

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
    ...parsed.data,
    id,
    uid: input.sellerUid,
    createdAt: now,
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
