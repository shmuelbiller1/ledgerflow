import { peopleWords } from '../../../locales/areas/people-words';
import { peopleShared } from '../../../locales/areas/people-shared';
/**
 * Time tracking (V-01 time entries, V-03 billable, V-04 rates, V-05 approval, V-06 time → invoice
 * lines). A person logs time on a day (what, for which customer or project, billable or not) and
 * submits it; an owner or accountant approves it (or sends it back); approved billable time becomes
 * the lines of a draft invoice for its customer. Nothing is posted until that invoice is.
 * Kept with the workspace's documents (kind "timeEntry", and one "timeRates"), written by the server
 * only (src/server/services/timeService.ts).
 */
import type { DimensionNode } from '../../../types';
import type { EntryOrigin } from '../../../lib/entryOrigin';
import { activityKey } from './activities';

export const TIME_KIND = 'timeEntry';
export const RATES_KIND = 'timeRates';
export const MAX_DESCRIPTION = 300;

export type TimeStatus = 'open' | 'submitted' | 'approved' | 'invoiced';

export interface TimeEntry {
  id: string;
  kind: typeof TIME_KIND;
  workspaceId: string;
  /** who did the work */
  person: string;
  date: string;
  minutes: number;
  description: string;
  customerId?: string;
  projectId?: string;
  /** CF-02: which of the project's kinds of work it was */
  activityId?: string;
  billable: boolean;
  /** a rate for this entry only, in cents an hour (V-04: it wins over every other) */
  rateCents?: number;
  status: TimeStatus;
  note?: string;
  invoiceId?: string;
  /** U-11: the pay run that paid this time (an hourly employee's); then it is locked */
  paidRunId?: string | null;
  createdAt: string;
  /** how the entry came in, so an app can correct only the time it recorded itself */
  entryOrigin?: EntryOrigin;
  approvedBy?: string;
  approvedAt?: string;
}

/** V-04: hourly rates in cents by kind of work of a project (CF-02, `activityKey`), project, customer and person; the first one that applies is used. CF-04: with the minutes a week each person works. */
export interface TimeRates { activities?: Record<string, number>; projects?: Record<string, number>; customers?: Record<string, number>; people?: Record<string, number>; weekMinutes?: Record<string, number> }

export const STATUS_LABEL: Record<TimeStatus, string> = { get open() { return peopleWords.t('timeEntries.notSubmitted'); }, get submitted() { return peopleWords.t('timeEntries.waitingApproval'); }, get approved() { return peopleWords.t('timeEntries.approved'); }, get invoiced() { return peopleWords.t('timeEntries.invoiced'); } };

/** "1:30", "1.5", "1,5", "90m" or "2h" into minutes; null when it is not a duration. */
export function parseDuration(text: string): number | null {
  const t = text.trim().toLowerCase();
  let minutes: number;
  if (/^\d{1,2}:\d{2}$/.test(t)) { const [h, m] = t.split(':').map(Number); if (m >= 60) return null; minutes = h * 60 + m; }
  else if (/^\d+(?:[.,]\d+)?\s*h?$/.test(t)) minutes = Math.round(Number(t.replace(/h$/, '').trim().replace(',', '.')) * 60);
  else if (/^\d+\s*m$/.test(t)) minutes = Number(t.replace('m', '').trim());
  else return null;
  return minutes > 0 && minutes <= 24 * 60 ? minutes : null;
}

/** V-02: whole minutes a timer ran, rounded up, at least one, at most a day. */
export const timerMinutes = (startedAt: number, now: number) => Math.min(24 * 60, Math.max(1, Math.ceil((now - startedAt) / 60000)));

export const formatDuration = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;

const keyOfWork = (entry: Pick<TimeEntry, 'projectId' | 'activityId'>) => (entry.projectId && entry.activityId ? activityKey(entry.projectId, entry.activityId) : undefined);

/** The hourly rate that applies: the entry's own, else its kind of work's, its project's, its customer's, its person's, else none. */
export function rateFor(entry: Pick<TimeEntry, 'rateCents' | 'projectId' | 'activityId' | 'customerId' | 'person'>, rates: TimeRates | undefined): number {
  const pick = (map: Record<string, number> | undefined, key: string | undefined) => (key && map && Number.isSafeInteger(map[key]) ? map[key] : undefined);
  return entry.rateCents ?? pick(rates?.activities, keyOfWork(entry)) ?? pick(rates?.projects, entry.projectId) ?? pick(rates?.customers, entry.customerId) ?? pick(rates?.people, entry.person) ?? 0;
}

/** What the time is worth, whole cents (minutes × rate / 60, rounded once). */
export const entryValueCents = (entry: Pick<TimeEntry, 'minutes' | 'rateCents' | 'projectId' | 'activityId' | 'customerId' | 'person'>, rates: TimeRates | undefined) => Math.round(entry.minutes * rateFor(entry, rates) / 60);

export interface TimeInput { date?: unknown; minutes?: unknown; description?: unknown; customerId?: unknown; projectId?: unknown; activityId?: unknown; billable?: unknown; rateCents?: unknown }

export function timeProblem(input: TimeInput): string | null {
  if (typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return peopleShared.t('timeEntries.chooseDay');
  if (typeof input.minutes !== 'number' || !Number.isSafeInteger(input.minutes) || input.minutes < 1 || input.minutes > 24 * 60) return peopleShared.t('timeEntries.howLongBetween1Minute');
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length < 2 || description.length > MAX_DESCRIPTION) return peopleShared.t('timeEntries.sayWhatWasDone2', { maxDescription: MAX_DESCRIPTION });
  for (const key of ['customerId', 'projectId', 'activityId'] as const) if (input[key] !== undefined && (typeof input[key] !== 'string' || (input[key] as string).length > 200)) return peopleShared.t('timeEntries.chooseCustomerProjectAgain');
  if (input.activityId && !input.projectId) return peopleShared.t('timeEntries.kindOfWorkNeedsProject');
  if (input.billable !== undefined && typeof input.billable !== 'boolean') return peopleShared.t('timeEntries.billableYesNo');
  if (input.rateCents !== undefined && (typeof input.rateCents !== 'number' || !Number.isSafeInteger(input.rateCents) || input.rateCents < 0)) return peopleShared.t('timeEntries.rateAmountHour0More');
  if (input.billable === true && !input.customerId) return peopleShared.t('timeEntries.billableTimeNeedsItsCustomer');
  return null;
}

/** the minutes there are in a week */
export const MAX_WEEK_MINUTES = 7 * 24 * 60;

export function ratesProblem(rates: unknown): string | null {
  if (!rates || typeof rates !== 'object') return peopleShared.t('timeEntries.ratesMustBeList');
  for (const key of ['activities', 'projects', 'customers', 'people', 'weekMinutes'] as const) {
    const map = (rates as Record<string, unknown>)[key];
    if (map === undefined) continue;
    if (!map || typeof map !== 'object' || Object.keys(map).length > 2000) return peopleShared.t('timeEntries.ratesMustBeList');
    for (const v of Object.values(map)) if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return peopleShared.t('timeEntries.eachRateAmountHour0');
    if (key === 'weekMinutes' && Object.values(map).some(v => v > MAX_WEEK_MINUTES)) return peopleShared.t('timeEntries.weekHasHours');
  }
  return null;
}

/** How much time one invoice takes at once (the server marks no more in one go); the rest goes on the next one, oldest first. */
export const MAX_TIME_PER_INVOICE = 500;

/** The rates these entries use and no others, for somebody who bills them but does not keep the rates. */
export function ratesUsedBy(entries: ReadonlyArray<Pick<TimeEntry, 'projectId' | 'activityId' | 'customerId' | 'person'>>, rates: TimeRates | undefined): TimeRates {
  const only = (map: Record<string, number> | undefined, keys: Array<string | undefined>) =>
    Object.fromEntries(Object.entries(map ?? {}).filter(([key]) => keys.includes(key)));
  const activities = only(rates?.activities, entries.map(keyOfWork));
  return { ...(Object.keys(activities).length ? { activities } : {}), projects: only(rates?.projects, entries.map(e => e.projectId)), customers: only(rates?.customers, entries.map(e => e.customerId)), people: only(rates?.people, entries.map(e => e.person)) };
}

/**
 * The Project label of time logged on a project, when the books have that label: the label's own value with the
 * project's id, or else of the same name, if there is one (as the form stores it), else the project's name.
 */
export function projectLabelOf(projects: ReadonlyArray<{ id: string; name: string }>, axes: ReadonlyArray<{ id: string }>, nodes: readonly DimensionNode[] = []) {
  return (projectId: string | undefined): Record<string, string> | undefined => {
    const name = projects.find(p => p.id === projectId)?.name.trim();
    if (!name || !axes.some(a => a.id === 'project')) return undefined;
    const same = (text: string) => text.trim().toLowerCase() === name.toLowerCase();
    const values = nodes.filter(n => n.dimensionId === 'project');
    return { project: (values.find(n => n.id === projectId) ?? values.find(n => same(n.description)))?.id ?? name };
  };
}

/**
 * V-06: approved billable time not yet invoiced, as invoice lines (hours to two decimals, the rate, the amount). A line
 * for work on a project carries its label, so the income shows under the project (#1319 ANY-4).
 */
export function invoiceLinesFromTime(entries: TimeEntry[], rates: TimeRates | undefined, labelsOf: (projectId: string | undefined) => Record<string, string> | undefined = () => undefined, workOf: (entry: TimeEntry) => string = () => '') {
  return entries
    .filter(e => e.billable && e.status === 'approved' && !e.invoiceId)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt))
    .map(e => ({ e, dimensions: labelsOf(e.projectId) }))
    .map(({ e, dimensions }) => ({
      id: `time-${e.id}`,
      description: `${[e.date, workOf(e), e.description].filter(Boolean).join(' · ')} (${formatDuration(e.minutes)} h)`,
      quantity: Math.round(e.minutes / 60 * 100) / 100,
      rateCents: rateFor(e, rates),
      amountCents: entryValueCents(e, rates),
      // no account picked: posting uses the workspace's income account
      accountId: '',
      ...(dimensions ? { dimensions } : {}),
      // with how long it was then: time changed after that is not what this line bills
      metadata: { timeEntryId: e.id, minutes: e.minutes },
    }));
}
