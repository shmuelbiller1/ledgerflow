/**
 * #1335 E13: audited platform support notes on a person or a workspace. Notes are server-only,
 * bounded, mask card numbers, and never put their body into the audit row.
 */
import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { maskCardNumbers } from '../../lib/cardNumberMask';
import { writeServerAuditLog } from './auditLogService';

const TARGET_TYPES = ['user', 'workspace'] as const;
export type AdminNoteTargetType = (typeof TARGET_TYPES)[number];

export interface AdminNote {
  id: string;
  targetType: AdminNoteTargetType;
  targetId: string;
  workspaceId: string;
  body: string;
  reason: string;
  authorUid: string;
  authorEmail: string;
  createdAt: string;
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

const ID_SHAPE = /^[A-Za-z0-9_.:-]{1,200}$/;

export async function listAdminNotes(
  db: Firestore, targetTypeRaw: string, targetIdRaw: string, limitRaw = 100,
): Promise<AdminNote[]> {
  if (!(TARGET_TYPES as readonly string[]).includes(targetTypeRaw)) throw httpError(400, 'targetType must be user or workspace');
  if (!ID_SHAPE.test(targetIdRaw)) throw httpError(400, 'Invalid target id');
  const limit = Math.min(200, Math.max(1, Math.trunc(Number(limitRaw) || 100)));
  const snap = await db.collection('adminNotes')
    .where('targetType', '==', targetTypeRaw)
    .where('targetId', '==', targetIdRaw)
    .limit(limit)
    .get();
  return snap.docs.map(d => d.data() as AdminNote)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

/** Add a note to an existing user or workspace. The target must exist (no dangling notes). */
export async function addAdminNote(
  db: Firestore,
  actor: { uid: string; email: string },
  input: { targetType: string; targetId: string; body: string; reason: string },
): Promise<AdminNote> {
  if (!(TARGET_TYPES as readonly string[]).includes(input.targetType)) throw httpError(400, 'targetType must be user or workspace');
  const targetType = input.targetType as AdminNoteTargetType;
  const targetId = String(input.targetId || '').trim();
  if (!ID_SHAPE.test(targetId)) throw httpError(400, 'Invalid target id');
  const bodyRaw = String(input.body || '').trim();
  if (!bodyRaw) throw httpError(400, 'Write the note first');
  if (bodyRaw.length > 2000) throw httpError(400, 'The note can be at most 2000 characters');
  const reason = String(input.reason || '').trim();
  if (reason.length < 3) throw httpError(400, 'A short reason is required');
  if (reason.length > 200) throw httpError(400, 'The reason can be at most 200 characters');

  let workspaceId = 'system';
  if (targetType === 'user') {
    const user = await db.collection('users').doc(targetId).get();
    if (!user.exists) throw httpError(404, 'No account uses this user id');
  } else {
    const ws = await db.collection('workspaces').doc(targetId).get();
    if (!ws.exists) throw httpError(404, 'Workspace not found');
    workspaceId = targetId;
  }

  const id = `note_${crypto.randomUUID()}`;
  const record: AdminNote = {
    id, targetType, targetId, workspaceId,
    body: maskCardNumbers(bodyRaw),
    reason,
    authorUid: actor.uid,
    authorEmail: actor.email,
    createdAt: new Date().toISOString(),
  };
  await db.collection('adminNotes').doc(id).set(record);
  await writeServerAuditLog({
    workspaceId: 'system', uid: actor.uid, email: actor.email,
    action: 'ADMIN_NOTE_ADDED', entityType: 'adminNotes', entityId: id,
    details: {
      description: `Added an admin note on ${targetType} ${targetId}: ${reason}`,
      targetType, targetId, noteId: id, reason,
    },
  }, { db });
  return record;
}
