import type { Firestore } from "../../../server/db/firestore";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { DEFAULT_WORKSPACE_DIMENSIONS } from "../../../lib/dimensionUtils";
import type { ChartAccount, DimensionDefinition, DimensionNode } from "../../../types";
import { resolveAccountRole } from "../../../lib/accountUtils";
import { SETUP_INSTRUCTIONS } from "../domain/setupInstructions";
import type { SavedAccount } from "../domain/setupPlanSaveHelpers";
import type { PendingSetupPlan, SetupSaveResult } from "./setupPlanSave";

const SAVE_COLLECTION = "setupPlanSaves";

export async function readLabels(db: Firestore, workspaceId: string, workspace: Record<string, unknown>): Promise<{ axes: DimensionDefinition[]; nodes: DimensionNode[] }> {
  const snap = await db.collection("dimensionNodes").where("workspaceId", "==", workspaceId).get();
  const nodes = snap.docs.map((d) => d.data() as unknown as DimensionNode);
  const axes = Array.isArray(workspace.dimensions) && workspace.dimensions.length ? (workspace.dimensions as DimensionDefinition[]) : DEFAULT_WORKSPACE_DIMENSIONS;
  return { axes, nodes };
}

interface SaveDoc {
  status?: string;
  result?: SetupSaveResult;
  pending?: PendingSetupPlan[];
}

/** What is set up already, and what is still missing: what a connected AI reads first and the review page shows. */
export async function readSetupState(db: Firestore, workspaceId: string, options: { grantId?: string; clientName?: string } = {}): Promise<Record<string, unknown>> {
  const workspace = (await db.collection("workspaces").doc(workspaceId).get()).data() as Record<string, unknown> | undefined;
  if (!workspace) throw new CommandRefusal("Workspace not found", 404, "NOT_FOUND");
  const [entries, accountsSnap, labels] = await Promise.all([
    db.collection("transactions").where("workspaceId", "==", workspaceId).limit(1).get(),
    db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get(),
    readLabels(db, workspaceId, workspace),
  ]);
  const accounts = accountsSnap.docs.map((d) => ({
    ...(d.data() as SavedAccount & { kind?: string }),
    id: d.id,
  }));
  const saveDoc = (await db.collection(SAVE_COLLECTION).doc(workspaceId).get()).data() as SaveDoc | undefined;
  const pending = (saveDoc?.pending ?? [])
    .filter((p) => !p.approvedAt)
    .map((p) => {
      const sameOwner = p.grantId
        ? Boolean(options.grantId) && p.grantId === options.grantId
        : Boolean(options.clientName && p.clientName === options.clientName);
      return {
        id: p.id,
        createdAt: p.createdAt,
        createdBy: p.createdBy,
        ...(p.clientName ? { clientName: p.clientName } : {}),
        problems: p.problems,
        questions: p.plan.questions,
        ...(sameOwner && p.answers?.length ? { answers: p.answers, ...(p.answersAt ? { answersAt: p.answersAt } : {}) } : {}),
        ...(p.revisedAt ? { revisedAt: p.revisedAt } : {}),
      };
    });
  const missing: string[] = [];
  // use the same role lookup that posting uses, so a book whose account says Accounts Receivable/Payable in any spelling is found
  if (!accounts.some((a) => resolveAccountRole(a as unknown as ChartAccount) === "ar")) missing.push("No account for invoices (receivable).");
  if (!accounts.some((a) => resolveAccountRole(a as unknown as ChartAccount) === "ap")) missing.push("No account for bills (payable).");
  if (!accounts.length) missing.push("No chart of accounts yet.");
  if (!(labels.axes ?? []).some((a) => a.id !== "category")) missing.push("No labels chosen yet.");
  if (!workspace.setupCompletedAt) missing.push("Setup is not complete yet.");
  return {
    name: workspace.name ?? "",
    currency: workspace.currency ?? null,
    timezone: workspace.timezone ?? null,
    setupCompleted: Boolean(workspace.setupCompletedAt),
    hasEntries: !entries.empty,
    accounts: accounts.length,
    labels: labels.axes.filter((a) => a.id !== "category").map((a) => a.id),
    values: labels.nodes.length,
    missing,
    pending,
    instructions: SETUP_INSTRUCTIONS,
    saved: saveDoc?.status === "done" ? saveDoc.result : undefined,
  };
}
