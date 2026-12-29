/**
 * Flo's optional memory and old chats (issue #1067, old-chat request): every write is a registered command, so it gets
 * the command door's person check, role check, audit line and idempotency like every other write. Each acts only on the
 * caller's OWN memory/chats in this workspace; a viewer may change their own (it is never book data).
 */
import { z } from '../../lib/validation';
import { transactionRunner } from '../db/pg/commandStage';
import type { CommandDefinition } from './types';
import type { Runner } from '../db/pg/sql';
import { CommandRefusal } from '../utils/commandExecutor';
import { BUDGET_TOKENS, COMPRESS_DAYS, type MemorySettings } from '../services/conversationMemory';
import { cleanChatTitle, clearMessagesInTransaction, deleteChatInTransaction, readKeepChats, readMemorySettings, renameChat, saveKeepChatsInTransaction, saveMemorySettings, CHAT_TITLE_MAX } from '../services/conversationStore';

const membershipRequired = { code: 'ROLE_REQUIRED', when: 'The caller is not a member of these books.', next: 'Sign in to a workspace you belong to.' };

const runnerOf = (tx: unknown): Runner => {
  const runner = (tx as { [transactionRunner]?: () => Runner })[transactionRunner]?.();
  if (!runner) throw new Error('Flo memory is not available here');
  return runner;
};
const ALL_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;

const memorySettingsInput = z.object({
  enabled: z.boolean(),
  compressAfterDays: z.union(COMPRESS_DAYS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]),
  budgetTokens: z.union(BUDGET_TOKENS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<8000>, z.ZodLiteral<16000>, z.ZodLiteral<32000>]),
}).strict();

export const setMemoryInput = z.object({
  enabled: z.boolean().optional(),
  compressAfterDays: z.union(COMPRESS_DAYS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<1>, z.ZodLiteral<7>, z.ZodLiteral<30>]).optional(),
  budgetTokens: z.union(BUDGET_TOKENS.map(n => z.literal(n)) as unknown as [z.ZodLiteral<8000>, z.ZodLiteral<16000>, z.ZodLiteral<32000>]).optional(),
  /** Keeping old chats is separate from letting Flo use them for a new question. */
  keepChats: z.boolean().optional(),
}).strict().refine(input => input.keepChats !== undefined || input.enabled !== undefined || input.compressAfterDays !== undefined || input.budgetTokens !== undefined,
  { message: 'Choose at least one setting to change.' })
  .refine(input => input.enabled === undefined && input.compressAfterDays === undefined && input.budgetTokens === undefined
    || (input.enabled !== undefined && input.compressAfterDays !== undefined && input.budgetTokens !== undefined),
  { message: 'Memory needs enabled, compressAfterDays and budgetTokens together.' });

export const setMemoryCommand: CommandDefinition<typeof setMemoryInput, { settings: MemorySettings; keepChats: boolean }> = {
  name: 'assistant.setmemory', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: setMemoryInput,
  roles: [...ALL_ROLES],
  async handler(ctx, tx, input) {
    const db = runnerOf(tx);
    if (input.enabled !== undefined && input.compressAfterDays !== undefined && input.budgetTokens !== undefined) {
      const parsed = memorySettingsInput.parse({ enabled: input.enabled, compressAfterDays: input.compressAfterDays, budgetTokens: input.budgetTokens });
      await saveMemorySettings(db, ctx.workspaceId, ctx.actor, parsed);
    }
    if (input.keepChats !== undefined) await saveKeepChatsInTransaction(db, ctx.workspaceId, ctx.actor, input.keepChats);
    return { settings: await readMemorySettings(db, ctx.workspaceId, ctx.actor), keepChats: await readKeepChats(db, ctx.workspaceId, ctx.actor) };
  },
  async preview(_ctx, input) {
    if (input.keepChats !== undefined && input.enabled === undefined) {
      return { title: input.keepChats ? 'Keep new Flo chats' : 'Stop keeping new Flo chats', lines: [input.keepChats ? 'New Flo chats will be kept for 365 days, only for you' : 'Nothing new will be saved; existing chats stay until you delete them'] };
    }
    if (input.keepChats !== undefined) {
      return { title: 'Change Flo memory and chat keeping', lines: [`Memory ${input.enabled ? 'on' : 'off'}; keep new chats ${input.keepChats ? 'on' : 'off'}`] };
    }
    return { title: input.enabled ? 'Turn on Flo memory' : 'Turn off Flo memory', lines: [`Shorten after ${input.compressAfterDays} day(s) or ${input.budgetTokens?.toLocaleString()} tokens of history`] };
  },
  audit(input) {
    const what = [
      input.enabled !== undefined ? `memory turned ${input.enabled ? 'on' : 'off'}` : '',
      input.keepChats !== undefined ? `keeping new chats ${input.keepChats ? 'on' : 'off'}` : '',
    ].filter(Boolean).join(' and ');
    return { action: 'assistant.memory_settings', entityType: 'workspace', entityId: 'flo-memory', description: `Flo ${what} for this person` };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Turn Flo’s use of your own conversations on or off, choose when old messages are shortened, and choose whether new chats are kept for 365 days; it never changes book data.',
    example: { enabled: true, compressAfterDays: 1, budgetTokens: 16000, keepChats: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'No setting was given, a memory choice is incomplete, or a choice is not one of 1/7/30 days or 8000/16000/32000 tokens.', next: 'Send keepChats, the three memory fields, or both.' },
      membershipRequired,
    ],
  },
};

export const renameChatInput = z.object({
  chatId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  title: z.string().trim().min(1).max(400),
}).strict();

export const renameChatCommand: CommandDefinition<typeof renameChatInput, { chat: { id: string; title: string; createdAt: string; updatedAt: string } }> = {
  name: 'assistant.renamechat', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: renameChatInput,
  roles: [...ALL_ROLES],
  async handler(ctx, tx, input) {
    const title = cleanChatTitle(input.title);
    if (!title) throw new CommandRefusal('Give the chat a name', 400, 'INVALID_INPUT');
    const chat = await renameChat(runnerOf(tx), ctx.workspaceId, ctx.actor, input.chatId, title);
    if (!chat) throw new CommandRefusal('Chat not found', 404, 'CHAT_NOT_FOUND');
    return { chat };
  },
  async preview(_ctx, input) {
    return { title: 'Rename Flo chat', lines: [`New name: ${cleanChatTitle(input.title).slice(0, CHAT_TITLE_MAX)}`] };
  },
  audit(input) {
    return { action: 'assistant.chat_renamed', entityType: 'workspace', entityId: `flo-chat:${input.chatId}`, description: 'A person renamed one of their Flo chats' };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Rename one old Flo chat that belongs to you in this workspace; it does not touch another person’s chats or any book data.',
    example: { chatId: 'chat-1', title: 'March bills' },
    refusals: [
      { code: 'CHAT_NOT_FOUND', when: 'The chat is deleted or belongs to someone else.', next: 'Refresh your chat list.' },
      { code: 'INVALID_INPUT', when: 'The chat id or name is missing or too long.', next: 'Give a chat id and a name of up to 120 characters.' },
      membershipRequired,
    ],
  },
};

export const deleteChatInput = z.object({ chatId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict();

export const deleteChatCommand: CommandDefinition<typeof deleteChatInput, { deleted: boolean }> = {
  name: 'assistant.deletechat', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: deleteChatInput,
  roles: [...ALL_ROLES],
  async handler(ctx, tx, input) {
    const result = await deleteChatInTransaction(runnerOf(tx), ctx.workspaceId, ctx.actor, input.chatId);
    if (!result.found) throw new CommandRefusal('Chat not found', 404, 'CHAT_NOT_FOUND');
    return { deleted: true };
  },
  async preview() {
    return { title: 'Delete Flo chat', lines: ['This chat and its messages are deleted; this cannot be undone'] };
  },
  audit(input) {
    return { action: 'assistant.chat_deleted', entityType: 'workspace', entityId: `flo-chat:${input.chatId}`, description: 'A person deleted one of their Flo chats' };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Delete one old Flo chat that belongs to you in this workspace; it does not touch another person’s chats or any book data.',
    example: { chatId: 'chat-1' },
    refusals: [
      { code: 'CHAT_NOT_FOUND', when: 'The chat is already deleted or belongs to someone else.', next: 'Refresh your chat list.' },
      membershipRequired,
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
    return { deleted: await clearMessagesInTransaction(runnerOf(tx), ctx.workspaceId, ctx.actor) };
  },
  async preview() {
    return { title: 'Delete all your saved Flo chats and messages', lines: ['Every chat and message saved for you in this workspace is deleted; this cannot be undone'] };
  },
  audit() {
    return { action: 'assistant.memory_forgotten', entityType: 'workspace', entityId: 'flo-memory', description: 'A person deleted all their saved Flo chats and messages' };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Delete every Flo chat and message saved for you in this workspace; it does not touch other people’s chats or any book data.',
    example: {},
    refusals: [
      membershipRequired,
    ],
  },
};
