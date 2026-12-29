import { createHash } from "node:crypto";
import type { Firestore, Transaction as DbTransaction } from "../../../server/db/firestore";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { z } from "../../../lib/validation";
import type { OldAccount, SetupPlan } from "../../../lib/setupPlan";
import { previewLabelRepairs, type LabelRepair } from "./setupLabelRepairs";
import { setupPlanPreviewShape } from "./setupPlanPreview";
import type { PendingSetupPlan, SetupPlanPreview } from "./setupPlanSave";

const SAVE_COLLECTION = "setupPlanSaves";
const hashOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

export interface SetupAnswer {
  ask: string;
  answer: string;
}

export const setupAnswerSchema = z.object({
  ask: z.string().trim().min(1).max(400),
  answer: z.string().trim().min(1).max(1_000),
}).strict();
export const setupAnswersSchema = z.array(setupAnswerSchema).min(1).max(12);

interface SaveDoc {
  workspaceId?: string;
  pending?: PendingSetupPlan[];
  updatedAt?: string;
}

const saveRef = (db: Firestore, workspaceId: string) => db.collection(SAVE_COLLECTION).doc(workspaceId);

function assertCanRevise(existing: PendingSetupPlan | undefined, input: { grantId?: string; clientName?: string }): PendingSetupPlan {
  if (!existing) throw new CommandRefusal("No such setup plan is waiting", 404, "NOT_FOUND");
  if (existing.approvedAt) throw new CommandRefusal("This setup plan was already approved", 409, "ALREADY_APPROVED");
  const sameGrant = existing.grantId
    ? Boolean(input.grantId) && existing.grantId === input.grantId
    : Boolean(input.grantId) && Boolean(existing.clientName) && (input.clientName === undefined || existing.clientName === input.clientName);
  if (!sameGrant) throw new CommandRefusal("Only the connected AI that prepared this plan can replace it", 403, "GRANT_MISMATCH");
  return existing;
}

/** Turn a plan into a pending proposal from a connected AI; the owner or accountant still has to say yes. */
export async function preparePendingSetupPlan(
  db: Firestore,
  input: {
    workspaceId: string;
    uid: string;
    clientName?: string;
    grantId?: string;
    pendingId?: string;
    plan: SetupPlan;
    sampleLines?: string[];
    oldAccounts?: OldAccount[];
  },
): Promise<{
  id: string;
  problems: string[];
  preview: SetupPlanPreview;
  pending: true;
  reviewUrl: string;
}> {
  if (input.pendingId) {
    const current = (await saveRef(db, input.workspaceId).get()).data() as SaveDoc | undefined;
    assertCanRevise(current?.pending?.find((p) => p.id === input.pendingId), input);
  }
  const repairPreview = input.plan.labelRepairs?.length
    ? await previewLabelRepairs(db, { workspaceId: input.workspaceId, uid: input.uid, repairs: input.plan.labelRepairs as LabelRepair[] })
    : undefined;
  const preview: SetupPlanPreview = { ...setupPlanPreviewShape(input.plan, input.sampleLines ?? [], input.oldAccounts ?? []), ...(repairPreview ? { repairPreview } : {}) };
  const createdAt = new Date().toISOString();
  const ref = saveRef(db, input.workspaceId);
  let id = input.pendingId ?? "";
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as SaveDoc | undefined;
    let existing: PendingSetupPlan | undefined;
    if (input.pendingId) existing = assertCanRevise(cur?.pending?.find((p) => p.id === input.pendingId), input);
    // the same plan replaces its one waiting proposal, so two tries or two sends never leave two setups;
    // answers go back to the same waiting setup and a revised plan keeps its id.
    id = input.pendingId ?? `setup-${hashOf([input.workspaceId, input.plan, input.oldAccounts ?? []]).slice(0, 12)}`;
    const pending: PendingSetupPlan = {
      id,
      plan: input.plan,
      problems: preview.problems,
      preview,
      createdAt: existing?.createdAt ?? createdAt,
      createdBy: existing?.createdBy ?? input.uid,
      ...(input.clientName ? { clientName: input.clientName } : existing?.clientName ? { clientName: existing.clientName } : {}),
      ...(input.grantId ? { grantId: input.grantId } : existing?.grantId ? { grantId: existing.grantId } : {}),
      ...(existing ? { revisedAt: createdAt } : {}),
      ...(input.sampleLines?.length ? { sampleLines: [...input.sampleLines] } : existing?.sampleLines?.length ? { sampleLines: [...existing.sampleLines] } : {}),
      ...(input.oldAccounts?.length ? { oldAccounts: input.oldAccounts } : existing?.oldAccounts?.length ? { oldAccounts: existing.oldAccounts } : {}),
    };
    const rows = cur?.pending ?? [];
    const pendingRows = input.pendingId ? rows.map((p) => (p.id === id ? pending : p)) : [...rows.filter((p) => p.id !== id), pending];
    tx.set(
      ref,
      {
        ...(cur ?? {}),
        workspaceId: input.workspaceId,
        pending: pendingRows.slice(-5),
        updatedAt: new Date().toISOString(),
      },
      { merge: false },
    );
  });
  return {
    id,
    problems: preview.problems,
    preview,
    pending: true,
    reviewUrl: "/?setupReview=" + encodeURIComponent(id) + "&workspaceId=" + encodeURIComponent(input.workspaceId),
  };
}

/** A person's answers to a connected AI's pending plan: stored on that same plan for the same connected AI to read and revise. */
export async function answerPendingSetupPlan(
  db: Firestore,
  input: { workspaceId: string; pendingId: string; uid: string; answers: SetupAnswer[] },
  outerTx?: DbTransaction,
): Promise<{ id: string; answers: SetupAnswer[]; pending: true }> {
  const parsed = setupAnswersSchema.safeParse(input.answers);
  if (!parsed.success) throw new CommandRefusal("Send answers to the questions in this plan", 400, "INVALID_INPUT");
  const answers = parsed.data.map(({ ask, answer }) => ({ ask: ask.trim(), answer: answer.trim() }));
  if (new Set(answers.map((a) => a.ask)).size !== answers.length) {
    throw new CommandRefusal("Send one answer for each question", 400, "INVALID_INPUT");
  }
  const ref = saveRef(db, input.workspaceId);
  const at = new Date().toISOString();
  const writeAnswers = async (tx: DbTransaction) => {
    const cur = (await tx.get(ref)).data() as SaveDoc | undefined;
    const pending = cur?.pending?.find((p) => p.id === input.pendingId);
    if (!pending) throw new CommandRefusal("No such setup plan is waiting for approval", 404, "NOT_FOUND");
    if (pending.approvedAt) throw new CommandRefusal("This setup plan was already approved", 409, "ALREADY_APPROVED");
    if (!pending.grantId && !pending.clientName) throw new CommandRefusal("This setup plan did not come from a connected AI", 409, "NOT_CONNECTED_AI");
    const allowed = new Set(pending.plan.questions.map((q) => q.ask.trim()));
    if (!allowed.size) throw new CommandRefusal("This setup plan has no questions to answer", 409, "NO_QUESTIONS");
    if (answers.some((a) => !allowed.has(a.ask))) throw new CommandRefusal("Answer only the questions in this plan", 400, "INVALID_INPUT");
    const rows = (cur?.pending ?? []).map((p) => (p.id === input.pendingId ? { ...p, answers, answersAt: at, answersBy: input.uid } : p));
    tx.set(ref, { ...(cur ?? {}), workspaceId: input.workspaceId, pending: rows, updatedAt: at }, { merge: false });
  };
  if (outerTx) await writeAnswers(outerTx);
  else await db.runTransaction(writeAnswers);
  return { id: input.pendingId, answers, pending: true };
}
