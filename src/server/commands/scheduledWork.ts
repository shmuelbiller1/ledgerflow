import { z } from '../../lib/validation';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatCurrency } from '../../lib/moneyFormat';
import {
  DAILY_ROUND_DEFAULT_DAYS, DAILY_ROUND_DEFAULT_TIME, booksTimezone, isValidDailyRoundTime, normalizeDailyRoundDays,
} from '../../areas/assistant/domain/dailyRound';
import { DAILY_ROUND, RECORD_MATCHES, SCHEDULED_WORK, scheduledWorkOn, type DailyRoundSwitch, type ScheduledWorkflows, type SwitchedWork } from '../../lib/scheduledWork';
import { CommandRefusal } from '../utils/commandExecutor';
import { OWNERS, type CommandDefinition } from './types';

export const scheduledWorkInput = z.object({
  work: z.enum([...SCHEDULED_WORK, RECORD_MATCHES, DAILY_ROUND]), on: z.boolean(),
  /** only with `recordMatches`: always ask above this amount, in the books' own currency's smallest unit */
  askAboveCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /** only with `dailyRound` on: local time HH:MM in the books' time zone */
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
  /** only with `dailyRound` on: days of the week, 0 = Sunday .. 6 = Saturday */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
}).strict()
  .refine(input => (input.askAboveCents !== undefined) === (input.work === RECORD_MATCHES && input.on),
    'Recording matches needs the amount above which it always asks; no other work takes an amount.')
  .refine(input => (input.time !== undefined || input.days !== undefined) === (input.work === DAILY_ROUND && input.on),
    'The daily round needs its time and days; no other work takes them.')
  .refine(input => input.work !== DAILY_ROUND || !input.on || (isValidDailyRoundTime(input.time) && normalizeDailyRoundDays(input.days) !== null),
    'The daily round needs a valid time and at least one day.');
type ScheduledWorkResult = {
  workspaceId: string; work: SwitchedWork; before: boolean; on: boolean; askAboveCents?: number; askedAboveCents?: number; currency?: string;
  time?: string; days?: number[]; timezone?: string;
};

const WHAT: Record<SwitchedWork, string> = {
  recordMatches: 'bank lines that are certainly the payment of one open invoice or bill are recorded without asking',
  prepareBills: 'draft bills from new scanned files',
  utilityBills: 'a list of utility bills that are due',
  bankMatching: 'a list of bank lines that match an open invoice or bill',
  receiptProcessing: 'a list of files that are not linked yet',
  monthEndChecklist: 'the month-end checklist',
  dailyRound: 'one daily round that fetches, reads files, matches and records clear work, prepares the rest and checks month end',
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
    if (input.work === DAILY_ROUND) {
      const previous = stored[DAILY_ROUND];
      const days = normalizeDailyRoundDays(input.days) ?? previous?.days ?? [...DAILY_ROUND_DEFAULT_DAYS];
      const time = isValidDailyRoundTime(input.time) ? input.time : previous?.time ?? DAILY_ROUND_DEFAULT_TIME;
      const timezone = booksTimezone(ctx.workspace as { timezone?: unknown });
      const saved: DailyRoundSwitch = {
        enabled: input.on, byUid: ctx.actor, at: new Date().toISOString(), time, days, timezone,
      };
      tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), {
        scheduledWorkflows: { ...stored, [DAILY_ROUND]: saved },
      });
      return { workspaceId: ctx.workspaceId, work: input.work, before, on: input.on, time, days, timezone };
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
    const when = input.work === DAILY_ROUND && input.on
      ? ` At ${input.time} on ${(normalizeDailyRoundDays(input.days) ?? []).map(day => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day]).join(', ')} (${booksTimezone(ctx.workspace as { timezone?: unknown })})`
      : '';
    return {
      title: `Turn daily work ${word(input.on)}`,
      lines: [
        `Each day: ${WHAT[input.work]}.${when} Now ${word(scheduledWorkOn(ctx.workspace, input.work))}, then ${word(input.on)}`,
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
      details: { work: result.work, from: result.before, to: result.on, ...(result.work === RECORD_MATCHES ? { askAboveCents: result.askAboveCents ?? null, askedAboveCents: result.askedAboveCents ?? null, currency: result.currency ?? null } : {}), ...(result.work === DAILY_ROUND ? { time: result.time ?? null, days: result.days ?? null, timezone: result.timezone ?? null } : {}) },
    };
  },
  inverse(_input, result) {
    const amount = result.work === RECORD_MATCHES && result.before ? result.askedAboveCents : undefined;
    return { command: 'workspace.scheduledwork', input: {
      work: result.work, on: result.before, ...(amount ? { askAboveCents: amount } : {}),
      ...(result.work === DAILY_ROUND && result.before && result.time && result.days ? { time: result.time, days: result.days } : {}),
    } };
  },
  risk: 'normal',
  describe: {
    sentence: 'Turn one kind of daily work on or off: draft bills from new files, or a daily list of utility bills, bank matches, receipts or month-end steps; the daily round at a chosen time in the books time zone; or recording certain bank matches without asking, up to an amount; do not use it to run the work now.',
    example: { work: 'bankMatching', on: true },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The work is not one of the listed kinds, recording matches is turned on without an amount, or the daily round is turned on without a time and day.', next: 'Choose one of the listed kinds; for recordMatches also give askAboveCents, and for dailyRound give time and days.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to change this setting.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and change it in Settings → Schedule.' },
    ],
  },
};
