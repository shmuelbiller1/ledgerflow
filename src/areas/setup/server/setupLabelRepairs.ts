/**
 * Preview label repairs in books with entries (merge a value, move it under a parent, close it).
 * This PR only shows the preview and how many entries would change; it never saves a repair.
 */
import type { Firestore } from "../../../server/db/firestore";
import { postingLock, worldValuesOfEntry, workspaceRole } from "../../../lib/periodLock";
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
  repairs: readonly LabelRepair[];
}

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

export async function previewLabelRepairs(db: Firestore, input: RepairInput): Promise<LabelRepairPreview> {
  const wsRef = db.collection("workspaces").doc(input.workspaceId);
  const workspace = (await wsRef.get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw Object.assign(new Error("Workspace not found"), { status: 404 });
  const role = workspaceRole(workspace, input.uid);
  if (role !== "owner" && role !== "accountant") throw Object.assign(new Error("Only owners and accountants repair labels"), { status: 403 });
  const entries = (await db.collection("transactions").where("workspaceId", "==", input.workspaceId).get()).docs;
  const repairs: LabelRepairResult[] = [];
  for (const repair of input.repairs) {
    let entriesChange = 0,
      closedEntries = 0;
    const closedMonths: string[] = [];
    if (repair.action === "merge" && repair.into)
      for (const doc of entries) {
        const data = doc.data() as Record<string, unknown>;
        const changed = replaceInDimensions(data, repair.label, repair.from, repair.into);
        if (!changed.changes) continue;
        const date = typeof data.date === "string" ? data.date : "";
        if (postingLock(date, workspace as never, input.uid, worldValuesOfEntry(data as never, workspace as never))) {
          closedEntries++;
          const month = date.slice(0, 7);
          if (month && !closedMonths.includes(month)) closedMonths.push(month);
          continue;
        }
        entriesChange++;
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
  }
  return {
    repairs,
    entriesChange: repairs.reduce((s, r) => s + r.entriesChange, 0),
    closedEntries: repairs.reduce((s, r) => s + r.closedEntries, 0),
    closedMonths: [...new Set(repairs.flatMap((r) => r.closedMonths))],
  };
}
