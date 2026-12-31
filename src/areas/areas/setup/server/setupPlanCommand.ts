/**
 * Setup plan command: the same check, preview and one server save for Flo and the setup window.
 * It runs the ordinary commands under the caller's role and remembers finished steps; recording alone never accepts it.
 */
import { optionalBool, z } from "../../../lib/validation";
import { setupOldAccountsSchema, setupPlanSchema, setupSampleLinesSchema, type OldAccount } from "../../../lib/setupPlan";
import { ACCOUNTANTS, type CommandDefinition } from "../../../server/commands/types";
import { CommandRefusal } from "../../../server/utils/commandExecutor";
import { setupPlanPreviewShape, saveSetupPlan } from "./setupPlanSave";

export const setupPlanCommandInput = z
  .object({
    plan: setupPlanSchema,
    sampleLines: setupSampleLinesSchema,
    oldAccounts: setupOldAccountsSchema,
    /** kept for compatibility: accepting the step is the yes and always saves a plan without problems */
    apply: optionalBool,
  })
  .strict();
type SetupPlanInput = z.output<typeof setupPlanCommandInput>;
type SetupPrepared = { preview: Record<string, unknown>; saved?: Awaited<ReturnType<typeof saveSetupPlan>> };

export const setupPlanCommand: CommandDefinition<typeof setupPlanCommandInput, Record<string, unknown>, SetupPrepared> = {
  name: "workspace.setupplan",
  apiKeyScope: "write:workspaces",
  peopleOnly: true,
  input: setupPlanCommandInput,
  roles: ACCOUNTANTS,
  async authorizeInput(ctx) {
    const user = ctx.user;
    if (user.usedApiKeyId || user.developerWorkspaceId || user.assistantSandboxId || user.agentGrantId)
      throw new CommandRefusal("Only a signed-in person can set up books", 403, "PERSON_ONLY");
  },
  async prepare(ctx, input: SetupPlanInput) {
    const preview = setupPlanPreviewShape(input.plan, input.sampleLines ?? [], (input.oldAccounts ?? []) as OldAccount[]);
    if (!preview.ready) return { preview: preview as unknown as Record<string, unknown> };
    const saved = await saveSetupPlan(ctx.db, {
      workspaceId: ctx.workspaceId,
      actor: { uid: ctx.actor, ...(ctx.email ? { email: ctx.email } : {}) },
      plan: input.plan,
      ...(input.sampleLines?.length ? { sampleLines: input.sampleLines } : {}),
      ...(input.oldAccounts?.length ? { oldAccounts: input.oldAccounts as OldAccount[] } : {}),
    });
    return { preview: preview as unknown as Record<string, unknown>, saved };
  },
  async handler(ctx) {
    const { preview, saved } = ctx.prepared as SetupPrepared;
    return { ...preview, ...(saved ? { saved } : {}) };
  },
  async preview(_ctx, input: SetupPlanInput) {
    const done = setupPlanPreviewShape(input.plan, input.sampleLines ?? [], (input.oldAccounts ?? []) as OldAccount[]);
    return {
      title: "Set up the books with this plan",
      lines: [
        `${input.plan.accounts.length} account(s), ${input.plan.labels.length} label(s) with ${input.plan.labels.reduce((n, l) => n + l.values.length, 0)} value(s)`,
        `${input.plan.rules.length} bank rule(s), ${input.plan.questions.length} question(s)`,
        ...(done.problems.length ? [`${done.problems.length} problem(s) to fix first: ${done.problems.slice(0, 3).join(" ")}`] : ["Saving waits for your yes and then runs once"]),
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
    sentence: "Set up books or change labels from a setup plan: check it, try lines, then after your yes save it once; never rename or remove what entries use.",
    example: {
      plan: {
        business: { currency: "USD" },
        labels: [],
        accounts: [
          {
            code: "1100",
            name: "Customers",
            type: "asset",
            kind: "receivable",
          },
          {
            code: "2000",
            name: "Suppliers",
            type: "liability",
            kind: "payable",
          },
        ],
        oldAccounts: [],
        rules: [],
        owners: [],
        whatGoesWhere: [],
        questions: [],
      },
    },
    refusals: [
      {
        code: "INVALID_INPUT",
        when: "The plan does not fit the setup plan shape.",
        next: "Send a complete plan in the setup plan shape.",
      },
      {
        code: "ROLE_REQUIRED",
        when: "The caller is not an owner or accountant.",
        next: "Ask an owner or accountant to accept.",
      },
      {
        code: "SETUP_PLAN_PROBLEMS",
        when: "A missing account, label or value, or a label with no question.",
        next: "Fix the named problems and resend.",
      },
    ],
  },
};
