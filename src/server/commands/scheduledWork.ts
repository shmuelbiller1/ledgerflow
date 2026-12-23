import { z } from '../../lib/validation';
import { SCHEDULED_WORK, scheduledWorkOn, type ScheduledWork, type ScheduledWorkflows } from '../../lib/scheduledWork';
import { OWNERS, type CommandDefinition } from './types';

export const scheduledWorkInput = z.object({ work: z.enum(SCHEDULED_WORK), on: z.boolean() }).strict();
type ScheduledWorkResult = { workspaceId: string; work: ScheduledWork; before: boolean; on: boolean };

const WHAT: Record<ScheduledWork, string> = {
  prepareBills: 'draft bills from new scanned files',
  utilityBills: 'a list of utility bills that are due',
  bankMatching: 'a list of bank lines that match an open invoice or bill',
  receiptProcessing: 'a list of files that are not linked yet',
  monthEndChecklist: 'the month-end checklist',
};
const word = (on: boolean) => (on ? 'on' : 'off');

/**
 * An owner turns one kind of daily work on or off (#1470 D13, F07). It runs while nobody is looking and in the name of the
 * person who turned it on, so no API key and no assistant draft may do it.
 */
export const workspaceScheduledWorkCommand: CommandDefinition<typeof scheduledWorkInput, ScheduledWorkResult> = {
  name: 'workspace.scheduledwork', apiKeyScope: 'write:workspaces', peopleOnly: true, input: scheduledWorkInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const before = scheduledWorkOn(ctx.workspace, input.work);
    // turned to what it already is: the person and the day it counts from stay
    if (before !== input.on) {
      const stored = (ctx.workspace.scheduledWorkflows ?? {}) as ScheduledWorkflows;
      tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), {
        scheduledWorkflows: { ...stored, [input.work]: { enabled: input.on, byUid: ctx.actor, at: new Date().toISOString() } },
      });
    }
    return { workspaceId: ctx.workspaceId, work: input.work, before, on: input.on };
  },
  async preview(ctx, input) {
    return {
      title: `Turn daily work ${word(input.on)}`,
      lines: [
        `Each day: ${WHAT[input.work]}. Now ${word(scheduledWorkOn(ctx.workspace, input.work))}, then ${word(input.on)}`,
        'Nothing is posted, paid, filed or emailed',
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'SCHEDULED_WORK_CHANGED', entityType: 'workspaces', entityId: result.workspaceId,
      description: `Daily work turned ${word(result.on)}: ${WHAT[result.work]}`,
      details: { work: result.work, from: result.before, to: result.on },
    };
  },
  inverse(_input, result) { return { command: 'workspace.scheduledwork', input: { work: result.work, on: result.before } }; },
  risk: 'normal',
  describe: {
    sentence: 'Turn one kind of daily work on or off: draft bills from new files, or a daily list of utility bills, bank matches, receipts or month-end steps; do not use it to run the work now.',
    example: { work: 'bankMatching', on: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The work is not one of the five kinds.', next: 'Choose one of the listed kinds.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to change this setting.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and change it in Settings → Schedule.' },
    ],
  },
};
