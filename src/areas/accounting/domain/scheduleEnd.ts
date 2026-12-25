import { calculateNextOccurrence } from '../../../lib/recurringEngine';
import { getLocalDateISO } from '../../../lib/calendarDate';
import type { RecurringTransaction, Transaction } from '../../../types';

/** CD-01: a schedule may have a last day. Its last run is the last one on or before that day; then it is completed. */
type Ending = Pick<RecurringTransaction, 'endDate' | 'frequency'> & Partial<Pick<RecurringTransaction, 'nextOccurrence' | 'anchorDay'>>;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** more runs than anybody counts; a daily schedule reaches it after three years */
const MANY = 1_000;

export const isPastEnd = (rule: { endDate?: string }, date: string): boolean => DAY.test(rule.endDate ?? '') && date > rule.endDate!;

/** How many runs are left until its last day; null for a schedule without one. */
export function runsLeft(rule: Ending): number | null {
  if (!DAY.test(rule.endDate ?? '') || !DAY.test(rule.nextOccurrence ?? '')) return null;
  let date = rule.nextOccurrence!, left = 0;
  while (!isPastEnd(rule, date) && left < MANY) {
    left += 1;
    date = calculateNextOccurrence(date, rule.frequency, rule.anchorDay || Number(date.slice(8, 10)));
  }
  return left;
}

/** What a changed last day does to a schedule: with no run left it is done, and one that was done goes on when there are runs again. */
export function withEnd(rule: Ending & { status?: string }, endDate: string): { endDate: string; isActive?: boolean; status?: 'active' | 'completed' } {
  if (runsLeft({ ...rule, endDate }) === 0) return { endDate, isActive: false, status: 'completed' };
  return rule.status === 'completed' ? { endDate, isActive: true, status: 'active' } : { endDate };
}

/** An entry typed in the journal, made again on later days with the same lines, labels, currency and rate. */
export function repeatingEntry(entry: Transaction, repeat: { frequency: RecurringTransaction['frequency']; first: string; last: string }) {
  return {
    description: entry.description,
    amountCents: entry.lines.reduce((sum, line) => sum + Math.max(0, line.amountCents), 0),
    frequency: repeat.frequency,
    nextOccurrence: repeat.first,
    anchorDay: Number(repeat.first.slice(8, 10)),
    ...(repeat.last ? { endDate: repeat.last } : {}),
    isActive: true,
    status: 'active' as const,
    type: 'entry',
    template: {
      description: entry.description,
      ...(entry.currency ? { currency: entry.currency } : {}),
      ...(entry.exchangeRate ? { exchangeRate: entry.exchangeRate } : {}),
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      lines: entry.lines.map(line => ({ ...line })),
    },
  };
}

export const canRepeatFrom = (first: string, last: string, today = getLocalDateISO()) => DAY.test(first) && first >= today && (!last || last >= first);
