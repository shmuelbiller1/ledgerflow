/**
 * Flo's optional memory (issue #1067): the two writes are registered commands, so they get the command door's
 * person check, role check, audit line and idempotency like every other write. Each acts only on the caller's
 * OWN memory in this workspace; a viewer may change their own memory (it is never book data).
 */
import { z } from '../../lib/validation';
import { transactionRunner } from '../db/pg/commandStage';
import type { CommandDefinition } from './types';
import type { Runner } from '../db/pg/sql';
import { BUDGET_TOKENS, COMPRESS_DAYS, type MemorySettings } from '../services/conversationMemory';
import { clearMessages, saveMemorySettings } from '../services/conversationStore';

const runnerOf = (tx: unknown): Runner => {
  const runner = (tx as { [transactionRunner]?: () => Runner })[transactionRunner]?.();
  if (!runner) throw new Error('Flo memory is not available here');
  return runner;
};
const ALL_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;

export const setMemoryInput = z.object({
  enabled: z.boolean(),
  compressAfterDays: z.union(COMPRESS_DAYS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]),
  budgetTokens: z.union(BUDGET_TOKENS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<8000>, z.ZodLiteral<16000>, z.ZodLiteral<32000>]),
}).strict();

export const setMemoryCommand: CommandDefinition<typeof setMemoryInput, { settings: MemorySettings }> = {
  name: 'assistant.setmemory', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: setMemoryInput,
  roles: [...ALL_ROLES],
  async handler(ctx, tx, input) {
    const settings = input as MemorySettings;
    await saveMemorySettings(runnerOf(tx), ctx.workspaceId, ctx.actor, settings);
    return { settings };
  },
  async preview(_ctx, input) {
    return { title: input.enabled ? 'Turn on Flo memory' : 'Turn off Flo memory', lines: [`Shorten after ${input.compressAfterDays} day(s) or ${input.budgetTokens.toLocaleString()} tokens of history`] };
  },
  audit(input) {
    return { action: 'assistant.memory_settings', entityType: 'workspace', entityId: 'flo-memory', description: `Flo memory turned ${input.enabled ? 'on' : 'off'} for this person` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Turn Flo’s memory of your own conversations in this workspace on or off and choose when old messages are shortened; it never changes book data.',
    example: { enabled: true, compressAfterDays: 1, budgetTokens: 16000 },
    refusals: [
      { code: 'INVALID_INPUT', when: 'A choice is not one of 1/7/30 days or 8000/16000/32000 tokens.', next: 'Pick one of the listed choices.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not a member of these books.', next: 'Sign in to a workspace you belong to.' },
    ],
  },
};

export const forgetMemoryInput = z.object({}).strict();

export const forgetMemoryCommand: CommandDefinition<typeof forgetMemoryInput, { deleted: number }> = {
  name: 'assistant.forgetmemory', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: forgetMemoryInput,
  roles: [...ALL_ROLES],
  async handler(ctx, tx) {
    return { deleted: await clearMessages(runnerOf(tx), ctx.workspaceId, ctx.actor) };
  },
  async preview() {
    return { title: 'Delete your saved Flo messages', lines: ['Every message saved for you in this workspace is deleted; this cannot be undone'] };
  },
  audit() {
    return { action: 'assistant.memory_forgotten', entityType: 'workspace', entityId: 'flo-memory', description: 'A person deleted their saved Flo messages' };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Delete every Flo message saved for you in this workspace; it does not touch other people’s memory or any book data.',
    example: {},
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller is not a member of these books.', next: 'Sign in to a workspace you belong to.' },
    ],
  },
};
