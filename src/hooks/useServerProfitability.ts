import { usePartialReportInputs } from './usePartialReportInputs';
import { itemGroupMarginResponse } from '../lib/itemGroupMarginResponse';
import { useCallback, useMemo } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { rangeRevision } from '../lib/serverTopLines';
import { anyCollectionCapped } from '../lib/ledgerCollections';
import { useLedgerCollections } from './useLedgerCollections';
import { customerGrossProfit } from '../lib/customerGrossProfit';
import { grossMarginByItemGroup, monthsBetween } from '../lib/grossMarginByGroup';
import { salesTrends, trendWindowStart, type TrendRow } from '../lib/documentTrends';
import { profitabilityLines, type ProfitabilityBy, type ProfitabilityInput, type ProfitabilityLine } from '../lib/profitabilityLines';
import { useServerRangeReport, type RangeReportRead, type RangeReportSource } from './useServerRangeReport';
import { useBookCurrency } from './useBookCurrency';

/**
 * The loaded inputs of the invoice-based reports (profitability, customer gross profit), the workspace's own records
 * only, whether any of their lists (entries included) is capped or failed to load, and a request key that changes with any of them: the invoices of the
 * range and the small, fully loaded lists (names, unit costs, account classes, budgets) are all report inputs.
 */
function useInvoiceReportInputs(from: string | undefined) {
  useLedgerCollections('customers', 'inventory', 'invoices', 'creditNotes');
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const baseCurrency = useBookCurrency();
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const items = useLedgerStore(s => s.inventory);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const projects = useLedgerStore(s => s.projects);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  // A capped entry list can leave out cost of goods sold posted before the range (it is read at any date), and a list
  // that failed to load is as incomplete as a capped one: either way the report is asked of the server.
  const truncatedInput = useLedgerStore(s => anyCollectionCapped(s.truncatedCollections, ['invoices', 'creditNotes', 'inventory', 'accounts', 'customers', 'projects', 'transactions']) || Boolean(s.truncatedCollections?.['dimensionNodes']));
  const failedInput = useDataNeedsStore(s => Boolean((['invoices', 'creditNotes', 'inventory', 'accounts', 'customers', 'projects', 'transactions'] as const).some(k => s.failed[k])));
  const creditNotesPending = useDataNeedsStore(s => !guest && !s.loaded.creditNotes && !s.failed.creditNotes);
  const listsCapped = truncatedInput || failedInput;
  const input = useMemo(() => {
    const own = <T extends { workspaceId?: string }>(rows: T[] | undefined) => (rows || []).filter(r => !workspaceId || !r.workspaceId || r.workspaceId === workspaceId);
    return {
      customers: own(customers),
      invoices: own(invoices),
      creditNotes: own(creditNotes),
      items: own(items),
      transactions: own(transactions),
      accounts: own(accounts),
      projects: own(projects),
      dimensionNodes: own(dimensionNodes as Array<(typeof dimensionNodes)[number] & { workspaceId?: string }>),
      baseCurrency,
    };
  }, [workspaceId, baseCurrency, customers, invoices, creditNotes, items, transactions, accounts, projects, dimensionNodes]);
  const extraKey = useMemo(() => JSON.stringify([rangeRevision(input.transactions, ''), input.invoices.filter(i => !from || (i.date || '') >= from), input.creditNotes.filter(c => !from || (c.date || '') >= from), input.items, input.accounts, input.customers, input.projects, input.dimensionNodes]),
    [input, from]);
  return { input: input as Omit<ProfitabilityInput, 'startDate' | 'endDate'>, listsCapped, creditNotesPending, extraKey };
}

const parseLines = (body: Record<string, unknown>) => (Array.isArray(body.lines) ? body.lines as ProfitabilityLine[] : null);

/**
 * L-123 step 4i: profitability by customer, item or project over `from`…`to` (src/lib/profitabilityLines.ts). When the
 * loaded entries are capped and the range reaches the oldest loaded day, or the loaded invoices, items, accounts,
 * customers or projects are capped, invoices or their cost of goods sold may be missing, so the lines come from the
 * server (GET /api/v1/balances/profitability). A change to any loaded input asks again. No dates (all time) stays on
 * the loaded lists, as the server reads at most three years.
 */
export function useServerProfitability(by: ProfitabilityBy, from: string | undefined, to: string | undefined): { lines: ProfitabilityLine[]; source: RangeReportSource } {
  const { input, listsCapped, creditNotesPending, extraKey } = useInvoiceReportInputs(from);
  const loaded = useMemo(() => (creditNotesPending ? [] : profitabilityLines(by, { ...input, startDate: from, endDate: to })), [by, input, from, to, creditNotesPending]);
  const query = useMemo(() => ({ by }), [by]);
  const { report, source } = useServerRangeReport({ path: 'profitability', from, to, query, extraKey, alsoIncomplete: listsCapped, parse: parseLines, loaded });
  if (source !== 'server' && creditNotesPending) return { lines: [], source: 'loaded-incomplete' };
  return { lines: report, source };
}

export type CustomerGrossProfitRow = ReturnType<typeof customerGrossProfit>[number];
const parseRows = (body: Record<string, unknown>) => (Array.isArray(body.rows) ? body.rows as CustomerGrossProfitRow[] : null);

/**
 * L-123 step 4j: gross profit by customer over `from`…`to` (customerGrossProfit, rows keyed by customer id so a
 * comparison period can be matched), from the server (GET /api/v1/balances/customer-gross-profit) on the same terms
 * as profitability. `enabled` false (an invalid period, loading) keeps the loaded rows and asks nothing.
 */
export function useServerCustomerGrossProfit(from: string, to: string, enabled: boolean): { rows: CustomerGrossProfitRow[]; source: RangeReportSource } {
  const { input, listsCapped, creditNotesPending, extraKey } = useInvoiceReportInputs(from);
  const loaded = useMemo(() => (enabled && !creditNotesPending ? customerGrossProfit({ ...input, startDate: from, endDate: to }) : []), [enabled, creditNotesPending, input, from, to]);
  const { report, source } = useServerRangeReport({
    path: 'customer-gross-profit', from: enabled ? from : undefined, to: enabled ? to : undefined, extraKey, alsoIncomplete: listsCapped, parse: parseRows, loaded,
  });
  if (enabled && source !== 'server' && creditNotesPending) return { rows: [], source: 'loaded-incomplete' };
  return { rows: report, source };
}

export type ItemGroupMargin = ReturnType<typeof grossMarginByItemGroup>;

/**
 * L-123 step 4k: gross margin by item group for each month of `year` (grossMarginByItemGroup), from the server
 * (GET /api/v1/balances/item-group-margin) on the same terms as profitability.
 */
export function useServerItemGroupMargin(year: number): { report: ItemGroupMargin } & RangeReportRead {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const { input, listsCapped, creditNotesPending, extraKey } = useInvoiceReportInputs(from);
  const partial = usePartialReportInputs(['invoices', 'creditNotes', 'inventory', 'transactions', 'accounts']);
  const months = useMemo(() => monthsBetween(`${year}-01`, `${year}-12`), [year]);
  const workspace = useAuthStore(s => s.currentWorkspaceId) || '';
  const emptyReport = useMemo<ItemGroupMargin>(() => ({
    months,
    rows: [],
    totals: months.map(month => ({ month, salesCents: 0, costCents: 0, marginCents: 0, marginPct: null, costIsEstimate: false })),
  }), [months]);
  const loaded = useMemo(() => (creditNotesPending ? emptyReport : grossMarginByItemGroup({ ...input, months })), [creditNotesPending, emptyReport, input, months]);
  const parseGroups = useCallback((body: Record<string, unknown>) => itemGroupMarginResponse(body, workspace, months), [workspace, months]);
  const read = useServerRangeReport({ path: 'item-group-margin', from, to, extraKey, alsoIncomplete: listsCapped || partial, parse: parseGroups, loaded });
  if (read.source !== 'server' && creditNotesPending) return { report: emptyReport, source: 'loaded-incomplete', pending: true, retry: read.retry };
  return read;
}

const parseTrends = (body: Record<string, unknown>) => (Array.isArray(body.rows) ? body.rows as TrendRow[] : null);

/**
 * L-123 step 4l: sales per month by customer or item over the twelve months ending `asOf` (salesTrends), from the server
 * (GET /api/v1/balances/sales-trends) on the same terms as profitability. `enabled` false (an invalid date, loading,
 * purchases) keeps the loaded rows and asks nothing.
 */
export function useServerSalesTrends(asOf: string, group: 'customer' | 'item', enabled: boolean): { rows: TrendRow[]; source: RangeReportSource } {
  const from = enabled ? trendWindowStart(asOf) : undefined;
  const { input, listsCapped, creditNotesPending, extraKey } = useInvoiceReportInputs(from);
  const loaded = useMemo(() => (enabled && !creditNotesPending ? salesTrends(input, asOf, group) : []), [enabled, creditNotesPending, input, asOf, group]);
  const query = useMemo(() => ({ group }), [group]);
  const { report, source } = useServerRangeReport({
    path: 'sales-trends', from, to: enabled ? asOf : undefined, query, extraKey, alsoIncomplete: listsCapped, parse: parseTrends, loaded,
  });
  if (enabled && source !== 'server' && creditNotesPending) return { rows: [], source: 'loaded-incomplete' };
  return { rows: report, source };
}
