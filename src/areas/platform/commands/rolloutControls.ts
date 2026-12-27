import { z } from '../../../lib/validation';
import { ROLLOUT_CONTROLS, rolloutOn } from '../domain/rolloutControls';
import { CommandRefusal } from '../../../server/utils/commandExecutor';
import { setRolloutControlInTransaction } from '../server/rolloutControls';
import { OWNERS, type CommandDefinition } from '../../../server/commands/types';

const ROLLOUT_CONTROL_NAMES: Record<(typeof ROLLOUT_CONTROLS)[number], string> = {
  review: 'Editable review',
  ingestion: 'Evidence and bank ingestion',
  jobs: 'Background preparation jobs',
  externalClient: 'New outside client connections',
  bulkApproval: 'Large and bulk approvals',
};

export const rolloutControlInput = z.object({
  control: z.enum(ROLLOUT_CONTROLS),
  on: z.boolean(),
}).strict();

/**
 * H04 (#1470): an owner turns one rollout control on or off by itself. No API key, developer
 * token, assistant sandbox or outside agent grant may change one.
 */
export const workspaceRolloutControlCommand: CommandDefinition<typeof rolloutControlInput, Awaited<ReturnType<typeof setRolloutControlInTransaction>>> = {
  name: 'workspace.rollout',
  apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: rolloutControlInput,
  roles: OWNERS,
  async handler(ctx, tx, input) {
    if (ctx.user.usedApiKeyId || ctx.user.developerWorkspaceId || ctx.user.assistantSandboxId || ctx.user.agentGrantId) {
      throw new CommandRefusal('Only a signed-in owner can change rollout controls', 403, 'PERSON_ONLY');
    }
    return setRolloutControlInTransaction(ctx.db, tx, {
      workspaceId: ctx.workspaceId,
      uid: ctx.actor,
      ...(ctx.email ? { email: ctx.email } : {}),
      control: input.control,
      on: input.on,
    });
  },
  async preview(ctx, input) {
    const before = rolloutOn(ctx.workspace, input.control);
    return {
      title: `Turn ${ROLLOUT_CONTROL_NAMES[input.control]} ${input.on ? 'on' : 'off'}`,
      lines: [
        `${ROLLOUT_CONTROL_NAMES[input.control]} is ${before ? 'on' : 'off'} now and will be ${input.on ? 'on' : 'off'}`,
        'Other rollout controls and always-ask actions do not change',
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'ROLLOUT_CONTROL_SET',
      entityType: 'workspaces',
      entityId: result.workspaceId,
      description: `${ROLLOUT_CONTROL_NAMES[result.control]} ${result.on ? 'on' : 'off'}`,
      details: {
        control: result.control,
        on: result.on,
        previous: result.previous,
      },
    };
  },
  inverse(_input, result) {
    return { command: 'workspace.rollout', input: { control: result.control, on: result.previous } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Turn one kind of workspace rollout work on or off independently; do not use it to pay, file, send, delete or change closed months.',
    example: { control: 'review', on: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The control is not one of the five rollout kinds, or on is not true or false.', next: 'Send one of review, ingestion, jobs, externalClient or bulkApproval with true or false.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the workspace owner to change this setting in Settings → Modules.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key, developer token, assistant sandbox or outside agent grant.', next: 'Sign in as the workspace owner and change it in Settings → Modules.' },
      { code: 'WORKSPACE_NOT_FOUND', when: 'The named workspace no longer exists.', next: 'Choose an existing workspace.' },
    ],
  },
};
