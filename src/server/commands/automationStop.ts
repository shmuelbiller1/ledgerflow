import { z } from '../../lib/validation';
import { ALL_STOPPED, automationStopped, type ScheduledWorkflows } from '../../lib/scheduledWork';
import { OWNERS, type CommandDefinition } from './types';

export const automationStopInput = z.object({ stopped: z.boolean() }).strict();
type AutomationStopResult = { workspaceId: string; before: boolean; stopped: boolean };

const said = (stopped: boolean) => (stopped ? 'All assistants and automatic work stopped' : 'Assistants and automatic work may go on');

/**
 * One switch for an owner who wants everything that works by itself to stop at once (#1470 H04, H06). No single switch is
 * touched, so ending the stop brings back exactly what was on. Who asks is in `automationStopped`.
 */
export const workspaceAutomationStopCommand: CommandDefinition<typeof automationStopInput, AutomationStopResult> = {
  name: 'workspace.automationstop', apiKeyScope: 'write:workspaces', peopleOnly: true, input: automationStopInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const before = automationStopped(ctx.workspace);
    // already so: the person and the time stay
    if (before !== input.stopped) {
      const stored = (ctx.workspace.scheduledWorkflows ?? {}) as ScheduledWorkflows;
      tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), {
        scheduledWorkflows: { ...stored, [ALL_STOPPED]: { enabled: input.stopped, byUid: ctx.actor, at: new Date().toISOString() } },
      });
    }
    return { workspaceId: ctx.workspaceId, before, stopped: input.stopped };
  },
  async preview(_ctx, input) {
    return {
      title: said(input.stopped),
      lines: [input.stopped ? 'Connected apps can only read, and nothing is recorded or prepared by itself' : 'Whatever was on before goes on', 'Nothing already recorded changes'],
    };
  },
  audit(_input, result) {
    return {
      action: 'AUTOMATION_STOP_CHANGED', entityType: 'workspaces', entityId: result.workspaceId,
      description: said(result.stopped), details: { from: result.before, to: result.stopped },
    };
  },
  inverse(_input, result) {
    return { command: 'workspace.automationstop', input: { stopped: result.before } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Stop everything that works by itself in these books at once (connected apps, Flo recording without asking, daily work), or let it go on; do not use it to turn off one kind of work.',
    example: { stopped: true },
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to change this setting.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and change it in Settings → Schedule.' },
    ],
  },
};
