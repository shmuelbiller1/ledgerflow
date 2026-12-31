/**
 * Scheduled reports (K-28 / M-08): a report emailed by itself after each finished week or month,
 * for example the profit and loss every Monday for the week before. Owners and accountants keep the
 * schedules on the workspace (`scheduledReports`); the daily job sends each finished period once
 * (`scheduledReportsSent`, written by the server only). Figures come from the existing report code.
 */
import { addToDateISO } from './calendarDate';
import { isEmailShape } from './textShape';

import { reportShared } from '../locales/areas/report-shared';
import { chosenLanguage } from '../locales/table';
import { BASE_LANGUAGE } from '../locales/config';
export const SCHEDULED_REPORTS = {
  get 'profit-and-loss'() { return reportShared.t('reportPack.profitLoss'); },
  get 'balance-sheet'() { return reportShared.t('reportPack.balanceSheet'); },
  get 'receivables-aging'() { return reportShared.t('reportPack.receivablesAging'); },
  // R-3: the three together, in one email with a spreadsheet for each
  get 'report-pack'() { return reportShared.t('scheduledReports.reportPackProfitLossBalance'); },
} as const;

/** The single reports a schedule's email holds, in order. */
export function scheduleParts(kind: ScheduledReportKind): Exclude<ScheduledReportKind, 'report-pack'>[] {
  return kind === 'report-pack' ? ['profit-and-loss', 'balance-sheet', 'receivables-aging'] : [kind];
}
export type ScheduledReportKind = keyof typeof SCHEDULED_REPORTS;
export type ReportFrequency = 'weekly' | 'monthly';

export interface ScheduledReport {
  id: string;
  report: ScheduledReportKind;
  frequency: ReportFrequency;
  /** who gets it: up to 10 addresses */
  recipients: string[];
  /**
   * C-86: the day it is sent — weekly 1–7 (Monday–Sunday), monthly 1–28 (28 so every month has it). Unset is the
   * first day (Monday, the 1st), as schedules saved before the choice existed are sent.
   */
  sendDay?: number;
}

export const MAX_SCHEDULES = 10;
export const MAX_RECIPIENTS = 10;

/** What is wrong with a schedule, or null. */
export function scheduleProblem(s: Partial<ScheduledReport>): string | null {
  if (!s.report || !Object.hasOwn(SCHEDULED_REPORTS, s.report)) return reportShared.t('scheduledReports.chooseReport');
  if (s.frequency !== 'weekly' && s.frequency !== 'monthly') return reportShared.t('scheduledReports.chooseWeeklyMonthly');
  if (s.sendDay !== undefined && !(Number.isInteger(s.sendDay) && s.sendDay >= 1 && s.sendDay <= maxSendDay(s.frequency))) {
    return s.frequency === 'weekly' ? reportShared.t('scheduledReports.chooseDayWeek') : reportShared.t('scheduledReports.chooseDayFrom128');
  }
  const recipients = s.recipients || [];
  if (!recipients.length) return reportShared.t('scheduledReports.addLeastOneEmailAddress');
  if (recipients.length > MAX_RECIPIENTS) return reportShared.t('scheduledReports.mostAddresses', { maxRecipients: MAX_RECIPIENTS });
  const bad = recipients.find(r => !(isEmailShape(String(r)) && !/[,;<>]/.test(String(r))) || r.length > 254);
  if (bad) return reportShared.t('scheduledReports.notEmailAddress', { bad });
  return null;
}

/** Addresses typed with commas, semicolons, spaces or new lines; duplicates (any case) once. */
export function parseRecipients(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/).map(p => p.trim()).filter(Boolean)) {
    if (!out.some(o => o.toLowerCase() === part.toLowerCase())) out.push(part);
  }
  return out;
}

export interface ReportPeriod { key: string; startDate: string; endDate: string; label: string }

/**
 * The last finished period on `today` (YYYY-MM-DD, the workspace's date): weekly is Monday to Sunday
 * (the week before the current one), monthly the month before. The key names it, so it is sent once.
 */
export function lastFinishedPeriod(frequency: ReportFrequency, today: string): ReportPeriod {
  if (frequency === 'monthly') {
    const firstOfThis = `${today.slice(0, 7)}-01`;
    const endDate = addToDateISO(firstOfThis, { days: -1 });
    const startDate = `${endDate.slice(0, 7)}-01`;
    return { key: `M:${endDate.slice(0, 7)}`, startDate, endDate, label: endDate.slice(0, 7) };
  }
  // weekday from the civil date, without time zones: 2024-01-01 was a Monday
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse('2024-01-01T00:00:00Z')) / 86_400_000);
  const weekday = ((days % 7) + 7) % 7; // 0 = Monday
  const thisMonday = addToDateISO(today, { days: -weekday });
  const startDate = addToDateISO(thisMonday, { days: -7 });
  const endDate = addToDateISO(thisMonday, { days: -1 });
  return { key: `W:${startDate}`, startDate, endDate, label: `${startDate} – ${endDate}` };
}

/** Monday first, as `sendDay` counts them. */
export const weekdayNames = (): string[] => [
  reportShared.t('scheduledReports.monday'), reportShared.t('scheduledReports.tuesday'), reportShared.t('scheduledReports.wednesday'), reportShared.t('scheduledReports.thursday'),
  reportShared.t('scheduledReports.friday'), reportShared.t('scheduledReports.saturday'), reportShared.t('scheduledReports.sunday'),
];
/** 1 → `1st` in English; other languages write the number alone. */
function dayOfMonth(day: number): string {
  if (chosenLanguage() !== BASE_LANGUAGE) return String(day);
  if (day % 10 === 1 && day !== 11) return `${day}st`;
  if (day % 10 === 2 && day !== 12) return `${day}nd`;
  return day % 10 === 3 && day !== 13 ? `${day}rd` : `${day}th`;
}
/** "the 15th", for the list the day is chosen from. */
export const monthDayName = (day: number): string => reportShared.t('scheduledReports.monthDay', { day: dayOfMonth(day) });
const maxSendDay = (frequency: ReportFrequency) => (frequency === 'weekly' ? 7 : 28);

/** 1 = Monday … 7 = Sunday, from the civil date (2024-01-01 was a Monday). */
function isoWeekday(day: string): number {
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse('2024-01-01T00:00:00Z')) / 86_400_000);
  return (((days % 7) + 7) % 7) + 1;
}

/**
 * C-86: whether the daily run sends the last finished period on `today`: from the chosen day of this week or month
 * on (a missed run sends it the next day; the period key keeps it to once).
 */
export function isSendDue(s: Pick<ScheduledReport, 'frequency' | 'sendDay'>, today: string): boolean {
  const day = s.sendDay ?? 1;
  return s.frequency === 'weekly' ? isoWeekday(today) >= day : Number(today.slice(8, 10)) >= day;
}

/** "every Tuesday", "on the 15th of each month". */
export function sendDayLabel(s: Pick<ScheduledReport, 'frequency' | 'sendDay'>): string {
  const day = s.sendDay ?? 1;
  return s.frequency === 'weekly'
    ? reportShared.t('scheduledReports.everyWeekday', { weekday: weekdayNames()[day - 1] })
    : reportShared.t('scheduledReports.everyMonthOn', { day: dayOfMonth(day) });
}
