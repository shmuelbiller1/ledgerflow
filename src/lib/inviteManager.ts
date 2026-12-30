import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { WorkspaceInvite } from '../types';

let cachedInviteSecret: string | undefined;
let inviteSecretLoaded = false;

/**
 * SEC-18: the invite token secret is read once at startup into this module (the only module that signs
 * and verifies invites). All other code asks `getInviteSecret()` instead of reading the environment.
 */
export function inviteSecretFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { variable: 'INVITE_SECRET' | 'JWT_SECRET' | 'SYSTEM_SALT'; value: string } | undefined {
  if (env.INVITE_SECRET) return { variable: 'INVITE_SECRET', value: env.INVITE_SECRET };
  if (env.JWT_SECRET) return { variable: 'JWT_SECRET', value: env.JWT_SECRET };
  // Local development and tests may still use the system salt when no invite secret is set.
  if (env.NODE_ENV !== 'production' && env.SYSTEM_SALT) {
    return { variable: 'SYSTEM_SALT', value: env.SYSTEM_SALT };
  }
  return undefined;
}

export function initInviteSecret(env: NodeJS.ProcessEnv = process.env): string {
  const found = inviteSecretFromEnv(env);
  if (!found) {
    cachedInviteSecret = undefined;
    inviteSecretLoaded = false;
    throw new Error('INVITE_SECRET or JWT_SECRET environment variable is required for signing and verifying workspace invites.');
  }
  cachedInviteSecret = found.value;
  inviteSecretLoaded = true;
  return found.value;
}

export function getInviteSecret(): string {
  if (!inviteSecretLoaded) initInviteSecret();
  if (!cachedInviteSecret) {
    throw new Error('INVITE_SECRET or JWT_SECRET environment variable is required for signing and verifying workspace invites.');
  }
  return cachedInviteSecret;
}

export function generateInviteToken(
  workspaceId: string,
  email: string,
  role: 'owner' | 'accountant' | 'bookkeeper' | 'viewer' = 'viewer',
  secretKey = getInviteSecret()
): WorkspaceInvite {
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const inviteId = `inv_${randomBytes(9).toString('hex')}`; // not guessable (Sonar S2245)
  const cleanEmail = email.toLowerCase().trim();

  const token = createHmac('sha256', secretKey)
    .update(`${workspaceId}:${cleanEmail}:${role}:${expiresAt}:${inviteId}`)
    .digest('hex');

  return {
    id: inviteId,
    inviteId,
    workspaceId,
    email: cleanEmail,
    role,
    expiresAt,
    token,
    signature: token,
    status: 'pending'
  };
}

export function verifyInviteTokenSignature(
  invite: { workspaceId: string; email: string; role?: string; expiresAt: string; inviteId?: string; id?: string; token: string; signature?: string },
  secretKey = getInviteSecret()
): boolean {
  const inviteId = invite.inviteId || invite.id || '';
  const cleanEmail = invite.email.toLowerCase().trim();
  const role = invite.role || 'viewer';
  const expectedToken = createHmac('sha256', secretKey)
    .update(`${invite.workspaceId}:${cleanEmail}:${role}:${invite.expiresAt}:${inviteId}`)
    .digest('hex');

  const providedToken = invite.token || invite.signature || '';
  const bufA = Buffer.from(providedToken, 'hex');
  const bufB = Buffer.from(expectedToken, 'hex');

  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
