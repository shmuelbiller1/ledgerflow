/** Personal pages: the accounts in a figure and the general-ledger requests behind it. */
import { getComparePeriod } from '../../../../lib/fiscalCalendar';
import { OWN_PAGE_REPORTS, ownPagePeriod, type OwnPagePart } from './recipe';

/** The accounts in a figure: the account itself and every account under it in the chart. */
export function accountFamily(accounts: ReadonlyArray<{ id: string; parentId?: string }>, accountId: string): string[] {
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    children.set(account.parentId, [...(children.get(account.parentId) ?? []), account.id]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const child of children.get(id) ?? []) visit(child);
  };
  visit(accountId);
  return out;
}

/** Reports whose account row adds the accounts under it to its figure. Checked against every account-row report; none today:
 * profit-and-loss, balance-sheet, trial-balance, general-ledger and budget-vs-actual each hold the account's own postings. */
export const ACCOUNT_FAMILY_ROW_REPORTS: readonly string[] = [];
/** The accounts behind one account row: only the account itself unless that report really adds the accounts under it. */
export function figureAccounts(report: string, accountId: string, accounts: ReadonlyArray<{ id: string; parentId?: string }>): string[] {
  return ACCOUNT_FAMILY_ROW_REPORTS.includes(report) ? accountFamily(accounts, accountId) : [accountId];
}

/** Reports whose party rows are customers, and reports whose party rows are vendors. A list, never a pattern on the name. */
export const CUSTOMER_PARTY_REPORTS: readonly string[] = ['ar-aging-summary', 'open-invoices', 'sales-by-customer'];
export const VENDOR_PARTY_REPORTS: readonly string[] = ['ap-aging-summary', 'open-bills', 'expenses-by-vendor'];
export function partyRecordType(report: string): 'customer' | 'vendor' | null {
  if (CUSTOMER_PARTY_REPORTS.includes(report)) return 'customer';
  if (VENDOR_PARTY_REPORTS.includes(report)) return 'vendor';
  return null;
}

export interface EntryPeriod { startDate?: string; endDate: string }
export interface OwnPageEntryRequest { path: string; period: EntryPeriod; accountId: string; which: 'now' | 'earlier' }

function entriesPath(part: OwnPagePart, accountId: string, dates: EntryPeriod, workspaceId: string): string {
  const report = OWN_PAGE_REPORTS[part.report];
  const query = new URLSearchParams({ workspaceId, accountId });
  if (report?.dates === 'period' && dates.startDate) { query.set('startDate', dates.startDate); query.set('endDate', dates.endDate); }
  else query.set('endDate', dates.endDate);
  if (part.basis === 'cash' && report?.cash) query.set('basis', 'cash');
  if (part.labels) query.set('labels', part.labels);
  return `/api/v1/reports/registry/general-ledger?${query}`;
}

/** The existing general-ledger request for the entries behind one account figure of this part, with its dates and labels. */
export function entriesRequest(part: OwnPagePart, accountId: string, workspaceId: string, today: string, fiscalStart = 1): { path: string; period: EntryPeriod } {
  const report = OWN_PAGE_REPORTS[part.report];
  const full = ownPagePeriod(part.period, today, fiscalStart);
  const period: EntryPeriod = report?.dates === 'period' ? { startDate: full.startDate, endDate: full.endDate } : { endDate: full.endDate };
  return { path: entriesPath(part, accountId, period, workspaceId), period };
}

/** The entries behind a figure: the requested accounts, now and (with a comparison) in the earlier period. */
export function entriesRequests(part: OwnPagePart, accountIds: readonly string[], workspaceId: string, today: string, fiscalStart = 1): OwnPageEntryRequest[] {
  const report = OWN_PAGE_REPORTS[part.report];
  const full = ownPagePeriod(part.period, today, fiscalStart);
  const now: EntryPeriod = report?.dates === 'period' ? { startDate: full.startDate, endDate: full.endDate } : { endDate: full.endDate };
  const periods: Array<{ which: 'now' | 'earlier'; period: EntryPeriod }> = [{ which: 'now', period: now }];
  if (report?.compare && part.compare !== 'none') {
    const before = getComparePeriod(full.startDate, full.endDate, part.compare);
    if (before) periods.push({ which: 'earlier', period: report.dates === 'period' ? { startDate: before.startDate, endDate: before.endDate } : { endDate: before.endDate } });
  }
  return accountIds.flatMap(accountId => periods.map(({ which, period }) => ({
    path: entriesPath(part, accountId, period, workspaceId), period, accountId, which,
  })));
}
