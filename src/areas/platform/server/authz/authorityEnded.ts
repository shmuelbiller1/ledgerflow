/**
 * Lifecycle: the authority-ended event (spec "Lifecycle: the authority-ended event").
 * Every removal, demotion, suspension or deletion goes through endAuthority(): it writes one
 * authorityEvents row in the same transaction and calls every registered revoker with that tx.
 */
import { randomUUID } from 'node:crypto';
import type { Transaction } from '../../../../server/db/firestore';
import type { Principal, Role } from '../../domain/authz/types';
import { systemRuntime } from '../systemRuntime';

export type AuthorityChange =
  | { kind: 'member_removed' | 'member_left'; workspaceId: string; uid: string }
  | { kind: 'role_lowered'; workspaceId: string; uid: string; from: Role; to: Role }
  | { kind: 'person_suspended' | 'person_deleted'; uid: string }
  | { kind: 'admin_grant_revoked'; uid: string }
  | { kind: 'workspace_frozen' | 'workspace_deleting'; workspaceId: string };

export interface Revoker {
  /** Stable id, listed in the map. */
  id: string;
  handles: AuthorityChange['kind'][];
  run(tx: Transaction, change: AuthorityChange): Promise<{ revoked: number }>;
}

const revokers = new Map<string, Revoker>();

export function registerRevoker(revoker: Revoker): void {
  if (!revoker.id.trim()) throw new Error('A revoker needs a stable id');
  if (revokers.has(revoker.id)) throw new Error(`Revoker ${revoker.id} is registered more than once`);
  if (revoker.handles.length === 0) throw new Error(`Revoker ${revoker.id} must handle at least one change kind`);
  revokers.set(revoker.id, revoker);
}

export function unregisterRevoker(id: string): boolean {
  return revokers.delete(id);
}

export function registeredRevokers(): string[] {
  return [...revokers.keys()].sort((a, b) => a.localeCompare(b));
}

export function revokersFor(kind: AuthorityChange['kind']): string[] {
  return [...revokers.values()].filter(revoker => revoker.handles.includes(kind)).map(revoker => revoker.id).sort((a, b) => a.localeCompare(b));
}

export interface AuthorityEventRow {
  /** Top-level scope used by the authorityEvents.workspace_id generated column. Absent on person-global events. */
  workspaceId?: string;
  kind: AuthorityChange['kind'];
  change: AuthorityChange;
  by: { kind: Principal['kind']; id: string };
  at: number;
  revokedBy: Record<string, number>;
}

/** Write one authorityEvents row and run every registered revoker in the same transaction. */
export async function endAuthority(tx: Transaction, change: AuthorityChange, by: Principal): Promise<AuthorityEventRow> {
  if (!tx || typeof tx.set !== 'function') throw new Error('endAuthority requires a transaction');
  const revokedBy: Record<string, number> = {};
  for (const revoker of revokers.values()) {
    if (!revoker.handles.includes(change.kind)) continue;
    const result = await revoker.run(tx, change);
    revokedBy[revoker.id] = result.revoked;
  }
  const workspaceId = 'workspaceId' in change ? change.workspaceId : undefined;
  const row: AuthorityEventRow = {
    ...(workspaceId ? { workspaceId } : {}),
    kind: change.kind,
    change,
    by: { kind: by.kind, id: by.id },
    at: systemRuntime.clock.now(),
    revokedBy,
  };
  tx.set(tx.db.collection('authorityEvents').doc(randomUUID()), row as unknown as Record<string, unknown>);
  return row;
}
