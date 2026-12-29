/**
 * Flo's door to setup: check a plan and, when the person accepts the step, save it through the same server save as the
 * setup window and a connected AI's approved plan. Nothing is written inside the step's own transaction; the save runs
 * after the person's yes, so it always waits for an owner or an accountant and never records alone.
 */
import { optionalBool, trimmedNonempty, z } from '../../../lib/validation';
import { setupPlanSchema, type OldAccount } from '../../../lib/setupPlan';
import { saveSetupPlan, setupPlanPreviewShape } from './setupPlanSave';
import { ACCOUNTANTS } from '../../../server/commands/types';
import type { CommandDefinition } from '../../../server/commands/types';

const oldAccounts = z.array(z.object({
  name: trimmedNonempty.max(300), type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']).optional(), amountCents: z.number().int().optional(),
}).strict()).max(1000).optional();

export const setupPlanCommandInput = z.object({
  plan: setupPlanSchema,
  sampleLines: z.array(trimmedNonempty.max(300)).max(50).optional(),
  oldAccounts,
  /** kept for compatibility: accepting the step is the yes and always saves a plan without problems */
  apply: optionalBool,
}).strict();
type SetupPlanInput = z.output<typeof setupPlanCommandInput>;

export const setupPlanCommand: CommandDefinition<typeof setupPlanCommandInput, Record<string, unknown>> = {
  name: 'workspace.setupplan', apiKeyScope: 'write:workspaces',
  input: setupPlanCommandInput,
  roles: ACCOUNTANTS,
  async handler(ctx, _tx, input: SetupPlanInput) {
    const preview = setupPlanPreviewShape(input.plan, input.sampleLines ?? [], (input.oldAccounts ?? []) as OldAccount[]);
    if (preview.ready) {
      ctx.afterCommit(async () => {
        const saved = await saveSetupPlan(ctx.db, {
          workspaceId: ctx.workspaceId, actor: { uid: ctx.actor, ...(ctx.email ? { email: ctx.email } : {}) }, plan: input.plan,
          ...(input.sampleLines?.length ? { sampleLines: input.sampleLines } : {}),
          ...(input.oldAccounts?.length ? { oldAccounts: input.oldAccounts as OldAccount[] } : {}),
        });
        return { saved };
      });
    }
    return preview as unknown as Record<string, unknown>;
  },
  async preview(_ctx, input: SetupPlanInput) {
    const preview = setupPlanPreviewShape(input.plan, input.sampleLines ?? [], (input.oldAccounts ?? []) as OldAccount[]);
    return {
      title: 'Set up the books with this plan',
      lines: [
        `${input.plan.accounts.length} account(s), ${input.plan.labels.length} label(s) with ${input.plan.labels.reduce((n, l) => n + l.values.length, 0)} value(s)`,
        `${input.plan.rules.length} bank rule(s), ${input.plan.questions.length} question(s)`,
        ...(preview.problems.length ? [`${preview.problems.length} problem(s) to fix first: ${preview.problems.slice(0, 3).join(' ')}`] : ['Saving waits for your yes and then runs once']),
      ],
    };
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Set up books or change labels from a setup plan: checks the plan, tries lines on it, and after your yes saves it once on the server; do not use it to rename or remove what entries already use.',
    example: { plan: { business: { currency: 'USD' }, labels: [], accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' }], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [] } },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The plan does not fit the setup plan shape.', next: 'Send a complete plan in the shape the setup instructions give.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant to accept the plan.' },
      { code: 'SETUP_PLAN_PROBLEMS', when: 'The plan points at an account, label or value that does not exist, or a label does not say which question it answers.', next: 'Fix the problems the check names and send the plan again.' },
    ],
  },
};
