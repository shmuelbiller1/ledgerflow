/**
 * The maintenance log of a fixed asset (X-06): each service, repair or inspection with its day, what
 * was done, who did it and what it cost, newest first; and the day the next service is due, reminded
 * like the warranty (src/lib/assetReminders.ts). The log is a record, not a posting: what a service
 * cost is booked on its bill.
 */
import type { AssetMaintenance } from '../../../types';
import { stockWords } from '../../../locales/areas/stock-words';

export const MAX_MAINTENANCE = 500;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Date.parse normalizes February 30; a maintenance day must round-trip unchanged. */
export function isMaintenanceDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

/** Why this entry can't be added, or null. */
export function maintenanceProblem(entry: { date?: string; description?: string; costCents?: number; nextDue?: string; by?: string }): string | null {
  if (!entry.date || !isMaintenanceDay(entry.date)) return stockWords.t('assetMaintenance.giveDayWasDone');
  const what = (entry.description || '').trim();
  if (what.length < 2 || what.length > 300) return stockWords.t('assetMaintenance.sayWhatWasDone2');
  if (entry.costCents !== undefined && (!Number.isSafeInteger(entry.costCents) || entry.costCents < 0)) return stockWords.t('assetMaintenance.costAmount0More');
  if (entry.nextDue && (!isMaintenanceDay(entry.nextDue))) return stockWords.t('assetMaintenance.nextServiceDayYyyyMm');
  if (entry.by && entry.by.trim().length > 120) return stockWords.t('assetMaintenance.whoDidMustBe120');
  if (entry.nextDue && entry.nextDue <= entry.date) return stockWords.t('assetMaintenance.nextServiceComesAfterOne');
  return null;
}

/** The log with this entry in it, newest first. */
export function withEntry(log: AssetMaintenance[] | undefined, entry: AssetMaintenance): AssetMaintenance[] {
  if ((log || []).length >= MAX_MAINTENANCE) throw new Error(stockWords.t('assetMaintenance.logAlreadyHasEntriesRemove', { maxMaintenance: MAX_MAINTENANCE }));
  return [entry, ...(log || [])]
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

/** What the log cost in all, in whole cents. */
export const maintenanceCost = (log: AssetMaintenance[] | undefined) => (log || []).reduce((s, e) => s + (e.costCents || 0), 0);
