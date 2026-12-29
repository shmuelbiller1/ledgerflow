import { setupPlanProblems, usableSetupPlan, setupPlanTry, setupReportByLabel, type OldAccount, type SetupPlan } from "../../../lib/setupPlan";
import { SETUP_INSTRUCTIONS } from "../domain/setupInstructions";
import type { LabelRepairPreview } from "./setupLabelRepairs";

/** The preview of a setup plan: what a person reviews and what a connected AI gets back before approval. */
export function setupPlanPreviewShape(plan: SetupPlan, sampleLines: readonly string[] = [], oldAccounts: readonly OldAccount[] = []) {
  const problems = setupPlanProblems(plan, oldAccounts);
  const { plan: usable, left } = usableSetupPlan(plan);
  return {
    problems,
    left,
    ready: problems.length === 0,
    tryLines: setupPlanTry(plan, sampleLines),
    report: setupReportByLabel(plan),
    instructions: SETUP_INSTRUCTIONS,
    questions: plan.questions.slice(0, 5),
    stillToSetUp: plan.stillToSetUp ?? [],
    labelRepairs: plan.labelRepairs?.length ? { previewOnly: true, repairs: plan.labelRepairs } : undefined,
    usable,
  };
}

export type SetupPlanPreview = ReturnType<typeof setupPlanPreviewShape> & { repairPreview?: LabelRepairPreview };
