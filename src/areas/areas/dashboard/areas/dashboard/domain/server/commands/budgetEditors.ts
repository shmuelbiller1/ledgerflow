import { z } from '../../lib/validation';
import { BUDGET_EDITORS, budgetEditorsOf, mayEditBudgets, type BudgetEditors } from '../../lib/budgetEditors';
import { HttpError } from '../auth/requestUser';
import { OWNERS, type CommandContext, type CommandDefinition } from './types';

/** Refuse a budget change from a person the owner has not allowed. The runner passes the workspace as it is at commit. */
export function assertMayEditBudgets(ctx: Pick<CommandContext, 'role' | 'workspace'>): void {
  if (mayEditBudgets(ctx.role, ctx.workspace)) return;
  throw Object.assign(
    new HttpError('Only owners can change budgets in this workspace. An owner can allow accountants and bookkeepers on the Budgets screen.', 403),
    { code: 'ROLE_REQUIRED' },
  );
}

export const budgetEditorsInput = z.object({ budgetEditors: z.enum(BUDGET_EDITORS) }).strict();
type BudgetEditorsResult = { workspaceId: string; before: BudgetEditors; budgetEditors: BudgetEditors };

const WHO: Record<BudgetEditors, string> = { owners: 'only owners', bookkeepers: 'owners, accountants and bookkeepers' };

/** An owner chooses who may edit budgets. It decides what people may do, so no API key and no assistant draft runs it. */
export const workspaceBudgetEditorsCommand: CommandDefinition<typeof budgetEditorsInput, BudgetEditorsResult> = {
  name: 'workspace.budgeteditors', apiKeyScope: 'write:workspaces', peopleOnly: true, input: budgetEditorsInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const before = budgetEditorsOf(ctx.workspace);
    tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), { budgetEditors: input.budgetEditors });
    return { workspaceId: ctx.workspaceId, before, budgetEditors: input.budgetEditors };
  },
  async preview(ctx, input) {
    return {
      title: 'Change who can edit budgets',
      lines: [`Change from ${WHO[budgetEditorsOf(ctx.workspace)]} to ${WHO[input.budgetEditors]}`, 'Viewers never edit budgets'],
    };
  },
  audit(_input, result) {
    return {
      action: 'BUDGET_EDITORS_CHANGED', entityType: 'workspaces', entityId: result.workspaceId,
      description: `Who can edit budgets changed from ${WHO[result.before]} to ${WHO[result.budgetEditors]}`,
      details: { from: result.before, to: result.budgetEditors },
    };
  },
  inverse(_input, result) { return { command: 'workspace.budgeteditors', input: { budgetEditors: result.before } }; },
  risk: 'normal',
  describe: {
    sentence: 'Choose whether only owners, or also accountants and bookkeepers, may edit budgets; do not use it to change a person’s role.',
    example: { budgetEditors: 'bookkeepers' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The choice is not owners or bookkeepers.', next: 'Choose one of the two.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to change this setting.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and change it on the Budgets screen.' },
    ],
  },
};
