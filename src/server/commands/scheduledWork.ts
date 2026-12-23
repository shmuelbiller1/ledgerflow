import { z } from '../../lib/validation';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatCurrency } from '../../lib/moneyFormat';
import { RECORD_MATCHES, SCHEDULED_WORK, scheduledWorkOn, type ScheduledWorkflows, type SwitchedWork } from '../../lib/scheduledWork';
import { CommandRefusal } from '../utils/commandExecutor';
import { OWNERS, type CommandDefinition } from './types';

export const scheduledWorkInput = z.object({
  work: z.enum([...SCHEDULED_WORK, RECORD_MATCHES]), on: z.boolean(),
  /** only with `recordMatches`: always ask above this amount, in the books' own currency's smallest unit */
  askAboveCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
}).strict()
  .refine(input => (input.askAboveCents !== undefined) === (input.work === RECORD_MATCHES && input.on),
    'Recording matches needs the amount above which it always asks; no other work takes an amount.');
type ScheduledWorkResult = { workspaceId: string; work: SwitchedWork; before: boolean; on: boolean; askAboveCents?: number; askedAboveCents?: number; currency?: string };

const WHAT: Record<SwitchedWork, string> = {
  recordMatches: 'bank lines that are certainly the payment of one open invoice or bill are recorded without asking',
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
    const stored = (ctx.workspace.scheduledWorkflows ?? {}) as ScheduledWorkflows;
    if (input.work === RECORD_MATCHES) {
      const currency = bookCurrencyFrom(ctx.workspace as never);
      if (input.on && !currency) throw new CommandRefusal('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
      const askedAboveCents = stored.recordMatches?.askAboveCents;
      // who said yes to which amount is always the last person who set it
      tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), { scheduledWorkflows: { ...stored, [RECORD_MATCHES]: {
        ...(input.on ? { askAboveCents: input.askAboveCents, currency } : stored.recordMatches), enabled: input.on, byUid: ctx.actor, at: new Date().toISOString(),
      } } });
      return { workspaceId: ctx.workspaceId, work: input.work, before, on: input.on, askAboveCents: input.askAboveCents, askedAboveCents, ...(currency ? { currency } : {}) };
    }
    // turned to what it already is: the person and the day it counts from stay
    if (before !== input.on) {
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
        input.work !== RECORD_MATCHES ? 'Nothing is posted, paid, filed or emailed'
          : input.on ? `Always asks above ${formatCurrency(input.askAboveCents ?? 0, bookCurrencyFrom(ctx.workspace as never))}. Each entry is marked and can be undone`
            : 'Nothing already recorded changes',
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'SCHEDULED_WORK_CHANGED', entityType: 'workspaces', entityId: result.workspaceId,
      description: `Daily work turned ${word(result.on)}: ${WHAT[result.work]}${result.askAboveCents ? `, always asking above ${formatCurrency(result.askAboveCents, result.currency)}` : ''}`,
      details: { work: result.work, from: result.before, to: result.on, ...(result.work === RECORD_MATCHES ? { askAboveCents: result.askAboveCents ?? null, askedAboveCents: result.askedAboveCents ?? null, currency: result.currency ?? null } : {}) },
    };
  },
  inverse(_input, result) {
    const amount = result.work === RECORD_MATCHES && result.before ? result.askedAboveCents : undefined;
    return { command: 'workspace.scheduledwork', input: { work: result.work, on: result.before, ...(amount ? { askAboveCents: amount } : {}) } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Turn one kind of daily work on or off: draft bills from new files, or a daily list of utility bills, bank matches, receipts or month-end steps; or recording certain bank matches without asking, up to an amount; do not use it to run the work now.',
    example: { work: 'bankMatching', on: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The work is not one of the listed kinds, or recording matches is turned on without an amount.', next: 'Choose one of the listed kinds; for recordMatches also give askAboveCents.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to change this setting.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and change it in Settings → Schedule.' },
    ],
  },
};
