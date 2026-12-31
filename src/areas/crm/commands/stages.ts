/**
 * `crm.stages`: the workspace's own open-stage list for deals (docs/design/CRM.md §3).
 * Won and lost always exist and are not in this list. A stage in use by an open deal cannot be removed.
 */
import type { CommandContext, CommandDefinition } from '../../../server/commands/types';
import { trimmedText, z } from '../../../lib/validation';
import { openStageIds, stagesProblem } from '../domain/rules';
import { crmStagesOf, isClosedStage, type CrmStage } from '../model';
import { refuse, workspaceOf } from '../server/shared';

export const crmStagesInput = z.object({
  stages: z.array(z.object({ id: trimmedText.min(1).max(40), name: trimmedText.min(1).max(40).optional() }).strict()).max(12),
}).strict();

export type CrmStagesResult = { stages: CrmStage[]; previousStages: CrmStage[] };

export const crmStagesCommand: CommandDefinition<typeof crmStagesInput, CrmStagesResult> = {
  name: 'crm.stages',
  apiKeyScope: 'write:workspaces',
  input: crmStagesInput,
  roles: ['owner', 'accountant'],
  async handler(ctx: CommandContext, tx, input) {
    const problem = stagesProblem(input.stages);
    if (problem) refuse(problem, 400, 'INVALID_INPUT');
    const workspace = await workspaceOf(ctx, tx);
    const previous = crmStagesOf(workspace);
    const next: CrmStage[] = input.stages.map(stage => ({ id: stage.id, ...(stage.name ? { name: stage.name } : {}) }));
    const kept = new Set(openStageIds(next));
    const removed = previous.filter(stage => !kept.has(stage.id));
    if (removed.length > 0) {
      const snapshot = await tx.get(ctx.db.collection('deals').where('workspaceId', '==', ctx.workspaceId));
      const openDeals = snapshot.docs.map(doc => doc.data() as { stage?: unknown }).filter(deal => typeof deal.stage === 'string' && !isClosedStage(deal.stage));
      for (const stage of removed) {
        const count = openDeals.filter(deal => deal.stage === stage.id).length;
        if (count > 0) refuse(`The stage "${stage.name || stage.id}" is used by ${count} open deal${count === 1 ? '' : 's'}. Move them first.`, 409, 'CONFLICT');
      }
    }
    tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), { crmStages: { stages: next }, updatedAt: new Date().toISOString() });
    return { stages: next, previousStages: previous };
  },
  async preview(_ctx, input) {
    return { title: 'Change deal stages', lines: input.stages.map(stage => `${stage.id}${stage.name ? ` — ${stage.name}` : ''}`) };
  },
  audit(_input, result) {
    return { action: 'CRM_STAGES_CHANGED', entityType: 'workspaces', entityId: 'crmStages', description: `Deal stages: ${result.stages.map(stage => stage.name || stage.id).join(', ')}` };
  },
  inverse(_input, result) {
    return { command: 'crm.stages', input: { stages: result.previousStages } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Save the workspace open stages for deals; do not use this command to move a deal or to make won and lost stages.',
    example: { stages: [{ id: 'new' }, { id: 'qualified' }, { id: 'proposal' }] },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A stage id or name is invalid or repeated, a reserved name is used, or there are more than 12 open stages.', next: 'Use lowercase ids, unique names and at most 12 open stages.' },
      { code: 'CONFLICT', when: 'A removed stage is still used by an open deal.', next: 'Move the open deals to another stage, then remove it.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant to change the stages.' },
    ],
  },
};
