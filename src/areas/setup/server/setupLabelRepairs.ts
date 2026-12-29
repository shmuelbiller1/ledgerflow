/**
 * Repairing labels in books with entries: merge one value into another, move a value under another parent, or close a
 * value. Every entry and its history stay; closed months are never touched. A preview says how many entries change
 * before anything is saved. The shape follows account.merge: owners and accountants only, one audit line.
 */
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { postingLock, worldValuesOfEntry, workspaceRole } from '../../../lib/periodLock';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import type { SetupPlan } from '../../../lib/setupPlan';

export type LabelRepair = NonNullable<SetupPlan['labelRepairs']>[number];

export interface LabelRepairResult {
  label: string; action: LabelRepair['action']; from: string; into?: string; parent?: string;
  entriesChange: number; closedEntries: number; closedMonths: string[];
}
export interface LabelRepairPreview { repairs: LabelRepairResult[]; entriesChange: number; closedEntries: number; closedMonths: string[] }

const mapId = (codeOf: ReadonlyMap<string, string> | undefined, label: string, code: string) => codeOf?.get(`${label}/${code}`) ?? code;

function replaceInDimensions<T>(value: T, label: string, from: string, into: string): { value: T; changes: number } {
  let changes = 0;
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'dimensions' && inner && typeof inner === 'object' && !Array.isArray(inner)) {
        const dims = { ...(inner as Record<string, unknown>) };
        if (dims[label] === from) { dims[label] = into; changes++; }
        out[key] = dims;
      } else out[key] = visit(inner);
    }
    return out;
  };
  return { value: visit(value) as T, changes };
}

async function planAndRun(db: Firestore, input: { workspaceId: string; uid: string; email?: string; repairs: readonly LabelRepair[]; codeOf?: ReadonlyMap<string, string> }, apply: boolean): Promise<LabelRepairPreview> {
  const wsRef = db.collection('workspaces').doc(input.workspaceId);
  const workspace = (await wsRef.get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw Object.assign(new Error('Workspace not found'), { status: 404 });
  const role = workspaceRole(workspace, input.uid);
  if (role !== 'owner' && role !== 'accountant') throw Object.assign(new Error('Only owners and accountants repair labels'), { status: 403 });
  const entries = (await db.collection('transactions').where('workspaceId', '==', input.workspaceId).get()).docs;
  const repairs: LabelRepairResult[] = [];
  const updates: Array<{ id: string; original: Record<string, unknown>; next: Record<string, unknown> }> = [];
  for (const repair of input.repairs) {
    const from = mapId(input.codeOf, repair.label, repair.from);
    const into = repair.into ? mapId(input.codeOf, repair.label, repair.into) : undefined;
    const parent = repair.parent ? mapId(input.codeOf, repair.label, repair.parent) : undefined;
    let entriesChange = 0, closedEntries = 0;
    const closedMonths: string[] = [];
    if (repair.action === 'merge' && into) {
      for (const doc of entries) {
        const data = doc.data() as Record<string, unknown>;
        const changed = replaceInDimensions(data, repair.label, from, into);
        if (!changed.changes) continue;
        const date = typeof data.date === 'string' ? data.date : '';
        if (postingLock(date, workspace as never, input.uid, worldValuesOfEntry(data as never, workspace as never))) {
          closedEntries++;
          const month = date.slice(0, 7);
          if (month && !closedMonths.includes(month)) closedMonths.push(month);
          continue;
        }
        entriesChange++;
        if (apply) updates.push({ id: doc.id, original: data, next: changed.value as Record<string, unknown> });
      }
    }
    repairs.push({ label: repair.label, action: repair.action, from: repair.from, ...(repair.into ? { into: repair.into } : {}), ...(repair.parent ? { parent: repair.parent } : {}), entriesChange, closedEntries, closedMonths });
    if (apply) {
      const fromId = `${input.workspaceId}_${repair.label}_${from}`;
      const toId = into ? `${input.workspaceId}_${repair.label}_${into}` : '';
      const now = new Date().toISOString();
      if (repair.action === 'merge' || repair.action === 'close' || repair.action === 'move') {
        await db.runTransaction(async (tx: Transaction) => {
          const ref = db.collection('dimensionNodes').doc(fromId);
          const snap = await tx.get(ref);
          const node = snap.data();
          if (!node || node.workspaceId !== input.workspaceId) return;
          if (repair.action === 'move') tx.update(ref, { ...(parent ? { parentId: parent } : {}), updatedAt: now });
          else tx.update(ref, { status: 'archived', updatedAt: now });
          if (repair.action === 'merge' && toId) {
            const targetRef = db.collection('dimensionNodes').doc(toId);
            const target = (await tx.get(targetRef)).data();
            if (target && target.workspaceId === input.workspaceId && node.description) {
              const aliases = Array.isArray(target.aliases) ? target.aliases as string[] : [];
              if (!aliases.includes(String(node.description))) tx.update(targetRef, { aliases: [...aliases, String(node.description)].slice(0, 50), updatedAt: now });
            }
          }
        });
      }
    }
  }
  if (apply) {
    for (const update of updates) {
      await db.runTransaction(async (tx: Transaction) => {
        const ref = db.collection('transactions').doc(update.id);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        tx.set(ref, update.next, { merge: false });
      });
    }
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, ...(input.email ? { email: input.email } : {}),
      action: 'LABELS_REPAIRED', entityType: 'workspaces', entityId: input.workspaceId,
      details: {
        description: `Repaired labels: ${repairs.map(r => `${r.action} ${r.label} ${r.from}${r.into ? ` → ${r.into}` : ''} (${r.entriesChange} entries moved${r.closedEntries ? `, ${r.closedEntries} kept in closed months` : ''})`).join('; ')}`,
        repairs,
      },
    });
  }
  const entriesChange = repairs.reduce((s, r) => s + r.entriesChange, 0);
  const closedEntries = repairs.reduce((s, r) => s + r.closedEntries, 0);
  return { repairs, entriesChange, closedEntries, closedMonths: [...new Set(repairs.flatMap(r => r.closedMonths))] };
}

export function previewLabelRepairs(db: Firestore, input: { workspaceId: string; uid: string; repairs: readonly LabelRepair[]; codeOf?: ReadonlyMap<string, string> }): Promise<LabelRepairPreview> {
  return planAndRun(db, input, false);
}

export function applyLabelRepairs(db: Firestore, input: { workspaceId: string; uid: string; email?: string; repairs: readonly LabelRepair[]; codeOf?: ReadonlyMap<string, string> }): Promise<LabelRepairPreview> {
  return planAndRun(db, input, true);
}
