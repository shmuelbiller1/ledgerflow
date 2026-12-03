const TAX_REPORT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function filterWorkspaceRows<T extends { workspaceId?: string }>(
  rows: T[] | undefined,
  workspaceId?: string | null,
): T[] {
  return (rows || []).filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId);
}

export function isValidPeriodRange(startDate: string, endDate: string): boolean {
  return TAX_REPORT_DATE_RE.test(startDate) && TAX_REPORT_DATE_RE.test(endDate) && startDate <= endDate;
}
