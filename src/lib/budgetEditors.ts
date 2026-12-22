import type { WorkspaceRole } from '../hooks/useCurrentRole';

/** Who may add, change or delete a budget: only owners, or everyone who keeps the books. Never a viewer. */
export const BUDGET_EDITORS = ['owners', 'bookkeepers'] as const;
export type BudgetEditors = typeof BUDGET_EDITORS[number];

/** The workspace's choice. Nothing stored, or a value nobody knows, is the narrower one. */
export function budgetEditorsOf(workspace: { budgetEditors?: unknown } | null | undefined): BudgetEditors {
  return workspace?.budgetEditors === 'bookkeepers' ? 'bookkeepers' : 'owners';
}

/** One rule for the screen and the server, so a button is never shown that the server would refuse. */
export function mayEditBudgets(role: WorkspaceRole, workspace: { budgetEditors?: unknown } | null | undefined): boolean {
  if (role === 'owner') return true;
  return (role === 'accountant' || role === 'bookkeeper') && budgetEditorsOf(workspace) === 'bookkeepers';
}
