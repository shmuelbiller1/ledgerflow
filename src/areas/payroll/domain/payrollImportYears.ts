/**
 * Review #1062 follow-up: the pay dates of a year's payroll imported from a provider (journal entries with
 * `metadata.type === 'payroll-import'`, not void and not reversed: the rule the server's automatic pay run
 * refuses on). An import holds the provider's totals, not each person, so a contractor the provider paid is not
 * a vendor payment here and is missing from a 1099 worksheet built from payments.
 */
export interface PayrollImportEntry {
  workspaceId?: string;
  date?: string;
  status?: string;
  reversalEventId?: string | null;
  metadata?: object | null;
}

export function importedPayrollDates(entries: readonly PayrollImportEntry[], year: number, workspaceId?: string | null): string[] {
  const dates = new Set<string>();
  for (const e of entries) {
    if ((e.metadata as { type?: unknown } | null | undefined)?.type !== 'payroll-import') continue;
    if (workspaceId && e.workspaceId !== workspaceId) continue;
    if (e.status === 'void' || e.reversalEventId) continue;
    const day = String(e.date || '').slice(0, 10);
    if (Number(day.slice(0, 4)) === year) dates.add(day);
  }
  return [...dates].sort((a, b) => a.localeCompare(b));
}
