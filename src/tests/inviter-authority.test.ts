import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Firestore } from '../server/db/firestore';
import type { RequestUser } from '../server/auth/requestUser';
import type { CommandContext } from '../server/commands/types';
import { inviteAcceptCommand } from '../server/commands/invites';
import { generateInviteToken } from '../lib/inviteManager';
import { acceptAdminInvitation, type AdminInvitation } from '../server/services/adminInvitationService';
import { MemoryDb, owner } from './helpers/commandTestUtils';

const invitee: RequestUser = {
  uid: 'invitee-1', email: 'invitee@example.test', email_verified: true,
};

function workspaceInvite(inviter: { uid: string; role?: string } | null, legacy = false) {
  const db = new MemoryDb();
  const members = [owner.uid, ...(inviter && inviter.role ? [inviter.uid] : [])];
  db.seed('workspaces/ws-inviter', {
    uid: owner.uid, members, plan: 'growth', maxSeats: 5,
    roles: { [owner.uid]: 'owner', ...(inviter?.role ? { [inviter.uid]: inviter.role } : {}) },
  });
  const invite = generateInviteToken('ws-inviter', invitee.email || '', 'viewer');
  db.seed(`invites/${invite.id}`, {
    ...invite,
    ...(!legacy ? { invitedByUid: inviter?.uid ?? null } : {}),
  });
  const context = { db: db as unknown as Firestore, user: invitee } as unknown as CommandContext;
  return { db, invite, context };
}

async function preview(inviter: { uid: string; role?: string } | null, legacy = false) {
  const { invite, context } = workspaceInvite(inviter, legacy);
  return inviteAcceptCommand.preview(context, { token: invite.token });
}

test('workspace invite acceptance rechecks the inviter current ownership', async () => {
  await assert.doesNotReject(() => preview({ uid: owner.uid, role: 'owner' }));
  await assert.rejects(
    () => preview({ uid: 'former-owner', role: 'viewer' }),
    (error: unknown) => (error as { code?: string }).code === 'INVITER_NOT_AUTHORIZED',
  );
  await assert.rejects(
    () => preview(null),
    (error: unknown) => (error as { code?: string }).code === 'INVITER_NOT_AUTHORIZED',
    'an explicitly cleared inviter must not retain a usable invitation',
  );
});

test('workspace invite acceptance keeps the legacy no-inviter row in shadow and refuses it in enforce (Q1)', async () => {
  const previous = process.env.AUTHZ_MODE_COMMANDS;
  delete process.env.AUTHZ_MODE_COMMANDS;
  try {
    await assert.doesNotReject(() => preview(null, true), 'shadow keeps the old compatibility path');
  } finally {
    if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
    else process.env.AUTHZ_MODE_COMMANDS = previous;
  }
  process.env.AUTHZ_MODE_COMMANDS = 'enforce';
  try {
    await assert.rejects(
      () => preview(null, true),
      (error: unknown) => (error as { code?: string }).code === 'INVITER_NOT_AUTHORIZED',
    );
  } finally {
    if (previous === undefined) delete process.env.AUTHZ_MODE_COMMANDS;
    else process.env.AUTHZ_MODE_COMMANDS = previous;
  }
});

function staffInvitation(token: string): AdminInvitation {
  const now = new Date();
  return {
    id: `inv_${crypto.randomUUID()}`,
    email: invitee.email || '',
    role: 'support_viewer',
    reason: 'Support inbox coverage',
    invitedBy: { uid: 'former-access-manager', email: 'manager@example.test' },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
    status: 'pending',
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    acceptedAt: null,
    acceptedByUid: null,
    revokedAt: null,
    revokedBy: null,
    revokeReason: null,
    operationId: null,
  };
}

test('staff invite acceptance refuses a revoked inviter without granting the role', async () => {
  const db = new MemoryDb();
  const token = 'inv_1234567890abcdefghijklmnop';
  const invitation = staffInvitation(token);
  db.seed(`adminInvitations/${invitation.id}`, invitation as unknown as Record<string, unknown>);
  db.seed('platformStaffRoles/former-access-manager', {
    uid: invitation.invitedBy.uid, status: 'revoked', roles: ['access_manager'],
  });

  await assert.rejects(
    () => acceptAdminInvitation(db as unknown as Firestore, {
      uid: invitee.uid, email: invitee.email || '', emailVerified: true,
    }, token),
    (error: unknown) => (error as { status?: number }).status === 403,
  );
  assert.equal(db.read(`adminInvitations/${invitation.id}`)?.status, 'pending');
  assert.equal(db.read(`platformStaffRoles/${invitee.uid}`), undefined);
});

test('staff invite acceptance still succeeds with current invitation authority', async () => {
  const db = new MemoryDb();
  const token = 'inv_qrstuvwxyz0123456789';
  const invitation = staffInvitation(token);
  invitation.invitedBy = { uid: 'current-access-manager', email: 'manager@example.test' };
  db.seed(`adminInvitations/${invitation.id}`, invitation as unknown as Record<string, unknown>);
  db.seed('platformStaffRoles/current-access-manager', {
    uid: invitation.invitedBy.uid, status: 'active', roles: ['access_manager'],
  });

  const result = await acceptAdminInvitation(db as unknown as Firestore, {
    uid: invitee.uid, email: invitee.email || '', emailVerified: true,
  }, token);
  assert.equal(result.role, 'support_viewer');
  assert.deepEqual(db.read(`platformStaffRoles/${invitee.uid}`)?.roles, ['support_viewer']);
  assert.equal(db.read(`adminInvitations/${invitation.id}`)?.status, 'accepted');
});
