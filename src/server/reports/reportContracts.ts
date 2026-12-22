/**
 * RCC-1 (report-consumer contract): what every report route under `/api/v1/reports` (also mounted at `/api/reports`)
 * and `/api/v1/balances` accepts and promises, declared once. The registered reports (`/registry/:id`) declare
 * theirs on their definitions (registeredReportCore.ts `ReportContract`); the routes below — older routes the
 * screens, the SDK, Flo's `run_report` and scripts still call — declare theirs here, in the same shape.
 *
 * `enforceRouteContract` (mounted first on both routers) refuses, with a 400, any query parameter a route does not
 * take and any parameter given twice, so a filter can never silently disappear; a label parameter on a route that
 * cannot honour one is refused with a pointer to one that can. `docs/REPORT_FILTER_COVERAGE.md` is generated from
 * these contracts and the registry (scripts/report-coverage.ts), and report-contract-coverage.test.ts keeps every
 * route, its contract and the document in step.
 */
import type express from 'express';
import { FULL_LABEL_SUPPORT } from '../../lib/labelExpression';
import type { ReportContract } from './registry/types';

export interface RouteContract extends ReportContract {
  readonly mount: 'reports' | 'balances';
  readonly method: 'GET' | 'POST';
  readonly path: string;
  /** every query (GET) or body (POST) key it reads; nothing else is accepted */
  readonly params: readonly string[];
  /** the registered report answering the same question, when there is one */
  readonly registryId?: string;
}

/** Cache bypass (AUD-10, `&_read=…`): not a filter, accepted on every GET (a POST body is never cached). */
export const NEUTRAL_PARAMS = ['_read'] as const;

/** Parameter names that ask for a label filter, in any of the forms callers have tried. */
const LABEL_LIKE = /^(labels?|label\..+|labelDimension|labelValue|labelFilter|dimension|dimensionId|dimensions?|tags?|property|project|department|class|location)$/i;

const LEDGER_LABELS = { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'not-applicable' } as const;
const LEDGER_LABELS_BALANCE = { support: FULL_LABEL_SUPPORT, openingBalancesWithLabels: 'excluded-unattributable' } as const;
const LABEL_PARAMS = ['labels', 'labelDimension', 'labelValue'] as const;

type Base = Pick<RouteContract, 'dates' | 'basis' | 'currency' | 'figures' | 'openingBalances' | 'labels'>;
const period = (figures: RouteContract['figures'] = 'activity'): Base => ({ dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures, openingBalances: 'not-applicable', labels: false });
const asOf = (figures: RouteContract['figures'] = 'balance', openingBalances: RouteContract['openingBalances'] = 'included'): Base => ({ dates: 'as-of', basis: ['accrual'], currency: 'workspace-base', figures, openingBalances, labels: false });
const r = (path: string, params: readonly string[], base: Base, extra: Partial<RouteContract> = {}): RouteContract =>
  ({ mount: 'reports', method: 'GET', path, params: ['workspaceId', ...params], ...base, ...extra });
const b = (path: string, params: readonly string[], base: Base, extra: Partial<RouteContract> = {}): RouteContract =>
  ({ mount: 'balances', method: 'GET', path, params: ['workspaceId', ...params], ...base, ...extra });

export const ROUTE_CONTRACTS: readonly RouteContract[] = [
  // ── financial statements ──────────────────────────────────────────────────────────────────────────────────────
  r('/profit-and-loss', ['startDate', 'endDate', 'basis', ...LABEL_PARAMS], { ...period(), basis: ['accrual', 'cash'], labels: LEDGER_LABELS }, { registryId: 'profit-and-loss' }),
  r('/pl', ['startDate', 'endDate', 'basis', ...LABEL_PARAMS], { ...period(), basis: ['accrual', 'cash'], labels: LEDGER_LABELS }, { registryId: 'profit-and-loss', notes: 'Alias of /profit-and-loss.' }),
  r('/balance-sheet', ['endDate', 'asOfDate', 'basis', ...LABEL_PARAMS], { ...asOf(), basis: ['accrual', 'cash'], labels: { ...LEDGER_LABELS_BALANCE, refusedOnBasis: ['cash'] } },
    { registryId: 'balance-sheet', notes: 'asOfDate is the same as endDate (both must agree when both are given).' }),
  r('/trial-balance', ['asOfDate', 'endDate', 'includeMigrationControls', ...LABEL_PARAMS], { ...asOf(), labels: LEDGER_LABELS_BALANCE },
    { registryId: 'trial-balance', notes: 'endDate is the same as asOfDate (both must agree when both are given).' }),
  r('/cash-flow', ['startDate', 'endDate', ...LABEL_PARAMS], { ...period('activity-and-balance'), basis: ['cash'], openingBalances: 'included', labels: LEDGER_LABELS_BALANCE },
    { registryId: 'cash-flow-statement', notes: 'openingCashCents/closingCashCents: with a label filter, from labelled cash lines since the beginning, without the cash accounts\' own opening balances. An unlabelled bank line for lines both inside and outside the filter cannot be attributed: refused (LABEL_UNSUPPORTED, naming the entries).' }),
  r('/general-ledger', ['startDate', 'endDate', 'accountId', ...LABEL_PARAMS], { ...period('activity-and-balance'), openingBalances: 'included', labels: LEDGER_LABELS_BALANCE }, { registryId: 'general-ledger' }),
  r('/budget-vs-actual', ['month'], period(), { registryId: 'budget-vs-actual', notes: 'One calendar month. Budgets are per account, so label filters are refused.' }),
  r('/budget-explain', ['month', 'dimensionId', 'value'], period(), { notes: 'The same month and budget reader as /budget-vs-actual, with exact source lines and each dimension value\'s share of actual costs. Budgets stay at account level; no dimension budget is invented.' }),
  r('/aging', ['type'], asOf('documents', 'not-applicable'), { registryId: 'ar-aging-summary', notes: 'Open documents today, by days overdue (type=ar|ap).' }),
  r('/statement', ['type', 'contactId', 'startDate', 'endDate', 'entity'], period('activity-and-balance'), { notes: 'A customer or vendor statement; entity is its own one-entity scope (statementByEntity.ts), not a general label filter.' }),
  // ── explain this number and label breakdowns ──────────────────────────────────────────────────────────────────
  r('/explain', ['accountIds', 'startDate', 'endDate', ...LABEL_PARAMS], { ...period('activity-and-balance'), openingBalances: 'included', labels: LEDGER_LABELS_BALANCE },
    { notes: 'Without startDate it is a balance and includes the accounts\' own opening balances, unless a label filter is given (they carry no label).' }),
  { ...r('/explain', ['accountIds', 'startDate', 'endDate', ...LABEL_PARAMS], { ...period('activity-and-balance'), openingBalances: 'included', labels: LEDGER_LABELS_BALANCE }), method: 'POST', notes: 'The same, with the parameters in the body (a long list of accounts).' },
  r('/by-label', ['dimensionId', 'startDate', 'endDate'], period(), { notes: 'The P&L split by every value of one label (dimensionId), adding back to the P&L; a further label filter is refused.' }),
  r('/balance-sheet-by-label', ['dimensionId', 'value', 'endDate'], asOf('balance', 'not-applicable'), { notes: 'One value\'s balance sheet; the accounts\' own opening balances are reported apart (notLabelled), as they carry no label.' }),
  { ...r('/group-summary', ['groupId', 'startDate', 'endDate', 'reportCurrency', 'rates', 'detail'], period()), params: ['groupId', 'startDate', 'endDate', 'reportCurrency', 'rates', 'detail'], notes: 'Several workspaces side by side; translated when reportCurrency is given.' },
  r('/group-explain', ['groupId', 'startDate', 'endDate', 'reportCurrency', 'rates', 'accountIds'], period(), { notes: 'Read-only: reconciles the group report total to each authorized member\'s report and source lines. Missing members are counted without names or amounts; partial coverage withholds a complete-group conclusion.' }),
  // ── stock ─────────────────────────────────────────────────────────────────────────────────────────────────────
  r('/inventory-details', ['startDate', 'endDate'], period('activity-and-balance')),
  r('/stock-aging', ['asOf'], asOf('balance', 'not-applicable')),
  // ── operational (operationalReportRoutes.ts) ──────────────────────────────────────────────────────────────────
  r('/party-aging', ['side', 'asOfDate'], asOf('documents', 'not-applicable')),
  r('/party-balances', ['asOfDate'], asOf('documents', 'not-applicable')),
  r('/payment-methods', ['startDate', 'endDate', 'compareStartDate', 'compareEndDate'], period()),
  r('/budget-actual-periods', ['startDate', 'endDate', 'mode', 'budgetId'], period()),
  // ── /api/v1/balances (balanceRoutes.ts) ───────────────────────────────────────────────────────────────────────
  b('/', ['asOf', 'byLabel'], asOf('balance', 'not-applicable'), { notes: 'Per-account cents of every postable entry to asOf, without the accounts\' own opening balances; byLabel=1 adds label → value → account, never a filter.' }),
  b('/dashboard-snapshot', ['includeScenarios'], { dates: 'none', basis: ['accrual'], currency: 'workspace-base', figures: 'activity', openingBalances: 'not-applicable', labels: false }, { notes: 'Raw workspace-scoped dashboard collections (accounts, transactions, invoices, bills, customers, vendors; includeScenarios=1 adds scenarios) read in one serializable read-only transaction for Dashboard Refresh, with the browser caps.' }),
  b('/closed-through', [], { ...asOf('balance', 'not-applicable'), dates: 'none' }),
  b('/activity', ['from', 'to', 'excludeDocumentId'], period()),
  b('/top-lines', ['from', 'to', 'limit'], period()),
  b('/sales-by-item', ['from', 'to'], period('documents')),
  b('/asset-register', ['asOf'], asOf()),
  b('/expense-by-category', ['from', 'to'], period()),
  b('/income-by-source', ['from', 'to'], period()),
  b('/monthly-averages', ['from', 'to'], period()),
  b('/tag-breakdown', ['from', 'to'], period(), { notes: 'Split by every tag; a filter by label is refused.' }),
  b('/depreciation-ledger', ['from', 'to'], period()),
  b('/profitability', ['from', 'to', 'by'], period('documents'), { notes: 'by=project groups by the project label; it is a breakdown, never a filter.' }),
  b('/customer-gross-profit', ['from', 'to'], period('documents')),
  b('/item-group-margin', ['from', 'to'], period('documents')),
  b('/sales-trends', ['from', 'to', 'group'], period('documents')),
  b('/purchase-trends', ['from', 'to'], period('documents')),
  b('/registration-threshold', ['from', 'to', 'entity', 'activity'], period(), { notes: 'entity and activity name the labels to group by, not values to filter on.' }),
  b('/spread-waterfall', ['from', 'to', 'side'], period()),
  b('/chart-exploration', ['from', 'to'], period()),
  b('/customer-lifetime-value', ['from', 'to', 'lifespan'], period('documents')),
  b('/transactions-by-reference', ['from', 'to'], period()),
  b('/general-ledger', ['from', 'to'], { ...period('activity-and-balance'), openingBalances: 'included' }, { notes: 'Every account; a label filter is refused here — use /api/v1/reports/general-ledger?labels=…' }),
  b('/entry-query', ['from', 'to', 'q', 'min', 'max', 'accounts'], period()),
  b('/entry-years', [], { ...period(), dates: 'none' }),
];

export function routeContract(mount: RouteContract['mount'], method: string, path: string): RouteContract | undefined {
  // trailing slashes trimmed in one pass (a regex /\/+$/ backtracks on a long run of slashes; the path is the caller's)
  let end = path.length;
  while (end > 1 && path.charCodeAt(end - 1) === 47) end--;
  // Codex P2 on #1349: Express matches routes case-insensitively, so the contract must too — /AGING reaches the /aging
  // handler, and must not slip past the contract with labels= it would ignore
  const p = path.slice(0, end).toLowerCase();
  return ROUTE_CONTRACTS.find(c => c.mount === mount && c.method === method.toUpperCase() && c.path.toLowerCase() === p);
}

/** Why these parameters cannot be taken (null when they can). */
export function contractProblem(contract: RouteContract, params: Record<string, unknown>): { message: string; code: string; unsupported: string[] } | null {
  const repeated = Object.entries(params).filter(([, v]) => v !== undefined && typeof v !== 'string' && contract.method === 'GET').map(([k]) => k);
  if (repeated.length) return { code: 'INVALID_INPUT', message: `Give each parameter once, as text: ${repeated.join(', ')}`, unsupported: repeated };
  // `_read` only breaks a GET cache (AUD-10: the report cache is by URL); a POST body is never cached, so it has no `_read`
  const allowed = new Set<string>([...contract.params, ...(contract.method === 'GET' ? NEUTRAL_PARAMS : [])]);
  const unknown = Object.keys(params).filter(k => !allowed.has(k));
  if (!unknown.length) return null;
  const labelAsk = unknown.filter(k => LABEL_LIKE.test(k));
  if (labelAsk.length && !contract.labels) {
    const better = contract.registryId ? ` (the registered report /registry/${contract.registryId} says in its contract which filters it takes)` : '';
    return {
      code: 'LABEL_UNSUPPORTED',
      message: `${contract.path} cannot be filtered by label, so ${labelAsk.join(', ')} was refused rather than ignored${better}. Reports that take labels=…: /profit-and-loss, /balance-sheet, /trial-balance, /cash-flow, /general-ledger, /explain.`,
      unsupported: unknown,
    };
  }
  return {
    code: 'UNSUPPORTED_PARAMETER',
    message: `${contract.path} does not take ${unknown.join(', ')}; it takes ${contract.params.join(', ')}.${labelAsk.length ? ' For a label filter use labels=label=value (e.g. labels=region=NORTH|SOUTH;department!=SALES).' : ''}`,
    unsupported: unknown,
  };
}

/** Mounted first on the report and balance routers: a parameter a route does not take is refused, never dropped. */
export function enforceRouteContract(mount: RouteContract['mount']): express.RequestHandler {
  return (req, res, next) => {
    const contract = routeContract(mount, req.method, req.path);
    if (!contract) return next();
    const params = (contract.method === 'POST' ? (req.body && typeof req.body === 'object' ? req.body : {}) : req.query) as Record<string, unknown>;
    const problem = contractProblem(contract, params);
    if (!problem) return next();
    res.status(400).json({ status: 'error', code: problem.code, message: problem.message, details: { unsupported: problem.unsupported, accepted: contract.params } });
  };
}

/**
 * The registered reports that take `labels` (kept equal to the registry's own contracts by
 * report-contract-coverage.test.ts; listed here so Flo's tool description needs no database code).
 */
export const REGISTRY_LABEL_REPORT_IDS = ['profit-and-loss', 'balance-sheet', 'trial-balance', 'cash-flow-statement', 'general-ledger'] as const;

/** Flo's `run_report` `params` description, from the contracts: where a label filter is taken and how it is written. */
export function runReportParamsDescription(): string {
  const routes = [...new Set(ROUTE_CONTRACTS.filter(c => c.labels && c.method === 'GET' && c.path !== '/pl').map(c => c.path.slice(1)))];
  return [
    'The report\'s query parameters; workspaceId is supplied.',
    'A label filter goes in labels: label=value clauses joined by ";" that must all hold, values joined by "|" (either), "!=" to leave values out,',
    'a trailing "*" for a value and the values beneath it (e.g. region=NORTH|SOUTH;department!=SALES).',
    `Reports that take labels: ${routes.join(', ')}, ${REGISTRY_LABEL_REPORT_IDS.map(id => `registry/${id}`).join(', ')}.`,
    'Any parameter a report does not take is refused (400), never ignored: then ask the person, do not drop the filter.',
    'A labelled balance (labelScope.completeness "labelled-history") leaves out the accounts\' own opening balances; say so.',
  ].join(' ');
}
