import { daysInMonth } from '../../../lib/calendarDate';

/**
 * CF-04: how much of a person's working time a month held, against what they logged. The hours a week are kept with the
 * hourly rates. A week is spread over all its days: which days are worked, and holidays, differ by country and person, so
 * they are not guessed. A month that is still going counts up to today.
 */
export interface PersonLoad {
  person: string;
  /** null when nobody said how many hours a week this person works */
  capacityMinutes: number | null;
  minutes: number;
  billableMinutes: number;
  /** left over; below zero when more was logged than there was */
  freeMinutes: number | null;
  /** logged ÷ capacity */
  used: number | null;
}

/** The days of a month (YYYY-MM) that are over or running on `today`. */
export function daysSoFar(month: string, today: string): number {
  const [year, number] = month.split('-').map(Number);
  if (!year || !number) return 0;
  if (month > today.slice(0, 7)) return 0;
  return month === today.slice(0, 7) ? Number(today.slice(8, 10)) : daysInMonth(year, number);
}

export function personLoads(input: {
  logged: ReadonlyArray<{ person: string; minutes: number; billableMinutes: number }>;
  weekMinutes: Record<string, number>;
  month: string; today: string;
}): PersonLoad[] {
  const days = daysSoFar(input.month, input.today);
  const logged = new Map(input.logged.map(row => [row.person, row]));
  // also somebody who has hours and logged nothing: that is the free time one looks for
  return [...new Set([...logged.keys(), ...Object.keys(input.weekMinutes)])].map(person => {
    const { minutes = 0, billableMinutes = 0 } = logged.get(person) ?? {};
    const week = input.weekMinutes[person];
    const capacityMinutes = week > 0 ? Math.round((week * days) / 7) : null;
    return {
      person, minutes, billableMinutes, capacityMinutes,
      freeMinutes: capacityMinutes === null ? null : capacityMinutes - minutes,
      used: capacityMinutes ? minutes / capacityMinutes : null,
    };
  }).sort((a, b) => b.minutes - a.minutes || a.person.localeCompare(b.person));
}
