/**
 * Repair labels in books with entries (merge a value, move it under a parent, close it). Entries and history stay,
 * closed months are never touched, a preview says how many entries change, and one audit line records the yes.
 */
import type { Firestore, Transaction } from "../../../server/db/firestore";
import { postingLock, worldValuesOfEntry, workspaceRole } from "../../../lib/periodLock";
import { writeServerAuditLog } from "../../../server/services/auditLogService";
import { ledgerWrite } from "../../../server/services/ledgerDoor";
import type { SetupPlan } from "../../../lib/setupPlan";
import { labelIn } from "../../../lib/canonicalLineDimensions";

export type LabelRepair = NonNullable<SetupPlan["labelRepairs"]>[number];
export interface LabelRepairResult {
  label: string;
  action: LabelRepair["action"];
  from: string;
  into?: string;
  parent?: string;
  entriesChange: number;
  closedEntries: number;
  closedMonths: string[];
}
export interface LabelRepairPreview {
  repairs: LabelRepairResult[];
  entriesChange: number;
  closedEntries: number;
  closedMonths: string[];
}
interface RepairInput {
  workspaceId: string;
  uid: string;
  email?: string;
  repairs: readonly LabelRepair[];
  codeOf?: ReadonlyMap<string, string>;
}

const mapId = (codeOf: ReadonlyMap<string, string> | undefined, label: string, code: string) => codeOf?.get(`${label}/${code}`) ?? code;

function replaceInDimensions<T>(value: T, label: string, from: string, into: string): { value: T; changes: number } {
  let changes = 0;
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(node as Record<string, unknown>)) {
      if (key === "dimensions" && inner && typeof inner === "object" && !Array.isArray(inner)) {
        const dims = { ...(inner as Record<string, unknown>) };
        if (labelIn(dims, label) === from) {
          dims[label] = into;
          changes++;
        }
        out[key] = dims;
      } else out[key] = visit(inner);
    }
    return out;
  };
  return { value: visit(value) as T, changes };
}

async function planAndRun(db: Firestore, input: RepairInput, apply: boolean): Promise<LabelRepairPreview> {
  const wsRef = db.collection("workspaces").doc(input.workspaceId);
  const workspace = (await wsRef.get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw Object.assign(new Error("Workspace not found"), { status: 404 });
  const role = workspaceRole(workspace, input.uid);
  if (role !== "owner" && role !== "accountant") throw Object.assign(new Error("Only owners and accountants repair labels"), { status: 403 });
  const entries = (await db.collection("transactions").where("workspaceId", "==", input.workspaceId).get()).docs;
  const repairs: LabelRepairResult[] = [];
  const working = new Map<string, Record<string, unknown>>();
  const entryEdits = new Map<string, Array<{ label: string; from: string; into: string }>>();
  const now = new Date().toISOString();
  for (const repair of input.repairs) {
    const from = mapId(input.codeOf, repair.label, repair.from);
    const into = repair.into ? mapId(input.codeOf, repair.label, repair.into) : undefined;
    const parent = repair.parent ? mapId(input.codeOf, repair.label, repair.parent) : undefined;
    let entriesChange = 0,
      closedEntries = 0;
    const closedMonths: string[] = [];
    if (repair.action === "merge" && into)
      for (const doc of entries) {
        const data = working.get(doc.id) ?? (doc.data() as Record<string, unknown>);
        const changed = replaceInDimensions(data, repair.label, from, into);
        if (!changed.changes) continue;
        const date = typeof data.date === "string" ? data.date : "";
        if (postingLock(date, workspace as never, input.uid, worldValuesOfEntry(data as never, workspace as never))) {
          closedEntries++;
          const month = date.slice(0, 7);
          if (month && !closedMonths.includes(month)) closedMonths.push(month);
          continue;
        }
        entriesChange++;
        working.set(doc.id, changed.value as Record<string, unknown>);
        if (apply) {
          const edits = entryEdits.get(doc.id) ?? [];
          edits.push({ label: repair.label, from, into });
          entryEdits.set(doc.id, edits);
        }
      }
    repairs.push({
      label: repair.label,
      action: repair.action,
      from: repair.from,
      ...(repair.into ? { into: repair.into } : {}),
      ...(repair.parent ? { parent: repair.parent } : {}),
      entriesChange,
      closedEntries,
      closedMonths,
    });
    if (!apply || !["merge", "close", "move"].includes(repair.action)) continue;
    const fromRef = db.collection("dimensionNodes").doc(`${input.workspaceId}_${repair.label}_${from}`);
    const toRef = into ? db.collection("dimensionNodes").doc(`${input.workspaceId}_${repair.label}_${into}`) : undefined;
    await db.runTransaction(async (tx: Transaction) => {
      const node = (await tx.get(fromRef)).data();
      if (!node || node.workspaceId !== input.workspaceId) return;
      const target = repair.action === "merge" && toRef && node.description ? (await tx.get(toRef)).data() : undefined;
      if (repair.action === "move")
        tx.update(fromRef, {
          ...(parent ? { parentId: parent } : {}),
          updatedAt: now,
        });
      else tx.update(fromRef, { status: "archived", updatedAt: now });
      if (target) {
        const aliases = Array.isArray(target.aliases) ? (target.aliases as string[]) : [];
        if (target.workspaceId === input.workspaceId && !aliases.includes(String(node.description)))
          tx.update(toRef!, {
            aliases: [...aliases, String(node.description)].slice(0, 50),
            updatedAt: now,
          });
      }
    });
  }
  if (apply) {
    for (const [entryId, edits] of entryEdits)
      await db.runTransaction(async (tx: Transaction) => {
        const ref = db.collection("transactions").doc(entryId);
        const snap = await tx.get(ref);
        if (!snap.exists) return;
        let next = snap.data() as Record<string, unknown>;
        for (const edit of edits) next = replaceInDimensions(next, edit.label, edit.from, edit.into).value as Record<string, unknown>;
        await ledgerWrite(tx, ref, next, { existing: true });
      });
    await writeServerAuditLog({
      workspaceId: input.workspaceId,
      uid: input.uid,
      ...(input.email ? { email: input.email } : {}),
      action: "LABELS_REPAIRED",
      entityType: "workspaces",
      entityId: input.workspaceId,
      details: {
        description: `Repaired ${repairs.length} label(s), ${repairs.reduce((s, r) => s + r.entriesChange, 0)} entries changed`,
        repairs,
      },
    }, { db });
  }
  return {
    repairs,
    entriesChange: repairs.reduce((s, r) => s + r.entriesChange, 0),
    closedEntries: repairs.reduce((s, r) => s + r.closedEntries, 0),
    closedMonths: [...new Set(repairs.flatMap((r) => r.closedMonths))],
  };
}

export function previewLabelRepairs(db: Firestore, input: RepairInput): Promise<LabelRepairPreview> {
  return planAndRun(db, input, false);
}
export function applyLabelRepairs(db: Firestore, input: RepairInput): Promise<LabelRepairPreview> {
  return planAndRun(db, input, true);
}
