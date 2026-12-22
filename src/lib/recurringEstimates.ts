import type { Estimate, RecurringTransaction } from '../types';
import { calculateNextOccurrence } from './recurringEngine';
import { getLocalDateISO } from './calendarDate';

const DAY_MS = 86_400_000;
export const ESTIMATE_FREQUENCIES: Array<RecurringTransaction['frequency']> = ['monthly', 'quarterly', 'yearly'];

export function estimateValidityDays(estimate: Partial<Estimate>): number {
  if (!estimate.date || !estimate.expiryDate) return 30;
  const days = Math.round((Date.parse(`${String(estimate.expiryDate).slice(0, 10)}T00:00:00Z`) - Date.parse(`${String(estimate.date).slice(0, 10)}T00:00:00Z`)) / DAY_MS);
  return days > 0 ? days : 30;
}

export function recurringEstimateProblem(schedule: { frequency?: string; customerId?: string; lines?: unknown[] }): string | null {
  if (!schedule.customerId) return 'A recurring estimate needs a customer.';
  if (Array.isArray(schedule.lines) && schedule.lines.length === 0) return 'An estimate with no lines cannot repeat.';
  if (!ESTIMATE_FREQUENCIES.includes(schedule.frequency as RecurringTransaction['frequency'])) {
    return 'An estimate can repeat monthly, quarterly or yearly.';
  }
  return null;
}

export function recurringEstimateSchedule(estimate: Partial<Estimate>, frequency: RecurringTransaction['frequency'], today: string = getLocalDateISO()) {
  const start = (estimate.date || today).slice(0, 10);
  const anchorDay = Number(start.split('-')[2]) || 1;
  let nextOccurrence = calculateNextOccurrence(start, frequency, anchorDay);
  for (let steps = 0; steps < 1000 && nextOccurrence <= today.slice(0, 10); steps += 1) nextOccurrence = calculateNextOccurrence(nextOccurrence, frequency, anchorDay);
  const validityDays = estimateValidityDays(estimate);
  const { id: _id, number: _number, status: _status, date: _date, expiryDate: _expiry,
    signToken: _token, signTokenBy: _tokenBy, signTokenAt: _tokenAt,
    signature: _signature, convertedInvoiceId: _converted, orderedAt: _orderedAt, orderedBy: _orderedBy,
    createdAt: _created, updatedAt: _updated, ...estimateTemplate } = estimate as Estimate & { signToken?: unknown; signTokenBy?: unknown; signTokenAt?: unknown };
  return {
    description: `Recurring estimate: ${estimate.customerName || 'Customer'}`,
    amountCents: estimate.amountCents || 0,
    frequency,
    nextOccurrence,
    anchorDay,
    sourceEstimateId: estimate.id,
    isActive: true,
    status: 'active',
    type: 'estimate' as const,
    payee: estimate.customerName || '',
    estimateTemplate: { ...estimateTemplate, validityDays },
  };
}

export interface EstimateOccurrence {
  scheduleId: string;
  dueDate: string;
  nextOccurrence: string;
}

export function estimateDraftsDue(
  schedules: Array<Pick<RecurringTransaction, 'id' | 'isActive' | 'nextOccurrence' | 'frequency' | 'anchorDay' | 'status'>>,
  today: string,
): EstimateOccurrence[] {
  const due: EstimateOccurrence[] = [];
  const day = String(today).slice(0, 10);
  for (const schedule of schedules) {
    if (schedule.status !== 'active' || schedule.isActive === false) continue;
    let next = String(schedule.nextOccurrence || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) continue;
    for (let steps = 0; steps < 60 && next <= day; steps += 1) {
      const following = calculateNextOccurrence(next, schedule.frequency, schedule.anchorDay || Number(next.split('-')[2]) || 1);
      due.push({ scheduleId: schedule.id, dueDate: next, nextOccurrence: following });
      next = following;
    }
  }
  return due.sort((a, b) => (a.dueDate === b.dueDate ? a.scheduleId.localeCompare(b.scheduleId) : a.dueDate.localeCompare(b.dueDate)));
}

export function nextEstimateDraft(
  estimate: Partial<Estimate>,
  copy: { id: string; number: string; date: string },
): Estimate {
  const validityDays = (estimate as { validityDays?: number }).validityDays || estimateValidityDays(estimate);
  const date = String(copy.date).slice(0, 10);
  const expiry = new Date(Date.parse(`${date}T00:00:00Z`) + validityDays * DAY_MS).toISOString().slice(0, 10);
  const { signToken: _token, signTokenBy: _tokenBy, signTokenAt: _tokenAt, ...safeEstimate } = estimate as Partial<Estimate> & {
    signToken?: unknown; signTokenBy?: unknown; signTokenAt?: unknown;
  };
  return {
    ...safeEstimate,
    id: copy.id,
    number: copy.number,
    date,
    expiryDate: expiry,
    status: 'draft',
    ...(Array.isArray(estimate.milestones) ? { milestones: estimate.milestones.map(({ invoicedAt: _done, ...m }) => m) } : {}),
    signature: undefined,
    convertedInvoiceId: undefined,
    orderedAt: undefined,
    orderedBy: undefined,
  } as Estimate;
}
