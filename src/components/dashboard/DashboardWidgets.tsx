import { ChevronDown, Pencil } from 'lucide-react';
import type { Workspace } from '../../types';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import React, { useMemo, useRef, useState } from 'react';
import { collection, getDocs, limit, orderBy, query, where } from '../../lib/db/firestore';
import { db } from '../../firebase';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { LEDGER_COLLECTIONS } from '../../lib/ledgerCollections';
import type { LedgerKey, LedgerCollectionSpec } from '../../lib/ledgerCollections';
import type { ChartAccount, Transaction, Invoice, Bill, Customer, Vendor } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { foldServerOpening, openingCutoff, openingDayFingerprint, periodBeforeOpening } from '../../lib/serverBalances';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { dashboardReportHref, dashboardComparison, withServerBalances, dashboardPeriod, dashboardAging, billsDueThisWeek, validDashboardPeriod, startingLayout, DASHBOARD_ROLES, DASHBOARD_WIDGETS } from '../../lib/dashboardOverview';
import type { DashboardRange, DashboardRole, DashboardWidget, DashboardLayout } from '../../lib/dashboardOverview';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { AGING_BUCKETS, partyStats } from '../../lib/aging';
import { reportVariance, reportPercent } from '../../lib/reportColumns';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { isPostable, isTransactionInDateRange } from '../../lib/txFilters';
import { useScenarioStore } from '../../lib/scenarioStore';
import { Info } from 'lucide-react';
import BankFeedHealth from './BankFeedHealth';
import DashboardTrendChart from './DashboardTrendChart';

/**
 * D-85/D-82: plain words for the first four cards. The rest keep the accounting names.
 * The ids stay the same, so layouts saved before this change keep working.
 */
const LABELS: Record<DashboardWidget, string> = { revenue: 'Revenue', expenses: 'Expenses', profit: 'Profit', networth: 'Net worth', scenario: 'Scenario preview', summary: 'Account summary', cash: 'Cash', receivables: 'Owed to you', payables: 'You owe', billsDue: 'Bills due this week', banks: 'Bank and cash accounts', feeds: 'Bank feed health', recent: 'Recent transactions', integrity: 'Books balance' };
const KPIS = ['networth', 'revenue', 'expenses', 'profit', 'cash'] as const;
const PRIMARY_WIDGETS: readonly DashboardWidget[] = ['cash', 'profit', 'receivables', 'payables', 'banks', 'billsDue', 'recent'];
const MORE_WIDGETS: readonly DashboardWidget[] = ['networth', 'revenue', 'expenses', 'integrity', 'summary', 'scenario', 'feeds'];
/** Each widget reads these collections; the refresh fetches their union once into one snapshot. */
const WIDGET_SOURCES: Record<DashboardWidget, readonly LedgerKey[]> = {
  revenue: ['accounts', 'transactions'], expenses: ['accounts', 'transactions'], profit: ['accounts', 'transactions'],
  networth: ['accounts', 'transactions'], cash: ['accounts', 'transactions'],
  banks: ['accounts', 'transactions'], summary: ['accounts', 'transactions'], recent: ['transactions'],
  integrity: ['accounts', 'transactions'], receivables: ['customers', 'invoices'],
  payables: ['vendors', 'bills'], billsDue: ['bills'], scenario: ['scenarios'], feeds: [],
};
/** The summary cards always use these, so a refresh always reads them (one consistent version). */
const SUMMARY_KEYS: readonly LedgerKey[] = ['accounts', 'transactions', 'invoices', 'bills', 'customers', 'vendors'];
const PARTIAL_KEYS: readonly LedgerKey[] = ['transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors'];
interface WidgetSnapshot {
  accounts?: ChartAccount[]; transactions?: Transaction[]; invoices?: Invoice[];
  bills?: Bill[]; customers?: Customer[]; vendors?: Vendor[];
  scenarios?: ReturnType<typeof useScenarioStore.getState>['scenarios'];
}
type LiveRefs = readonly [ChartAccount[], Transaction[], Invoice[], Bill[], Customer[], Vendor[], ReturnType<typeof useScenarioStore.getState>['scenarios']];
/** One atomic refresh result. Summary cards and widgets read the same snapshot or the live store, never a mix. */
interface DashboardSnapshot {
  workspaceId: string;
  at: number;
  values: WidgetSnapshot;
  truncated: LedgerKey[];
  liveRefs: LiveRefs;
}
interface RefreshFailure { workspaceId: string; message: string }

/** A server snapshot answer is used only when it holds every collection the refresh asked for. */
function serverSnapshot(answer: unknown, keys: readonly LedgerKey[]): { values: WidgetSnapshot; truncated: LedgerKey[] } | null {
  if (!answer || typeof answer !== 'object') return null;
  const body = answer as { values?: unknown; truncated?: unknown };
  if (!body.values || typeof body.values !== 'object') return null;
  const rows = body.values as Record<string, unknown>;
  const values: WidgetSnapshot = {};
  const truncated: LedgerKey[] = [];
  for (const key of keys) {
    if (!Array.isArray(rows[key])) return null;
    (values as Record<string, unknown>)[key] = rows[key];
    if (Array.isArray(body.truncated) && body.truncated.includes(key)) truncated.push(key);
  }
  return { values, truncated };
}

/** Which live-store array each snapshot collection came from, so a newer live collection replaces only itself. */
const SNAPSHOT_REFS: Record<keyof WidgetSnapshot, number> = { accounts: 0, transactions: 1, invoices: 2, bills: 3, customers: 4, vendors: 5, scenarios: 6 };
function freshSnapshotValue<K extends keyof WidgetSnapshot>(snapshot: DashboardSnapshot | null, liveRefs: LiveRefs, key: K): WidgetSnapshot[K] | undefined {
  if (!snapshot || snapshot.values[key] === undefined) return undefined;
  return snapshot.liveRefs[SNAPSHOT_REFS[key]] === liveRefs[SNAPSHOT_REFS[key]] ? snapshot.values[key] : undefined;
}
/** The latest live collection arrays; a refresh is only applied if none of them changed while it ran. */
function liveCollections(): LiveRefs {
  const ledger = useLedgerStore.getState();
  return [ledger.accounts, ledger.transactions, ledger.invoices, ledger.bills, ledger.customers, ledger.vendors, useScenarioStore.getState().scenarios];
}

/** The person's own arrangement in this browser, or null (BC-02: then their role's starting layout). */
function readOwn(key: string): unknown { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
/** "2026-11-01" → "Nov 1, 2026" (the date as written, no time-zone shift) */
const shortDate = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };

function InfoTooltip({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; width: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = React.useId();
  const show = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) { setOpen(true); return; }
    const width = Math.min(256, Math.max(0, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setCoords({ left, top: rect.bottom + 4, width });
    setOpen(true);
  };
  const hide = () => { setOpen(false); setCoords(null); };
  return (
    <span className="relative inline-flex" onMouseEnter={show} onMouseLeave={hide}>
      <button ref={trigger} type="button" aria-label={`About ${label}`} aria-describedby={open ? id : undefined} onFocus={show} onBlur={hide} onClick={show} onKeyDown={event => { if (event.key === 'Escape') hide(); }} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--muted)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--brass)]">
        <Info aria-hidden="true" size={14} />
      </button>
      {open && <span id={id} role="tooltip" style={coords ? { left: coords.left, top: coords.top, width: coords.width } : undefined} className={`pointer-events-none z-50 w-64 max-w-[80vw] rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-2 text-xs font-normal text-[var(--text)] shadow-lg ${coords ? 'fixed' : 'absolute start-0 top-full mt-1'}`}>{text}</span>}
    </span>
  );
}

export default function DashboardWidgets({ children, afterTopBar }: { children?: React.ReactNode; afterTopBar?: React.ReactNode }) {
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedDashboardWidgets key={`${uid || 'guest'}:${workspaceId}`} afterTopBar={afterTopBar}>{children}</ScopedDashboardWidgets>;
}
function ScopedDashboardWidgets({ children, afterTopBar }: { children?: React.ReactNode; afterTopBar?: React.ReactNode }) {
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const isGuest = useAuthStore(state => state.isGuest && !state.user);
  const accounts = useLedgerStore(state => state.accounts), transactions = useLedgerStore(state => state.transactions);
  const invoices = useLedgerStore(state => state.invoices), bills = useLedgerStore(state => state.bills);
  const customers = useLedgerStore(state => state.customers), vendors = useLedgerStore(state => state.vendors);
  const storeCurrency = useLedgerStore(state => state.baseCurrency);
  const truncated = useLedgerStore(state => state.truncatedCollections), failed = useDataNeedsStore(state => state.failed);
  const loaded = useDataNeedsStore(state => state.loaded);
  const { loading } = useLedgerCollections('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors');
  const scenarios = useScenarioStore(state => state.scenarios), activeScenarioId = useScenarioStore(state => state.activeScenarioId);
  const { loading: scenarioLoading } = useLedgerCollections('scenarios');
  const fiscalStart = workspace?.fiscalYearStartMonth || 1, currency = workspace?.currency || storeCurrency;
  const today = getLocalDateISO();
  const [range, setRange] = useState<DashboardRange>('month');
  const [custom, setCustom] = useState(() => dashboardPeriod('month', today, fiscalStart));
  const period = useMemo(() => range === 'custom' ? custom : dashboardPeriod(range, today, fiscalStart), [range, custom, today, fiscalStart]);
  const valid = validDashboardPeriod(period);
  const preferenceKey = `lf_dashboard_layout_v1:${uid || 'guest'}:${workspaceId || 'none'}`;
  const role = useCurrentRole();
  const [layout, setLayout] = useState(() => startingLayout(readOwn(preferenceKey), workspace?.roleDashboards, role));
  const [storageError, setStorageError] = useState(false);
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [refreshError, setRefreshError] = useState<RefreshFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [detailsFor, setDetailsFor] = useState<DashboardWidget | null>(null);
  const refreshInFlight = useRef(false);
  const refreshRequest = useRef(0);
  const moreKey = `lf_dashboard_more_open_v1:${uid || 'guest'}:${workspaceId || 'none'}`;
  const [moreOpen, setMoreOpen] = useState(() => { try { return localStorage.getItem(moreKey) === '1'; } catch { return false; } });
  const changeMoreOpen = (open: boolean) => { setMoreOpen(open); try { localStorage.setItem(moreKey, open ? '1' : '0'); } catch { /* best-effort: nothing kept to save */ } };
  const visibleWidgetIds = layout.order.filter(id => !layout.hidden.includes(id));
  const liveRefs = useMemo<LiveRefs>(() => [accounts, transactions, invoices, bills, customers, vendors, scenarios], [accounts, transactions, invoices, bills, customers, vendors, scenarios]);
  // A refresh snapshot is per collection: a newer live update replaces only that collection,
  // while the other refreshed collections stay fresh instead of reverting to older rows.
  const snapshotForWorkspace = snapshot && snapshot.workspaceId === workspaceId ? snapshot : null;
  const freshFromSnapshot = (key: LedgerKey) => key in SNAPSHOT_REFS && freshSnapshotValue(snapshotForWorkspace, liveRefs, key as keyof WidgetSnapshot) !== undefined;

  const refreshWidgets = async () => {
    if (isGuest || !workspaceId || refreshInFlight.current) return;
    refreshInFlight.current = true;
    const request = ++refreshRequest.current;
    const startedRefs = liveCollections();
    setRefreshing(true);
    setRefreshError(null);
    try {
      const keys: LedgerKey[] = [...SUMMARY_KEYS];
      if (visibleWidgetIds.includes('scenario')) keys.push('scenarios');
      // One serializable server read gives every collection the same database moment. If that route is
      // unavailable (an older server or a test double), fall back to the separate workspace-scoped reads.
      let fromServer: { values: WidgetSnapshot; truncated: LedgerKey[] } | null = null;
      try {
        const query = new URLSearchParams({ workspaceId, ...(keys.includes('scenarios') ? { includeScenarios: '1' } : {}) }).toString();
        const answer = await runCommand<unknown>({ path: `/api/v1/balances/dashboard-snapshot?${query}` });
        fromServer = serverSnapshot(answer, keys);
      } catch { fromServer = null; }
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId || refreshRequest.current !== request) return;
      if (fromServer) {
        setSnapshot({ workspaceId, at: Date.now(), values: fromServer.values, truncated: fromServer.truncated, liveRefs: startedRefs });
        return;
      }
      const results = new Map<LedgerKey, { value?: WidgetSnapshot; truncated?: LedgerKey; error?: string }>();
      // Fetch each distinct source once; the whole result becomes one snapshot or none of it does.
      await Promise.all(keys.map(async key => {
        const spec: LedgerCollectionSpec = LEDGER_COLLECTIONS[key];
        const clauses = [where('workspaceId', '==', workspaceId)];
        if (spec.newestFirstBy) clauses.push(orderBy(spec.newestFirstBy, 'desc'));
        clauses.push(limit(spec.cap));
        try {
          // These are workspace-scoped client reads with the existing RLS enforcement.
          const snap = await getDocs(query(collection(db, spec.collection), ...clauses));
          results.set(key, {
            value: { [key]: snap.docs.map(doc => ({ id: doc.id, ...doc.data() })) } as WidgetSnapshot,
            truncated: snap.docs.length >= spec.cap ? key : undefined,
          });
        } catch (error) {
          results.set(key, { error: error instanceof Error ? error.message : 'Refresh failed' });
        }
      }));
      // A workspace switch or a newer refresh makes this answer obsolete.
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId || refreshRequest.current !== request) return;
      const failedKeys = keys.filter(key => results.get(key)?.error);
      if (failedKeys.length) {
        // Partial or failed refresh: keep the last consistent figures and say what failed.
        setRefreshError({ workspaceId, message: failedKeys.map(key => `${key}: ${results.get(key)?.error}`).join('; ') });
        return;
      }
      const values: WidgetSnapshot = {};
      const truncatedKeys: LedgerKey[] = [];
      for (const key of keys) {
        const result = results.get(key);
        if (result?.value) Object.assign(values, result.value);
        if (result?.truncated) truncatedKeys.push(result.truncated);
      }
      // Keep the live refs from the start — any collection that changed while the read ran is
      // newer than this snapshot and is shown from the live store; the others use the refresh.
      setSnapshot({ workspaceId, at: Date.now(), values, truncated: truncatedKeys, liveRefs: startedRefs });
    } finally {
      refreshInFlight.current = false;
      if (refreshRequest.current === request && useAuthStore.getState().currentWorkspaceId === workspaceId) setRefreshing(false);
    }
  };
  const changeLayout = (next: DashboardLayout) => { setLayout(next); try { localStorage.setItem(preferenceKey, JSON.stringify(next)); setStorageError(false); } catch { setStorageError(true); } };
  const resetLayout = () => { setLayout(startingLayout(null, workspace?.roleDashboards, role)); try { localStorage.removeItem(preferenceKey); } catch { /* nothing kept to remove */ } };
  // BC-02: an owner gives a role this arrangement as its starting dashboard
  const [forRole, setForRole] = useState<DashboardRole>('bookkeeper');
  const [roleNote, setRoleNote] = useState('');
  const giveToRole = async () => {
    if (!workspace) return;
    // a failed save only means the starting dashboard is not remembered; say so and carry on
    let body: { roleDashboards?: Workspace['roleDashboards'] } = {};
    try {
      body = await runCommand<{ roleDashboards?: Workspace['roleDashboards'] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/role-dashboards`, method: 'PUT', body: { role: forRole, layout } });
    } catch (err) {
      setRoleNote(commandErrorMessage(err, uiLanguageNow()));
      return;
    }
    useAuthStore.setState(state => ({ workspaces: state.workspaces.map(w => (w.id === workspace.id ? { ...w, roleDashboards: body.roleDashboards } : w)) }));
    setRoleNote(`Saved: ${forRole === 'owner' ? 'owners' : `${forRole}s`} who have not arranged their own start from this layout.`);
  };
  const move = (id: DashboardWidget, direction: number) => {
    const group = PRIMARY_WIDGETS.includes(id) ? PRIMARY_WIDGETS : MORE_WIDGETS;
    const members = layout.order.filter(widget => group.includes(widget));
    const index = members.indexOf(id), target = index + direction;
    if (index < 0 || target < 0 || target >= members.length) return;
    const order = [...layout.order];
    const from = order.indexOf(id), to = order.indexOf(members[target]);
    [order[from], order[to]] = [order[to], order[from]]; changeLayout({ ...layout, order });
  };
  // Effective data: one consistent version for the summary cards and every widget.
  const scoped = useMemo(() => {
    const belongs = (record: { workspaceId?: string }) => !workspaceId || record.workspaceId === workspaceId;
    const fromSnapshot = <T extends { workspaceId?: string }>(key: keyof WidgetSnapshot, live: T[]) => ((freshSnapshotValue(snapshotForWorkspace, liveRefs, key) as T[] | undefined) ?? live).filter(belongs);
    return {
      accounts: fromSnapshot('accounts', accounts),
      transactions: fromSnapshot('transactions', transactions),
      invoices: fromSnapshot('invoices', invoices),
      bills: fromSnapshot('bills', bills),
      customers: fromSnapshot('customers', customers),
      vendors: fromSnapshot('vendors', vendors),
    };
  }, [snapshotForWorkspace, liveRefs, workspaceId, accounts, transactions, invoices, bills, customers, vendors]);
  const effectiveScenarios = freshSnapshotValue(snapshotForWorkspace, liveRefs, 'scenarios') || scenarios;
  // L-123 step 3b: the server's balances through the oldest loaded day, folded in (src/lib/serverBalances.ts).
  // It only applies to the same effective transactions: a different cutoff or changed entries on that day show the gap.
  const serverOpening = useLedgerStore(state => state.serverOpening);
  const opening = serverOpening && (!workspaceId || serverOpening.workspaceId === workspaceId) ? serverOpening : null;
  const effectiveCutoff = useMemo(() => openingCutoff(scoped.transactions), [scoped.transactions]);
  const effectiveOpening = opening && opening.asOf === effectiveCutoff
    && (!opening.dayFingerprint || opening.dayFingerprint === openingDayFingerprint(scoped.transactions, opening.asOf)) ? opening : null;
  const openingMismatch = Boolean(snapshotForWorkspace && opening && !effectiveOpening);
  const data = useMemo(() => {
    if (!valid) return null;
    const loadedOnly = dashboardComparison(scoped.accounts, scoped.transactions, period);
    return effectiveOpening ? withServerBalances(loadedOnly, dashboardComparison(scoped.accounts, foldServerOpening(scoped.transactions, effectiveOpening), period), period, effectiveOpening.asOf) : loadedOnly;
  }, [valid, scoped, period, effectiveOpening]);
  const ar = useMemo(() => valid ? dashboardAging(scoped.customers, scoped.invoices, 'customer', period.endDate, currency) : { rows: [], top: [] }, [scoped, valid, period.endDate, currency]);
  const ap = useMemo(() => valid ? dashboardAging(scoped.vendors, scoped.bills, 'vendor', period.endDate, currency) : { rows: [], top: [] }, [scoped, valid, period.endDate, currency]);
  const recent = useMemo(() => scoped.transactions.filter(tx => isPostable(tx) && isTransactionInDateRange(tx, period.startDate, period.endDate)).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id)).slice(0, 5), [scoped, period.startDate, period.endDate]);
  // with the server's balances folded in, entries past the loading cap no longer change the totals (only a period
  // that starts on or before the server's day still reads the loaded entries alone, and says so)
  const capCovered = !!effectiveOpening && !periodBeforeOpening(period.startDate, effectiveOpening);
  const snapshotTruncated = new Set<LedgerKey>(snapshotForWorkspace?.truncated || []);
  const partial = PARTIAL_KEYS.filter(key => {
    const failedNow = Boolean(failed[key]) && !freshFromSnapshot(key);
    const capped = freshFromSnapshot(key) ? snapshotTruncated.has(key) : isCollectionCapped(truncated, key);
    return failedNow || (capped && !(key === 'transactions' && capCovered));
  });
  const owedToYou = useMemo(() => valid ? partyStats(scoped.invoices.filter(doc => !doc.date || doc.date.slice(0, 10) <= period.endDate), [], 'customer', period.endDate, currency).outstandingCents : 0, [scoped.invoices, valid, period.endDate, currency]);
  const youOwe = useMemo(() => valid ? partyStats(scoped.bills.filter(doc => !doc.date || doc.date.slice(0, 10) <= period.endDate), [], 'vendor', period.endDate, currency).outstandingCents : 0, [scoped.bills, valid, period.endDate, currency]);
  const summaryReady = valid && data && !partial.length && (isGuest || PARTIAL_KEYS.every(key => loaded[key] || freshFromSnapshot(key)));
  const logicalRefreshFailure = refreshError?.workspaceId === workspaceId ? refreshError.message : '';
  const reportLink = (report: string) => dashboardReportHref(report, period.startDate, period.endDate, fiscalStart);
  const preloadReportView = (report: string) => {
    void import('../reporting/Reports');
    if (report === 'pnl') void import('../ledger/ProfitAndLossView');
    else if (report === 'balance-sheet') void import('../ledger/BalanceSheetView');
    else if (report === 'trial-balance') void import('../ledger/TrialBalanceView');
    else if (report === 'ar-aging') void import('../reporting/ARAgingReportView');
    else if (report === 'ap-aging') void import('../reporting/APAgingReportView');
  };
  const openReportInSpa = (event: React.MouseEvent<HTMLAnchorElement>, report: string) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = event.currentTarget.getAttribute('href');
    if (!href) return;
    event.preventDefault();
    preloadReportView(report);
    window.history.pushState(window.history.state, '', href);
    useUIStore.getState().setActiveReportTab(report);
    useUIStore.getState().setActiveTab('reports');
    window.dispatchEvent(new window.Event('ledgerflow:report-link'));
  };
  const aging = (value: typeof ar, side: 'customer' | 'vendor') => {
    const agingReport = side === 'customer' ? 'ar-aging' : 'ap-aging';
    return <>
      <dl className="space-y-1 mt-3">{AGING_BUCKETS.map(bucket => <div key={bucket.key} className="flex justify-between gap-2"><dt>{bucket.label}</dt><dd>{formatCurrency(value.rows.reduce((sum, row) => sum + row.buckets[bucket.key], 0), currency)}</dd></div>)}</dl>
      <h3 className="font-semibold mt-4">Top 5 overdue {side === 'customer' ? 'customers' : 'vendors'}</h3>
      {value.top.length === 0 ? <p>No overdue balances in the loaded documents.</p> : <ul>{value.top.map(row => <li key={row.partyId} className="flex justify-between gap-2 py-1"><bdi className="min-w-0 break-words">{row.partyName}</bdi><span className="tabular-nums shrink-0">{formatCurrency(row.overdue, currency)}</span></li>)}</ul>}
      <a className="inline-flex min-h-11 items-center underline" href={reportLink(agingReport)} onPointerEnter={() => preloadReportView(agingReport)} onFocus={() => preloadReportView(agingReport)} onClick={event => openReportInSpa(event, agingReport)}>Open aging report</a>
    </>;
  };
  const renderWidget = (id: DashboardWidget) => {
    if (!data) return null;
    if (KPIS.includes(id as typeof KPIS[number])) {
      const metric = id as typeof KPIS[number], delta = reportVariance(data.current[metric], data.previous[metric]);
      const targetReport = ['cash', 'networth'].includes(metric) ? 'balance-sheet' : 'pnl';
      const tone = metric === 'expenses' ? 'out' : metric === 'revenue' || metric === 'profit' ? 'in' : 'balance';
      return <><a href={reportLink(targetReport)} onPointerEnter={() => preloadReportView(targetReport)} onFocus={() => preloadReportView(targetReport)} onClick={event => openReportInSpa(event, targetReport)} className="min-h-11 flex items-center text-2xl font-bold tabular-nums">{formatCurrency(data.current[metric], currency)}<span className="sr-only"> Open {LABELS[id]} report</span></a>
        <p className="text-sm text-[var(--muted)]">{['cash', 'networth'].includes(metric) ? `As of ${period.endDate}` : 'Selected period activity'} · Vs previous period: {formatCurrency(delta.amount, currency)} ({reportPercent(delta.percent)})</p>
        <DashboardTrendChart chartId={`dashboard-${metric}`} rows={data.months.map(month => ({ label: month.label, cents: month[metric] }))} label={LABELS[id]} currency={currency} tone={tone} periodEndDate={period.endDate} detailsOpen={detailsFor === id} onCloseDetails={() => setDetailsFor(null)} /></>;
    }
    if (id === 'receivables') return aging(ar, 'customer');
    if (id === 'payables') return aging(ap, 'vendor');
    if (id === 'billsDue') {
      const dueSummary = billsDueThisWeek(scoped.bills, getLocalDateISO(), currency);
      return (
        <div>
          <p className="text-2xl font-bold tabular-nums">{formatCurrency(dueSummary.totalCents, currency)}</p>
          <p className="text-sm text-[var(--muted)]">{dueSummary.count} {dueSummary.count === 1 ? 'bill' : 'bills'} due in the next 7 days</p>
          {dueSummary.bills.length === 0 ? (
            <p className="text-sm text-[var(--muted)] mt-3">No bills due this week.</p>
          ) : (
            <ul className="mt-3 space-y-1 text-sm">
              {dueSummary.bills.map(item => (
                <li key={item.id} className="flex justify-between gap-2 py-1 border-b border-[var(--border)] last:border-b-0">
                  <span className="min-w-0 truncate"><bdi>{item.vendorName}</bdi> · {item.dueDate}</span>
                  <span className="tabular-nums shrink-0">{formatCurrency(item.amountDueCents, item.currency)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2 mt-4"><button type="button" className="btn-tonal min-h-11" onClick={() => useUIStore.getState().setActiveTab('bills')}>View bills</button></div>
        </div>
      );
    }
    if (id === 'scenario') {
      if (scenarioLoading) return <p role="status">Loading scenario preview…</p>;
      const scenario = effectiveScenarios.find(item => item.id === activeScenarioId);
      const ghosts = scenario?.ghosts.filter(ghost => ghost.isActive && ghost.date >= period.startDate && ghost.date <= period.endDate) || [];
      if (ghosts.length === 0) return <p className="text-sm text-[var(--muted)]">Forecast preview only; excluded from posted figures.{scenario?.name ? ` ${scenario.name}` : ''} No active scenario entries in this range.</p>;
      return <><p className="text-sm">Forecast preview only; excluded from posted figures. {scenario?.name}</p><ul>{ghosts.map(ghost => <li key={ghost.id} className="py-2"><bdi>{ghost.description}</bdi><span className="block text-sm">{ghost.date} · {ghost.type} · {formatCurrency(Math.abs(ghost.amountCents), currency)}</span></li>)}</ul></>;
    }
    if (id === 'feeds') return <BankFeedHealth key={snapshotForWorkspace?.at || 0} />;
    if (id === 'banks') return <><p className="text-sm">Posted ledger balances including opening balances, as of {period.endDate}, in base currency.</p><ul>{data.current.banks.map(bank => <li key={bank.id}><button type="button" onClick={() => useUIStore.getState().openRecord({ type: 'account', id: bank.id })} className="min-h-11 flex justify-between gap-3 w-full text-start"><bdi className="min-w-0 break-words">{bank.name}</bdi><span className="shrink-0 tabular-nums">{formatCurrency(bank.cents, currency)}</span></button></li>)}</ul>{data.current.banks.length === 0 && <p>No cash-role accounts.</p>}</>;
    if (id === 'summary') return <dl>{data.current.summary.map(row => <div key={row.label} className="flex justify-between gap-2 py-2"><dt>{row.label}<span className="block text-xs text-[var(--muted)]">{row.scope}</span></dt><dd className="tabular-nums">{formatCurrency(row.cents, currency)}</dd></div>)}</dl>;
    if (id === 'recent') return <ul>{recent.map(tx => <li key={tx.id}><button type="button" onClick={() => useUIStore.getState().openRecord({ type: 'transaction', id: tx.id })} className="min-h-11 w-full text-start py-2"><bdi className="break-words">{tx.description || 'Transaction'}</bdi><span className="block text-sm text-[var(--muted)]">{tx.date} · {formatCurrency(tx.totalAmountCents, tx.currency)}</span></button></li>)}{recent.length === 0 && <li>No posted transactions in this range.</li>}</ul>;
    return <><p>{data.current.balanced && !data.current.orphanCount ? 'Balanced' : 'Review needed'}</p><p className="text-sm">Statement balance at {period.endDate}. {data.current.orphanCount} orphaned account lines.</p><a href={reportLink('trial-balance')} onPointerEnter={() => preloadReportView('trial-balance')} onFocus={() => preloadReportView('trial-balance')} onClick={event => openReportInSpa(event, 'trial-balance')} className="min-h-11 inline-flex items-center underline">Open trial balance</a></>;
  };
  const renderWidgetCard = (id: DashboardWidget) => {
    const widget = snapshotForWorkspace;
    const sources = WIDGET_SOURCES[id];
    const sourceFailures = sources.filter(key => failed[key] && !freshFromSnapshot(key));
    const pending = isGuest ? [] : sources.filter(key => !loaded[key] && !freshFromSnapshot(key));
    const isKpi = KPIS.includes(id as typeof KPIS[number]);
    const sourceFresh = sources.length > 0 && sources.every(freshFromSnapshot);
    const liveDataText = isGuest ? 'Demo data — no live refresh' : sourceFresh && widget ? `Refreshed at ${new Date(widget.at).toLocaleTimeString()}` : id === 'feeds' ? 'Latest server response; sync date shown below' : 'Live data; update time not tracked';
    const agingNote = id === 'receivables' || id === 'payables' ? ` Current unpaid amounts aged at ${period.endDate}; documents dated later are excluded. Past payments are not rewound.` : '';
    return <article key={id} aria-label={LABELS[id]} className="min-w-0 h-full border border-[var(--line)] rounded-xl bg-[var(--panel)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex min-w-0 items-center gap-1.5">
          {isKpi ? <h2 className="font-semibold"><button type="button" onClick={() => setDetailsFor(id)} aria-label={`Open ${LABELS[id]} details`} className="text-start hover:underline">{LABELS[id]}</button></h2> : <h2 className="font-semibold">{LABELS[id]}</h2>}
          <InfoTooltip label={LABELS[id]} text={`${liveDataText}${agingNote}`} />
        </div>
      </div>
      {(sourceFailures.length > 0) ? <p role="alert">Could not load {sourceFailures.join(', ')}. Use Refresh to try again.</p> : <>
        {pending.length ? <p role="status">Loading {pending.join(', ')}…</p> : <>
        {sources.some(key => snapshotTruncated.has(key)) ? <p role="status">Partial history: {sources.filter(key => snapshotTruncated.has(key)).join(', ')}</p> : null}
        {renderWidget(id)}</>}
      </>}
    </article>;
  };
  return <section aria-label="Dashboard widgets" className="space-y-4">
    <div className="flex flex-wrap gap-3 items-center"><label className="flex items-center gap-2 text-sm text-[var(--muted)]">Period<select aria-label="Period (dashboard date range)" value={range} onChange={event => setRange(event.target.value as DashboardRange)} className="min-h-11 text-sm text-[var(--text)] border border-[var(--line)] bg-[var(--surface)] rounded-lg px-3"><option value="month">This month</option><option value="quarter">This fiscal quarter</option><option value="year">This fiscal year</option><option value="custom">Custom range</option></select></label>
      {range === 'custom' && <><label>From<input aria-label="Dashboard from" type="date" value={custom.startDate} onChange={event => setCustom({ ...custom, startDate: event.target.value })} className="block min-h-11 bg-[var(--panel)] border rounded px-2" /></label><label>To<input aria-label="Dashboard to" type="date" value={custom.endDate} onChange={event => setCustom({ ...custom, endDate: event.target.value })} className="block min-h-11 bg-[var(--panel)] border rounded px-2" /></label></>}
      {valid && <span className="text-sm text-[var(--muted)]">{shortDate(period.startDate)} – {shortDate(period.endDate)}</span>}
      <button type="button" onClick={() => void refreshWidgets()} disabled={isGuest || refreshing} aria-busy={refreshing || undefined} className="btn-tonal min-h-11" aria-label="Refresh dashboard">{refreshing ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    {logicalRefreshFailure && <p role="alert" data-testid="dashboard-refresh-error">Refresh failed: {logicalRefreshFailure}. Showing the last consistent figures. Nothing was changed.</p>}
    {afterTopBar}
    {!valid && <p role="alert">Choose valid dates with From on or before To.</p>}
    {loading && <p role="status">Loading dashboard collections…</p>}
    {partial.length > 0 && <p role="alert">Incomplete data: {partial.join(', ')}. These loaded-data figures may omit history; use authoritative reports before relying on totals.</p>}
    {openingMismatch && <p role="alert">Opening balances are not included in these refreshed figures because the refreshed entries do not match the cut-off the server summed. Use the reports before relying on totals.</p>}
    <section aria-label="Dashboard at a glance" className="space-y-2">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {[
          { label: 'Cash', cents: data?.current.cash, report: 'balance-sheet' },
          { label: 'Owed to you', cents: owedToYou, report: 'ar-aging' },
          { label: 'You owe', cents: youOwe, report: 'ap-aging' },
          { label: range === 'month' ? 'Profit this month' : 'Profit for period', cents: data?.current.profit, report: 'pnl' },
         ].map(item => {
          const amount = summaryReady ? formatCurrency(item.cents ?? 0, currency) : !valid ? 'Choose dates' : partial.length ? 'Unavailable' : 'Loading…';
          return <a key={item.report} role={valid ? undefined : 'link'} tabIndex={valid ? undefined : -1} href={valid ? reportLink(item.report) : undefined} onPointerEnter={valid ? () => preloadReportView(item.report) : undefined} onFocus={valid ? () => preloadReportView(item.report) : undefined} onClick={valid ? event => openReportInSpa(event, item.report) : undefined} aria-disabled={!valid} data-summary-report={item.report} className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--panel)] px-3 py-2 min-h-11">
          {/* the name comes from what is shown (label + amount), so it always includes the visible text */}
          <span className="block text-sm text-[var(--muted)]">{item.label}</span>{' '}
          <span id={`dashboard-summary-${item.report}`} className="block text-right text-lg font-semibold tabular-nums break-all">{amount}</span><span className="sr-only"> report</span>
        </a>; })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-[var(--muted)]" data-testid="dashboard-balances-source">{isGuest ? 'Demo data' : effectiveOpening ? `Balances through ${effectiveOpening.asOf} as summed by the server, plus the loaded entries` : 'Loaded data'} · Cash at end date; profit for selected period{effectiveOpening && periodBeforeOpening(period.startDate, effectiveOpening) ? ` (from the loaded entries: the period starts on or before ${effectiveOpening.asOf}, so it may omit older entries; open the P&L report for the server's figures)` : ''}.</span>
        <a href="#tasks" className="min-h-11 inline-flex items-center text-sm font-semibold underline underline-offset-2 shrink-0">Open tasks</a>
      </div>
      <p className="text-xs text-[var(--muted)]">Current unpaid amounts; later documents excluded. Past payments are not reconstructed.</p>
    </section>
    {children}
    {valid && <p className="text-sm text-[var(--muted)]">Previous period: {data?.previousPeriod.startDate} to {data?.previousPeriod.endDate}. Sparklines show 12 calendar months ending at the selected date.</p>}
    <details className="group"><summary className="btn-tonal min-h-11 inline-flex cursor-pointer">Customize widgets<ChevronDown aria-hidden="true" size={15} className="transition-transform group-open:rotate-180" /></summary><div className="space-y-1 mt-2">{layout.order.map(id => {
        const group = PRIMARY_WIDGETS.includes(id) ? PRIMARY_WIDGETS : MORE_WIDGETS;
        const members = layout.order.filter(widget => group.includes(widget));
        const index = members.indexOf(id);
        return <div key={id} className="flex flex-wrap items-center gap-2"><label className="min-h-11 flex items-center gap-2 flex-1"><input type="checkbox" checked={!layout.hidden.includes(id)} onChange={event => changeLayout({ ...layout, hidden: event.target.checked ? layout.hidden.filter(key => key !== id) : [...layout.hidden, id] })} />{LABELS[id]}</label><button type="button" aria-label={`Move ${LABELS[id]} up`} disabled={index === 0} onClick={() => move(id, -1)} className="btn-tonal min-h-11 min-w-11 px-2 text-xs disabled:opacity-40">Up</button><button type="button" aria-label={`Move ${LABELS[id]} down`} disabled={index === members.length - 1} onClick={() => move(id, 1)} className="btn-tonal min-h-11 min-w-11 px-2 text-xs disabled:opacity-40">Down</button></div>;
      })}</div><div className="flex flex-wrap gap-2"><button type="button" onClick={resetLayout} className="btn-tonal min-h-11">Reset layout</button><button type="button" onClick={() => window.dispatchEvent(new window.Event('ledgerflow:edit-details'))} className="btn-tonal min-h-11" title="Edit record details (Ctrl/⌘ + Alt + E)"><Pencil aria-hidden="true" size={15} />Edit details</button></div>
      {role === 'owner' && <div className="flex flex-wrap items-center gap-2"><label className="min-h-11 flex items-center gap-2">Starting dashboard for<select value={forRole} onChange={event => setForRole(event.target.value as DashboardRole)} className="border border-[var(--line)] rounded bg-[var(--panel)] px-2 py-1">{DASHBOARD_ROLES.map(r => <option key={r} value={r}>{r === 'owner' ? 'owners' : `${r}s`}</option>)}</select></label><button type="button" onClick={() => void giveToRole()} className="btn-tonal min-h-11">Give them this layout</button>{roleNote && <p role="status">{roleNote}</p>}</div>}</details>
    {storageError && <p role="status">Layout changed for this visit; this browser could not save it.</p>}
    {valid && (() => {
      const visible = layout.order.filter(id => !layout.hidden.includes(id));
      const primary = visible.filter(id => PRIMARY_WIDGETS.includes(id));
      const more = visible.filter(id => MORE_WIDGETS.includes(id));
      const firstRow = primary.slice(0, 2);
      const secondRow = primary.slice(2, 4);
      const thirdLeft = primary[4];
      const thirdRight = primary.slice(5);
      return <>
        <div className="space-y-4">
          {firstRow.length > 0 && <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">{firstRow.map(renderWidgetCard)}</div>}
          {secondRow.length > 0 && <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">{secondRow.map(renderWidgetCard)}</div>}
          {(thirdLeft || thirdRight.length > 0) && <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
            {thirdLeft && renderWidgetCard(thirdLeft)}
            {thirdRight.length > 0 && <div className="grid auto-rows-fr gap-4">{thirdRight.map(renderWidgetCard)}</div>}
          </div>}
        </div>
        {more.length > 0 && <details className="group border-t border-[var(--line)] pt-2" open={moreOpen}>
          <summary onClick={event => { event.preventDefault(); changeMoreOpen(!moreOpen); }} className="min-h-11 flex items-center gap-2 cursor-pointer text-sm font-semibold text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--brass)]">More<ChevronDown aria-hidden="true" size={15} className="ms-auto transition-transform group-open:rotate-180" /></summary>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 items-stretch">{more.map(renderWidgetCard)}</div>
        </details>}
      </>;
    })()}
    {layout.hidden.length === DASHBOARD_WIDGETS.length && <p>All widgets are hidden. Use Customize widgets or Reset layout to show them.</p>}
  </section>;
}
