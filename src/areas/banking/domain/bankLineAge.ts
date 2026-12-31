import { civilDateParts, dayNumber, getLocalDateISO } from '../../../lib/calendarDate';
import { importWords } from '../../../locales/areas/import-words';

export type BankLineAgeGroup = 'over30' | '7to30' | 'under7' | 'future' | 'unknown';

export const bankLineAgeLabels: Record<BankLineAgeGroup, string> = {
  get over30() { return importWords.t('bankLineAge.over30Days'); },
  get '7to30'() { return importWords.t('bankLineAge.730Days'); },
  get under7() { return importWords.t('bankLineAge.under7Days'); },
  get future() { return importWords.t('bankLineAge.futureDates'); },
  get unknown() { return importWords.t('bankLineAge.unknownDate'); },
};

/**
 * B-3 (OPEN-1544): what the waiting time is measured from — when the line arrived (the import/arrival
 * timestamp the server stamps), so a statement dated months ago that was imported yesterday has waited a
 * day, not months. Lines imported before arrival was recorded have no provenance: their statement date
 * is the only evidence and is used as-is. Nothing is invented — an unusable arrival falls back to the
 * statement date, and only when both fail is the age unknown.
 */
export function bankLineWaitingDate(line: { date: string; createdAt?: string }, timezone?: string): string {
  if (line.createdAt) {
    const arrived = new Date(line.createdAt);
    if (!Number.isNaN(arrived.getTime())) {
      // the same calendar the `today` argument uses (workspace zone), so a line imported just now never
      // reads as future against today
      const day = getLocalDateISO(arrived, timezone);
      if (civilDateParts(day)) return day;
    }
  }
  return line.date;
}

/** Waiting age from `bankLineWaitingDate` — arrival time, not the statement date alone. */
export function bankLineAgeGroup(line: { date: string; createdAt?: string }, today: string, timezone?: string): BankLineAgeGroup {
  const date = bankLineWaitingDate(line, timezone);
  if (!civilDateParts(date) || !civilDateParts(today)) return 'unknown';
  const age = dayNumber(today.trim()) - dayNumber(date.trim());
  if (age < 0) return 'future';
  if (age > 30) return 'over30';
  return age >= 7 ? '7to30' : 'under7';
}

/** Calendar-day ordering avoids DST/UTC shifts, by the same waiting date the age groups use. Never mutates the browser cache. */
export function oldestBankLinesFirst<T extends { date: string; createdAt?: string }>(lines: readonly T[], timezone?: string): T[] {
  const waitingNumber = (line: T) => {
    const date = bankLineWaitingDate(line, timezone);
    return civilDateParts(date) ? dayNumber(date.trim()) : Infinity;
  };
  return [...lines].sort((a, b) => waitingNumber(a) - waitingNumber(b));
}
