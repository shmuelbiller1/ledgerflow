/**
 * H04 (#1470): workspace rollout controls. The workspace row stores one explicit on/off switch per
 * kind of work; a missing row or switch means off. Only an owner changes a switch, and the change
 * is audited by the workspace.rollout command.
 */
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { workspaceRole } from '../../../lib/periodLock';
import {
  isRolloutControl,
  rolloutOffCode,
  rolloutOffMessage,
  rolloutOn,
  type RolloutControl,
  type RolloutControls,
} from '../domain/rolloutControls';

export class RolloutSettingError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'RolloutSettingError';
  }
}

export interface RolloutBlock {
  status: 409;
  code: string;
  message: string;
  control: RolloutControl;
}

/** Null when the work may run; otherwise the clear refusal for this workspace and kind of work. */
export async function rolloutBlock(
  db: Firestore,
  workspaceId: string,
  control: RolloutControl,
): Promise<RolloutBlock | null> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (rolloutOn(workspace, control)) return null;
  return { status: 409, code: rolloutOffCode(control), message: rolloutOffMessage(control), control };
}

export function assertRollout(workspace: Record<string, unknown> | null | undefined, control: RolloutControl): void {
  if (rolloutOn(workspace, control)) return;
  throw new RolloutSettingError(409, rolloutOffMessage(control), rolloutOffCode(control));
}

export interface RolloutWriteResult {
  workspaceId: string;
  control: RolloutControl;
  on: boolean;
  previous: boolean;
  rolloutControls: RolloutControls;
}

export async function setRolloutControlInTransaction(
  db: Firestore,
  tx: Transaction,
  input: { workspaceId: string; uid: string; email?: string; control: unknown; on: unknown },
): Promise<RolloutWriteResult> {
  if (!isRolloutControl(input.control)) throw new RolloutSettingError(400, 'Choose one rollout control');
  if (typeof input.on !== 'boolean') throw new RolloutSettingError(400, 'Send whether the control is on (true or false)');
  const control = input.control;
  const on = input.on;
  const at = new Date().toISOString();
  const ref = db.collection('workspaces').doc(input.workspaceId);
  const workspace = (await tx.get(ref)).data();
  if (!workspace) throw new RolloutSettingError(404, 'Workspace not found');
  if (workspaceRole(workspace, input.uid) !== 'owner') {
    throw new RolloutSettingError(403, 'Only an owner can change rollout controls');
  }
  const before = (workspace.rolloutControls || {}) as RolloutControls;
  const previous = rolloutOn(workspace, control);
  const rolloutControls: RolloutControls = { ...before, [control]: { enabled: on, byUid: input.uid, at } };
  tx.update(ref, { rolloutControls, updatedAt: at });
  return { workspaceId: input.workspaceId, control, on, previous, rolloutControls };
}

export async function setRolloutControl(
  db: Firestore,
  input: { workspaceId: string; uid: string; email?: string; control: unknown; on: unknown },
): Promise<RolloutWriteResult> {
  return db.runTransaction(tx => setRolloutControlInTransaction(db, tx, input));
}
