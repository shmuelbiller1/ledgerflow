/** Reading stored access grants (#1335 A5): the one place a `platformGrants` row becomes a record. */
import { createHash } from 'node:crypto';
import type { Firestore, Transaction, Query } from '../db/firestore';
import type { PlatformGrantActor, PlatformGrantKind, PlatformGrantLevel, PlatformGrantRecord, PlatformGrantScope } from '../../lib/entitlements';

export const WAITING_PREFIX = 'grant_wait_';
export const addressOf = (email: string): string => email.trim().toLowerCase();
/** Where access waits for an address without an account: one row per address, so two administrators cannot leave two. */
export const waitingRowOf = (db: Firestore, email: string) =>
  db.collection('platformGrants').doc(WAITING_PREFIX + createHash('sha256').update(addressOf(email)).digest('hex').slice(0, 40));

/** One stored grant row, read strictly: a field of the wrong type is left out, never trusted. */
export function grantFromDoc(id: string, data: Record<string, unknown>): PlatformGrantRecord {
  return {
    // a waiting row is used again for its address, so its id also names which time this was
    id: typeof data.generation === 'string' ? `${id}-${data.generation}` : id,
    uid: String(data.uid || ''),
    ...(typeof data.email === 'string' ? { email: data.email } : {}),
    kind: (data.kind === 'tester' ? 'tester' : 'complimentary') as PlatformGrantKind,
    ...(data.level === 'full' || data.level === 'growth' || data.level === 'pro'
      ? { level: data.level as PlatformGrantLevel }
      : {}),
    scope: (data.scope === 'selected_workspaces' ? 'selected_workspaces' : 'all_owned_workspaces') as PlatformGrantScope,
    ...(Array.isArray(data.workspaceIds) ? { workspaceIds: data.workspaceIds.map(String) } : {}),
    reason: String(data.reason || ''),
    ...(typeof data.purpose === 'string' ? { purpose: data.purpose } : {}),
    ...(typeof data.aiCredits === 'number' && Number.isSafeInteger(data.aiCredits) && data.aiCredits > 0 ? { aiCredits: data.aiCredits } : {}),
    ...(Number.isSafeInteger(data.durationDays) && Number(data.durationDays) > 0 && Number(data.durationDays) <= 3650 ? { durationDays: Number(data.durationDays) } : {}),
    grantedBy: (data.grantedBy as PlatformGrantActor) || { uid: '', email: '' },
    grantedAt: String(data.grantedAt || ''),
    expiresAt: typeof data.expiresAt === 'string' ? data.expiresAt : null,
    status: (data.status === 'revoked' ? 'revoked' : data.status === 'expired' ? 'expired' : data.status === 'waiting' ? 'waiting' : 'active'),
    revokedAt: typeof data.revokedAt === 'string' ? data.revokedAt : null,
    revokedBy: (data.revokedBy as PlatformGrantActor | undefined) || null,
    revokeReason: typeof data.revokeReason === 'string' ? data.revokeReason : null,
  };
}

type Snap = { docs: Array<{ id: string; data: () => Record<string, unknown> }> };

/** Run a query either on the plain database or inside a transaction (reads must use `t`). */
export async function readQuery(db: Firestore, q: Query<unknown>, t?: Transaction): Promise<Snap> {
  return (t ? t.get(q as never) : q.get()) as Promise<Snap>;
}

/** Every grant record of these people, read in groups: a page of workspaces needs one or two reads, not one per owner. */
export async function grantsForOwners(db: Firestore, uids: string[]): Promise<PlatformGrantRecord[]> {
  const unique = [...new Set(uids.filter(Boolean))];
  const found: PlatformGrantRecord[] = [];
  for (let i = 0; i < unique.length; i += 100) {
    const snap = await readQuery(db, db.collection('platformGrants').where('uid', 'in', unique.slice(i, i + 100)));
    found.push(...snap.docs.map(d => grantFromDoc(d.id, d.data() || {})));
  }
  return found.sort((a, b) => (b.grantedAt || '').localeCompare(a.grantedAt || ''));
}
