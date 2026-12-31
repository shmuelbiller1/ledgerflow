import type { Employee } from '../../../types';

export type PayFrequency = Employee['payFrequency'];

/** How many times a year each schedule pays. */
const PERIODS: Record<PayFrequency, number> = { Weekly: 52, 'Bi-Weekly': 26, 'Semi-Monthly': 24, Monthly: 12 };
export const PAY_FREQUENCIES = ['Weekly', 'Bi-Weekly', 'Semi-Monthly', 'Monthly'] as const satisfies readonly PayFrequency[];

/**
 * The schedule a saved or sent word names. The roster's own words are "Weekly", "Bi-Weekly", "Semi-Monthly" and
 * "Monthly"; the command also took "weekly" and "biweekly" and saved them as they were, and a word nobody recognised
 * was paid as monthly: a weekly person got a month's pay every week. So every reader asks here.
 */
export function payFrequencyOf(word: unknown): PayFrequency | undefined {
  const plain = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return PAY_FREQUENCIES.find(f => f.toLowerCase().replace('-', '') === plain);
}

export const periodsPerYear = (word: unknown) => PERIODS[payFrequencyOf(word) ?? 'Monthly'];

/** Whether a run of one schedule pays this person. */
export const paidOn = (employee: Pick<Employee, 'payFrequency'>, schedule: PayFrequency | 'all') =>
  schedule === 'all' || (payFrequencyOf(employee.payFrequency) ?? 'Monthly') === schedule;

const FILING = { single: 'Single', married: 'Married', marriedfilingjointly: 'Married', headofhousehold: 'Head of Household' } as const;
/** The filing status a word names, or nothing: the tax tables know these three. */
export const filingStatusOf = (word: unknown): NonNullable<Employee['filingStatus']> | undefined =>
  FILING[String(word ?? '').toLowerCase().replace(/[^a-z]/g, '') as keyof typeof FILING];
