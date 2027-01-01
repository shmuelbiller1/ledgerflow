/**
 * #1335 E4: platform staff/admin invitations.
 *
 * An invitation is a durable pending record with a one-time token whose SHA-256 hash is stored.
 * No account, password or verification is created here: the invitee signs up and verifies their
 * own email through the normal auth flow, then accepts with the token. The invited role is held
 * until that acceptance; a retry with the same operation id replays the pending record and never
 * sends a second email.
 */
import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { isMailConfigured, sendMail } from './mailer';
import { writeServerAuditLog } from './auditLogService';
import { isDirectoryPlatformAdmin, loadActorAccess } from './supportRolesService';
import { setPlatformAdminRole } from './adminIdentityService';
import {
  SUPPORT_ROLE_MATRIX, isSupportRole, capabilitiesFor, type SupportRole,
} from '../../lib/supportRoles';
import { BRAND } from '../../config/brand';
import { emailButton, emailFrame, emailParagraph } from '../../lib/emailFrame';

export type InvitationRole = 'platform_admin' | SupportRole;
const INVITATION_ROLES: readonly InvitationRole[] = ['platform_admin', ...Object.keys(SUPPORT_ROLE_MATRIX) as SupportRole[]];
function isValidEmail(email: string): boolean {
  if (!email || email.length > 254 || /\s/.test(email)) return false;
  const at = email.indexOf('@');
  if (at <= 0 || at !== email.lastIndexOf('@') || at === email.length - 1) return false;
  const domain = email.slice(at + 1);
  if (!domain.includes('.')) return false;
  return domain.split('.').every(part => part.length > 0);
}
const TOKEN_PREFIX = 'inv_';

export interface AdminInvitation {
  id: string;
  email: string;
  role: InvitationRole;
  reason: string;
  invitedBy: { uid: string; email: string };
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  tokenHash: string;
  acceptedAt: string | null;
  acceptedByUid: string | null;
  revokedAt: string | null;
  revokedBy: { uid: string; email: string } | null;
  revokeReason: string | null;
  operationId: string | null;
}

function httpError(status: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function appBaseUrl(): string {
  try {
    const raw = getTrustedAppUrl();
    let end = raw.length;
    while (end > 0 && raw[end - 1] === '/') end -= 1;
    return raw.slice(0, end);
  } catch { return `https://${BRAND.domain}`; }
}

function effectiveStatus(inv: AdminInvitation, now: Date): AdminInvitation['status'] {
  if (inv.status === 'pending' && Date.parse(inv.expiresAt) <= now.getTime()) return 'expired';
  return inv.status;
}

/** What a caller may see: never the token hash. */
export function publicInvitation(inv: AdminInvitation, now = new Date()) {
  const { tokenHash: _tokenHash, ...rest } = inv;
  return { ...rest, status: effectiveStatus(inv, now) };
}

export function roleCapabilities(role: InvitationRole): string[] {
  if (role === 'platform_admin') return capabilitiesFor({ platformAdmin: true });
  return capabilitiesFor({ roles: [role], active: true });
}

export async function listAdminInvitations(db: Firestore, now = new Date(), limitRaw = 100) {
  const limit = Math.min(200, Math.max(1, Math.trunc(Number(limitRaw) || 100)));
  const snap = await db.collection('adminInvitations').limit(limit).get();
  return snap.docs.map(d => publicInvitation(d.data() as AdminInvitation, now))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

export interface CreateInvitationInput {
  email: string;
  role: string;
  reason: string;
  expiresInDays?: number;
  operationId?: string;
}

/**
 * Create and email one invitation. Fails closed when email delivery is not configured, before any
 * record is written, so an operator never believes an email was sent when it was not.
 */
export async function createAdminInvitation(
  db: Firestore,
  actor: { uid: string; email: string; platformAdmin: boolean },
  input: CreateInvitationInput,
  now = new Date(),
): Promise<{ invitation: ReturnType<typeof publicInvitation>; delivered: true; replayed: boolean }> {
  const email = String(input.email || '').trim().toLowerCase();
  if (!isValidEmail(email)) throw httpError(400, 'Enter a valid email address');
  if (!(INVITATION_ROLES as readonly string[]).includes(input.role)) throw httpError(400, 'Choose a valid invitation role');
  const role = input.role as InvitationRole;
  if (role === 'platform_admin' && !actor.platformAdmin) {
    throw httpError(403, 'Only a platform admin can invite another platform admin');
  }
  if (!isSupportRole(role) && role !== 'platform_admin') throw httpError(400, 'Choose a valid invitation role');
  const reason = String(input.reason || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  if (reason.length > 500) throw httpError(400, 'The reason is too long');
  const days = Math.min(30, Math.max(1, Math.trunc(Number(input.expiresInDays ?? 7) || 7)));
  const operationId = typeof input.operationId === 'string' && input.operationId.trim() ? input.operationId.trim().slice(0, 64) : null;

  if (operationId) {
    const prior = await db.collection('adminInvitations').where('operationId', '==', operationId).limit(1).get();
    if (!prior.empty) {
      return { invitation: publicInvitation(prior.docs[0].data() as AdminInvitation, now), delivered: true, replayed: true };
    }
  }
  const pending = await db.collection('adminInvitations').where('email', '==', email).where('status', '==', 'pending').limit(5).get();
  if (pending.docs.some(d => Date.parse((d.data() as AdminInvitation).expiresAt) > now.getTime())) {
    throw httpError(409, 'This email already has a pending staff invitation');
  }
  if (!isMailConfigured()) {
    throw httpError(503, 'Email delivery is not configured; the invitation was not created.');
  }

  const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
  const id = `inv_${crypto.randomUUID()}`;
  const invitation: AdminInvitation = {
    id, email, role, reason,
    invitedBy: { uid: actor.uid, email: actor.email },
    createdAt, expiresAt,
    status: 'pending',
    tokenHash: sha256(token),
    acceptedAt: null, acceptedByUid: null,
    revokedAt: null, revokedBy: null, revokeReason: null,
    operationId,
  };
  const link = `${appBaseUrl()}/#staff-invite?token=${encodeURIComponent(token)}`;
  const roleLabel = role === 'platform_admin' ? 'Platform administrator' : SUPPORT_ROLE_MATRIX[role].label;
  const html = emailFrame({
    bodyHtml: emailParagraph(`You were invited to join the ${escapeHtml(BRAND.name)} platform team as <strong>${escapeHtml(roleLabel)}</strong>.`)
      + emailParagraph(`Sign up or sign in with <strong>${escapeHtml(email)}</strong>, verify your email, then open this link to accept:`)
      + emailButton(link, 'Accept the invitation')
      + emailParagraph(`The invitation ends on ${escapeHtml(expiresAt)}. If you did not expect it, ignore this message.`),
  });
  const text = `You were invited to join the ${BRAND.name} platform team as ${roleLabel}.\n\n`
    + `Sign up or sign in with ${email}, verify your email, then open this link to accept:\n${link}\n\n`
    + `The invitation ends on ${expiresAt}.`;

  // Save the pending record before the email. If the save fails, no email leaves the building.
  const invitationRef = db.collection('adminInvitations').doc(id);
  await invitationRef.set(invitation);
  try {
    await sendMail({ to: email, subject: `${BRAND.name} platform team invitation`, html, text });
  } catch (err) {
    // The email was not accepted by the provider: remove the pending record so the address can be invited again.
    await invitationRef.delete().catch(() => undefined);
    throw httpError(502, `The invitation email could not be sent: ${err instanceof Error ? err.message : 'provider error'}`);
  }

  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'STAFF_INVITATION_SENT', entityType: 'adminInvitations', entityId: id,
    details: {
      description: `Invited ${email} as ${roleLabel}: ${reason}`,
      invitationId: id, role, expiresAt,
    },
  }, { db });
  return { invitation: publicInvitation(invitation, now), delivered: true, replayed: false };
}

export async function revokeAdminInvitation(
  db: Firestore,
  actor: { uid: string; email: string },
  invitationId: string,
  reasonRaw: string,
  now = new Date(),
): Promise<ReturnType<typeof publicInvitation>> {
  if (!/^inv_[A-Za-z0-9_-]{8,100}$/.test(invitationId)) throw httpError(400, 'Invalid invitation id');
  const reason = String(reasonRaw || '').trim();
  if (reason.length < 8) throw httpError(400, 'A reason of at least 8 characters is required');
  const ref = db.collection('adminInvitations').doc(invitationId);
  const snap = await ref.get();
  if (!snap.exists) throw httpError(404, 'Invitation not found');
  const inv = snap.data() as AdminInvitation;
  if (effectiveStatus(inv, now) === 'accepted') throw httpError(409, 'An accepted invitation cannot be revoked');
  if (effectiveStatus(inv, now) === 'revoked') return publicInvitation(inv, now);
  const next: AdminInvitation = {
    ...inv, status: 'revoked', revokedAt: now.toISOString(), revokedBy: { uid: actor.uid, email: actor.email }, revokeReason: reason,
  };
  await ref.set(next);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'STAFF_INVITATION_REVOKED', entityType: 'adminInvitations', entityId: invitationId,
    details: { description: `Revoked the staff invitation for ${inv.email}: ${reason}`, invitationId, reason },
  }, { db });
  return publicInvitation(next, now);
}

async function acceptAsStaff(
  db: Firestore, t: Transaction, actor: { uid: string; email: string }, invitation: AdminInvitation, now: Date,
): Promise<void> {
  const staffRef = db.collection('platformStaffRoles').doc(actor.uid);
  const existing = (await t.get(staffRef)).data() || {};
  const priorRoles = Array.isArray(existing.roles) && existing.status === 'active'
    ? existing.roles.filter(isSupportRole) : [];
  const roles = [...new Set([...priorRoles, invitation.role as SupportRole])].sort((a, b) => a.localeCompare(b));
  const stamp = now.toISOString();
  const history = [
    ...(Array.isArray(existing.history) ? existing.history : []),
    { at: stamp, by: invitation.invitedBy, roles, reason: `Accepted invitation ${invitation.id}: ${invitation.reason}`, action: 'assigned' },
  ].slice(-20);
  t.set(staffRef, {
    uid: actor.uid, email: actor.email, roles, status: 'active',
    reason: `Accepted invitation ${invitation.id}: ${invitation.reason}`,
    updatedAt: stamp, updatedBy: invitation.invitedBy, history,
  });
  t.set(db.collection('adminInvitations').doc(invitation.id), {
    ...invitation, status: 'accepted', acceptedAt: stamp, acceptedByUid: actor.uid,
  });
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'STAFF_INVITATION_ACCEPTED', entityType: 'adminInvitations', entityId: invitation.id,
    details: { description: `Accepted the platform staff invitation as ${roles.join(', ')}`, invitationId: invitation.id, roles },
  }, { db, tx: t });
}

/**
 * Accept an invitation as the signed-in invitee. The email must match the invitation and be
 * verified; nothing is granted before this succeeds.
 */
export async function acceptAdminInvitation(
  db: Firestore,
  user: { uid: string; email: string; emailVerified: boolean },
  tokenRaw: string,
  now = new Date(),
): Promise<{ accepted: true; alreadyAccepted?: boolean; role: InvitationRole; capabilities: string[] }> {
  const token = String(tokenRaw || '').trim();
  if (!/^inv_[A-Za-z0-9_-]{16,128}$/.test(token)) throw httpError(400, 'This invitation is not valid');
  const email = String(user.email || '').trim().toLowerCase();
  if (!email) throw httpError(403, 'Your sign-in has no email address');
  const hash = sha256(token);
  const snap = await db.collection('adminInvitations').where('tokenHash', '==', hash).limit(1).get();
  if (snap.empty) throw httpError(400, 'This invitation is not valid');
  const doc = snap.docs[0];
  const invitation = doc.data() as AdminInvitation;
  const status = effectiveStatus(invitation, now);
  if (status === 'accepted') {
    if (invitation.acceptedByUid === user.uid) {
      return { accepted: true, alreadyAccepted: true, role: invitation.role, capabilities: roleCapabilities(invitation.role) };
    }
    throw httpError(409, 'This invitation was already accepted');
  }
  if (status === 'revoked') throw httpError(400, 'This invitation was revoked');
  if (status === 'expired') throw httpError(400, 'This invitation has expired');
  if (!user.emailVerified) throw httpError(403, 'Verify your email address before accepting the invitation');
  if (invitation.email.toLowerCase() !== email) throw httpError(403, 'This invitation was sent to another email address');
  // Acceptance is a fresh authority check, not just a check at invitation creation. A demoted or
  // deleted inviter cannot leave a pending staff grant waiting for the invitee to use it later.
  const inviterAccess = invitation.invitedBy?.uid ? await loadActorAccess(db, invitation.invitedBy.uid) : undefined;
  if (!inviterAccess?.capabilities.includes('invitations.send')) {
    throw httpError(403, 'The person who sent this invitation no longer has invitation authority');
  }

  if (invitation.role === 'platform_admin') {
    // Directory authority: the same audited service the admin panel uses.
    if (!(await isDirectoryPlatformAdmin(db, invitation.invitedBy.uid))) {
      throw httpError(403, 'The inviting platform admin is no longer an administrator');
    }
    await setPlatformAdminRole(db, invitation.invitedBy, { uid: user.uid, email }, { makeAdmin: true });
    await db.collection('adminInvitations').doc(invitation.id).set({
      ...invitation, status: 'accepted', acceptedAt: now.toISOString(), acceptedByUid: user.uid,
    });
    await writeServerAuditLog({
      workspaceId: 'system', uid: user.uid, email,
      action: 'STAFF_INVITATION_ACCEPTED', entityType: 'adminInvitations', entityId: invitation.id,
      details: { description: 'Accepted the platform administrator invitation', invitationId: invitation.id, role: 'platform_admin' },
    }, { db });
  } else {
    await db.runTransaction(t => acceptAsStaff(db, t, { uid: user.uid, email }, invitation, now));
  }
  return { accepted: true, role: invitation.role, capabilities: roleCapabilities(invitation.role) };
}
