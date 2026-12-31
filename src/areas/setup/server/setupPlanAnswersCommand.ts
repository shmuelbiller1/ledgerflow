/** Stores a person's answers to the questions of a connected AI's waiting setup plan. */
import { trimmedNonempty, z } from "../../../lib/validation";
import { ACCOUNTANTS, type CommandDefinition } from "../../../server/commands/types";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { answerPendingSetupPlan, setupAnswersSchema } from "./setupPlanSave";

export const setupPlanAnswersCommandInput = z
  .object({
    pendingId: trimmedNonempty.max(200),
    answers: setupAnswersSchema,
    revision: trimmedNonempty.max(200).optional(),
  })
  .strict();
type SetupPlanAnswersInput = z.output<typeof setupPlanAnswersCommandInput>;

export const setupPlanAnswersCommand: CommandDefinition<
  typeof setupPlanAnswersCommandInput,
  Awaited<ReturnType<typeof answerPendingSetupPlan>>
> = {
  name: "workspace.setupplananswers",
  apiKeyScope: "write:workspaces",
  peopleOnly: true,
  input: setupPlanAnswersCommandInput,
  roles: ACCOUNTANTS,
  async authorizeInput(ctx) {
    const user = ctx.user;
    if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId)
      throw new CommandRefusal("Only a signed-in person can set up books", 403, "PERSON_ONLY");
  },
  async handler(ctx, tx, input: SetupPlanAnswersInput) {
    return answerPendingSetupPlan(ctx.db, {
      workspaceId: ctx.workspaceId,
      pendingId: input.pendingId,
      uid: ctx.actor,
      answers: input.answers,
      ...(input.revision ? { revision: input.revision } : {}),
    }, tx);
  },
  async preview(_ctx, input: SetupPlanAnswersInput) {
    return {
      title: "Answer setup plan questions",
      lines: [
        `${input.answers.length} answer(s) for waiting setup plan ${input.pendingId}`,
        "The answers go back to the connected AI that prepared the plan; the plan still waits for your yes",
      ],
    };
  },
  audit() {
    return null;
  },
  inverse() {
    return null;
  },
  risk: "normal",
  describe: {
    sentence: "Store a person's answers to the questions on a connected AI's waiting setup plan so the same AI can revise it; do not use it to approve or save the plan.",
    example: {
      pendingId: "setup-plan-1",
      answers: [{ ask: "Who owns the van?", answer: "My sister" }],
    },
    refusals: [
      {
        code: "INVALID_INPUT",
        when: "An answer is empty, repeated, or not for a question in this plan.",
        next: "Send one answer for each question in the waiting plan.",
      },
      {
        code: "NOT_FOUND",
        when: "No setup plan with that id is waiting for approval.",
        next: "Use the id of a waiting setup plan.",
      },
      {
        code: "ALREADY_APPROVED",
        when: "The setup plan was already approved.",
        next: "Start a new setup plan instead.",
      },
      {
        code: "PERSON_ONLY",
        when: "The caller is an API key, assistant sandbox or agent grant, not a signed-in person.",
        next: "Sign in as the owner or accountant to answer questions.",
      },
    ],
  },
};
