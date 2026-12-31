import { addDaysYMD, addMonthsYMD, weekdayYMD } from '../../../lib/calendarDate';
import type { CashForecastLine, CashForecastReport } from '../../../lib/cashForecast13Week';

/** EASE P-22: the forecast laid out by day. What is already late stands on the first day, as the weeks count it. */
export interface MoneyDay {
  date: string;
  inCents: number;
  outCents: number;
  /** The projected balance at the end of the day. */
  closingCents: number;
  lines: CashForecastLine[];
}

/** Every day of the forecast, also the quiet ones: the balance stands on them too. */
export function moneyDays(report: CashForecastReport): MoneyDay[] {
  const first = report.weeks[0]?.startDate;
  const last = report.weeks[report.weeks.length - 1]?.endDate;
  if (!first || !last) return [];
  const byDay = new Map<string, CashForecastLine[]>();
  for (const line of report.weeks.flatMap(week => week.lines)) {
    const day = line.overdue ? first : line.date;
    byDay.set(day, [...(byDay.get(day) ?? []), line]);
  }
  const sum = (lines: CashForecastLine[], direction: CashForecastLine['direction']) => lines.reduce((total, line) => total + (line.direction === direction ? line.cents : 0), 0);
  const days: MoneyDay[] = [];
  let closingCents = report.openingCashCents;
  for (let date = first; date <= last; date = addDaysYMD(date, 1)) {
    const lines = byDay.get(date) ?? [];
    const inCents = sum(lines, 'inflow');
    const outCents = sum(lines, 'outflow');
    closingCents += inCents - outCents;
    days.push({ date, inCents, outCents, closingCents, lines });
  }
  return days;
}

/** A month as rows of seven days, blanks before the first and after the last. `firstWeekday`: 0 is Sunday. */
export function monthRows(month: string, firstWeekday: number): Array<Array<string | null>> {
  const start = `${month}-01`;
  const next = addMonthsYMD(start, 1);
  const cells: Array<string | null> = Array.from({ length: (weekdayYMD(start) - firstWeekday + 7) % 7 }, () => null);
  for (let date = start; date < next; date = addDaysYMD(date, 1)) cells.push(date);
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, row) => cells.slice(row * 7, row * 7 + 7));
}

/** The first day the money would run out, or null. */
export const firstShortDay = (days: readonly MoneyDay[]): MoneyDay | null => days.find(day => day.closingCents < 0) ?? null;
