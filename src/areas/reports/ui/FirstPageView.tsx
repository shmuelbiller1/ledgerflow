/**
 * The first page (docs/prompts/PERSONAL-PAGES.md part 3), shown only under Reports → My pages as a new page to try.
 * It reads the official reports and the who-did-what command; nothing here calculates money a second way and nothing
 * calls AI. A guest reads the made-up sample books in this browser through the same report code.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { runOwnPageReport } from './guestReport';
import {
  buildFirstPage, firstPagePeriods, splitFirstNeed,
  type FirstPageFigure, type FirstPageNeed, type FirstPageRate, type FirstPageReportOutput,
} from '../domain/personalPages/firstPage';
import { ServerCommandError, commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { formatCurrency, formatDate, safeConfirm, workspaceToday } from '../../../lib/utils';
import { monthTitle } from '../../../lib/monthTitle';
import { formatLabelExpression, singleLabelExpression } from '../../../lib/labelExpression';
import { reportFilterLabels } from '../../../lib/dimensionUtils';
import type { WhoDidWhat as WhoAnswer, WhoRow } from '../../../lib/whoDidWhat';
import { useValuesWithProjects } from './useLabelValues';
import { useArea } from '../../../locales/useArea';
import { firstPageWords } from '../../../locales/areas/first-page';
import SnapReceiptDialog from '../../../components/layout/SnapReceiptDialog';
import { createRetryableLazy } from '../../../lib/lazyWithRetry';

const ReceivePaymentModal = createRetryableLazy(() => import('../../../components/sales/ReceivePaymentModal'));

type Settled = { ok: true; value: FirstPageReportOutput } | { ok: false; status: number; message: string };
type ReportName = 'pl' | 'plBefore' | 'openBills' | 'openInvoices' | 'balanceSheet' | 'overview';
interface Loaded {
  key: string;
  pl?: FirstPageReportOutput;
  plBefore?: FirstPageReportOutput;
  openBills?: FirstPageReportOutput;
  openInvoices?: FirstPageReportOutput;
  balanceSheet?: FirstPageReportOutput;
  overview?: FirstPageReportOutput;
  errors: Partial<Record<ReportName, Settled & { ok: false }>>;
}

function reportPath(workspaceId: string, reportId: string, params: Record<string, string>): string {
  const query = new URLSearchParams({ workspaceId });
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  return `/api/v1/reports/registry/${encodeURIComponent(reportId)}?${query.toString()}`;
}

async function settleReport(path: string): Promise<Settled> {
  try {
    return { ok: true, value: await runOwnPageReport(path) as unknown as FirstPageReportOutput };
  } catch (error) {
    return {
      ok: false,
      status: error instanceof ServerCommandError ? error.status : 0,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function formatPercent(change: number, before: number): string {
  if (before === 0) return change === 0 ? '0' : '';
  return Math.abs((change / Math.abs(before)) * 100).toFixed(1).replace(/\.0$/, '');
}


export default function FirstPageView({ onBack }: { onBack: () => void }) {
  const t = useArea(firstPageWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const role = useCurrentRole();
  const language = useUIStore(s => s.language);
  const openRecord = useUIStore(s => s.openRecord);
  const goToPage = useUIStore(s => s.goToPage);
  const openNewRecord = useUIStore(s => s.openNewRecord);
  // Signed in, the first page reads the reports, not the entries, invoices and bills: only the sample books need them locally.
  useLedgerCollections(...(isGuest ? ['accounts', 'transactions', 'invoices', 'bills', 'projects'] as const : ['accounts', 'projects'] as const));
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const projects = useLedgerStore(s => s.projects);
  const baseCurrency = useBookCurrency();
  const nodes = useValuesWithProjects(true);
  const dimensions = useMemo(() => reportFilterLabels(Array.isArray(workspace?.dimensions) ? workspace.dimensions : undefined), [workspace?.dimensions]);
  const labelGroups = useMemo(() => dimensions.map(dimension => ({
    id: dimension.id,
    name: dimension.name || dimension.id,
    values: nodes.filter(node => node.dimensionId === dimension.id),
  })).filter(group => group.values.length > 0), [dimensions, nodes]);
  const [pickedLabel, setPickedLabel] = useState('');
  const labelStillThere = !pickedLabel || labelGroups.some(group => group.values.some(value => `${group.id}=${value.id}` === pickedLabel));
  const labelMissing = Boolean(pickedLabel && !labelStillThere);
  const activePickedLabel = labelMissing ? '' : pickedLabel;
  const label = useMemo(() => {
    if (!activePickedLabel) return null;
    const [dimensionId, value] = activePickedLabel.split('=');
    const expression = singleLabelExpression({ dimensionId, value: value ?? '' });
    return expression ? { dimensionId, value: value ?? '', expression: formatLabelExpression(expression) } : null;
  }, [activePickedLabel]);
  const hasProjects = projects.length > 0;
  const fiscalStartMonth = workspace?.fiscalYearStartMonth || 1;
  const today = workspaceToday();
  const [round, setRound] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [busyUndo, setBusyUndo] = useState('');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [whoResult, setWhoResult] = useState<{ key: string; answer?: WhoAnswer; status?: number; failed?: boolean } | null>(null);
  const run = useRef(0);

  const key = `${workspaceId}|${activePickedLabel}|${round}`;
  const currentLoaded = loaded?.key === key ? loaded : null;
  const guestEmptyBooks = isGuest && accounts.length === 0 && transactions.length === 0 && invoices.length === 0 && bills.length === 0 && projects.length === 0;
  // Signed in, whether documents exist comes from the open-document reports themselves; no full collection is read for it.
  const hasInvoices = isGuest ? invoices.length > 0 : currentLoaded?.openInvoices?.metadata?.hasDocuments === true;
  const hasBills = isGuest ? bills.length > 0 : currentLoaded?.openBills?.metadata?.hasDocuments === true;
  const plEmpty = Boolean(currentLoaded?.pl && currentLoaded.pl.rows.length === 0
    && ['incomeTotalCents', 'cogsTotalCents', 'expenseTotalCents', 'netIncomeCents'].every(name => !Number(currentLoaded.pl!.metadata?.[name] ?? 0)));
  const bsEmpty = (currentLoaded?.balanceSheet?.rows ?? []).every(row => !Number(row.cells.balanceCents ?? 0));
  const openEmpty = Boolean(currentLoaded?.openInvoices && currentLoaded.openBills
    && !currentLoaded.errors.openInvoices && !currentLoaded.errors.openBills
    && currentLoaded.openInvoices.metadata?.hasDocuments === false && currentLoaded.openBills.metadata?.hasDocuments === false);
  const emptyBooks = isGuest ? guestEmptyBooks : Boolean(currentLoaded && !currentLoaded.errors.pl && plEmpty && bsEmpty && openEmpty && !hasProjects);
  const loading = !emptyBooks && !currentLoaded;
  const fatal = currentLoaded?.errors.pl || currentLoaded?.errors.plBefore || null;
  const whoKey = `${workspaceId}|${round}`;
  const who = whoResult?.key === whoKey ? whoResult : null;
  const whoLoading = !isGuest && Boolean(workspaceId) && !who;
  const guestHasInvoices = isGuest && invoices.length > 0;
  const guestHasBills = isGuest && bills.length > 0;

  useEffect(() => {
    if (!workspaceId || (isGuest && guestEmptyBooks)) return undefined;
    const mine = ++run.current;
    let live = true;
    const params: Record<string, string> = label ? { labels: label.expression } : {};
    const dates = firstPagePeriods(today, fiscalStartMonth);
    const needBills = isGuest ? guestHasBills : true;
    const needInvoices = isGuest ? guestHasInvoices : true;
    const needCash = isGuest ? (!needBills && !needInvoices) : true;
    const ask = {
      pl: settleReport(reportPath(workspaceId, 'profit-and-loss', { startDate: dates.period.startDate, endDate: dates.period.endDate, ...params })),
      plBefore: settleReport(reportPath(workspaceId, 'profit-and-loss', { startDate: dates.before.startDate, endDate: dates.before.endDate, ...params })),
      overview: settleReport(reportPath(workspaceId, 'books-overview', { asOfDate: today, ...params })),
      openBills: needBills ? settleReport(reportPath(workspaceId, 'open-bills', { asOfDate: today, ...params })) : Promise.resolve(null),
      openInvoices: needInvoices ? settleReport(reportPath(workspaceId, 'open-invoices', { asOfDate: today, ...params })) : Promise.resolve(null),
      balanceSheet: needCash ? settleReport(reportPath(workspaceId, 'balance-sheet', { endDate: today, ...params })) : Promise.resolve(null),
    };
    Promise.all([ask.pl, ask.plBefore, ask.overview, ask.openBills, ask.openInvoices, ask.balanceSheet]).then(([pl, plBefore, overview, openBills, openInvoices, balanceSheet]) => {
      if (!live || mine !== run.current) return;
      const errors: Loaded['errors'] = {};
      const keep = (name: ReportName, answer: Settled | null): FirstPageReportOutput | undefined => {
        if (!answer) return undefined;
        if (answer.ok) return answer.value;
        errors[name] = answer;
        return undefined;
      };
      const data: Loaded = {
        key,
        pl: keep('pl', pl), plBefore: keep('plBefore', plBefore), overview: keep('overview', overview),
        openBills: keep('openBills', openBills), openInvoices: keep('openInvoices', openInvoices),
        balanceSheet: keep('balanceSheet', balanceSheet), errors,
      };
      setLoaded(data);
    }).catch(error => {
      if (!live || mine !== run.current) return;
      setLoaded({ key, errors: { pl: { ok: false, status: error instanceof ServerCommandError ? error.status : 0, message: error instanceof Error ? error.message : String(error) } } });
    });
    return () => { live = false; };
  }, [workspaceId, key, label, today, fiscalStartMonth, isGuest, guestEmptyBooks, guestHasInvoices, guestHasBills]);

  useEffect(() => {
    if (isGuest || !workspaceId) return undefined;
    let live = true;
    const keyFor = `${workspaceId}|${round}`;
    const query = new URLSearchParams({ limit: '5' });
    runCommand<{ data: WhoAnswer }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/who-did-what?${query.toString()}` })
      .then(body => { if (live) setWhoResult({ key: keyFor, answer: body.data }); })
      .catch(error => { if (live) setWhoResult({ key: keyFor, status: error instanceof ServerCommandError ? error.status : 0, failed: true }); });
    return () => { live = false; };
  }, [workspaceId, round, isGuest]);

  const model = useMemo(() => {
    if (emptyBooks) return buildFirstPage({
      today, fiscalStartMonth, currency: baseCurrency, emptyBooks: true, hasInvoices: false, hasBills: false, hasProjects: false,
      profitAndLoss: { rows: [], metadata: {} }, profitAndLossBefore: { rows: [], metadata: {} }, balanceSheet: { rows: [] }, overview: { rows: [] },
      accounts,
    });
    if (!currentLoaded) return null;
    return buildFirstPage({
      today, fiscalStartMonth, currency: baseCurrency, emptyBooks,
      hasInvoices, hasBills, hasProjects,
      profitAndLoss: currentLoaded.pl ?? { rows: [], metadata: {} },
      profitAndLossBefore: currentLoaded.plBefore ?? { rows: [], metadata: {} },
      openInvoices: currentLoaded.openInvoices, openBills: currentLoaded.openBills, balanceSheet: currentLoaded.balanceSheet,
      overview: currentLoaded.overview, accounts,
    });
  }, [emptyBooks, currentLoaded, today, fiscalStartMonth, baseCurrency, hasInvoices, hasBills, hasProjects, accounts]);

  const canUndo = !isGuest && hasRoleAtLeast(role, 'bookkeeper');
  const canCreate = isGuest || role !== 'viewer';
  const canUseSnap = canCreate;
  const hasIncome = accounts.some(account => String(account.type).toLowerCase() === 'income');
  const hasCosts = accounts.some(account => ['expense', 'cost_of_goods', 'cogs'].includes(String(account.type).toLowerCase()));
  const showSale = canCreate && !emptyBooks && (hasInvoices || hasIncome);
  const showBill = canCreate && !emptyBooks && (hasBills || hasCosts);
  const showMoney = canCreate && !emptyBooks;
  const { first, rest } = splitFirstNeed(model?.needs ?? []);
  const shownNeeds = showAll ? rest : rest.slice(0, 5);
  const selectedGroup = labelGroups.find(group => group.values.some(value => `${group.id}=${value.id}` === activePickedLabel));
  const selectedValue = selectedGroup?.values.find(value => `${selectedGroup.id}=${value.id}` === activePickedLabel);
  const scopeName = selectedGroup && selectedValue ? `${selectedValue.description || selectedValue.id} · ${selectedGroup.name}` : t('allBooks');

  const openNeed = (need: FirstPageNeed) => {
    if (need.kind === 'bill' && need.recordId) openRecord({ type: 'bill', id: need.recordId });
    else if (need.kind === 'invoice' && need.recordId) openRecord({ type: 'invoice', id: need.recordId });
    else if (need.kind === 'late-invoices') goToPage({ tab: 'sales' }, { columnId: 'dueDate', direction: 'asc', lateOnly: true });
    else if (need.kind === 'late-bills') goToPage({ tab: 'purchases' }, { columnId: 'dueDate', direction: 'asc', lateOnly: true });
    else if (need.kind === 'bank') goToPage({ tab: 'reconciliation' });
    else if (need.kind === 'month-end') goToPage({ tab: 'month-end-close' });
  };
  const needButton = (need: FirstPageNeed) => (need.kind === 'bill' ? t('openBill') : need.kind === 'invoice' ? t('openInvoice') : need.kind === 'late-invoices' ? t('openLateInvoices') : need.kind === 'late-bills' ? t('openUnpaidBills') : need.kind === 'bank' ? t('openBanking') : t('openMonthEnd'));
  const needHeadline = (need: FirstPageNeed): string => {
    if (need.kind === 'bank') return t('bankLinesTitle', { count: need.count ?? 0 });
    if (need.kind === 'month-end') return t('monthEndTitle', { count: need.count ?? 0 });
    if (need.kind === 'late-invoices') return t('lateInvoices', { count: need.count ?? 0, amount: formatCurrency(need.lateCents ?? need.amountCents ?? 0, baseCurrency) });
    if (need.kind === 'late-bills') return t('lateBills', { count: need.count ?? 0, amount: formatCurrency(need.lateCents ?? need.amountCents ?? 0, baseCurrency) });
    const party = need.party || '';
    const number = need.number || '';
    const kind = need.kind === 'bill' ? t('bill') : t('invoice');
    if (need.kind === 'bill') return t('billNeedsPaying', { party, kind, number });
    return need.daysLate && need.daysLate > 0 ? t('invoiceLate', { party, number }) : t('invoiceDue', { party, number });
  };
  const needLine = (need: FirstPageNeed): string => {
    if (need.kind === 'bank') return t('bankLinesSince');
    if (need.kind === 'month-end') return need.month ? t('monthEndSince', { month: monthTitle(need.month) }) : t('monthEndSinceUnknown');
    if (need.kind === 'late-invoices' || need.kind === 'late-bills') {
      if (!need.dueDate) return '';
      const days = need.daysLate ?? 0;
      return days === 1 ? t('oldestDueOne', { date: formatDate(need.dueDate) }) : t('oldestDue', { date: formatDate(need.dueDate), days });
    }
    const amount = formatCurrency(need.amountCents ?? 0, baseCurrency);
    const due = need.dueDate ? formatDate(need.dueDate) : '';
    if (!due) return amount;
    const days = need.daysLate ?? 0;
    if (days > 0) return days === 1 ? t('wasDueOne', { amount, date: due }) : t('wasDue', { amount, date: due, days });
    return t('dueOn', { amount, date: due });
  };
  const figureLabel = (figure: FirstPageFigure): string => ({
    income: t('figureIncome'), costs: t('figureCosts'), profit: t('figureProfit'),
    openInvoices: t('figureOpenInvoices'), openBills: t('figureOpenBills'), cash: t('figureCash'),
  })[figure.id];
  const changeLine = (figure: FirstPageFigure): string => {
    if (figure.beforeCents === null || figure.changeCents === null) return '';
    const before = figure.beforeCents;
    const change = figure.changeCents;
    if (before === 0) return t('noLastYear');
    if (change === 0) return t('sameAsLastYear');
    const amount = formatCurrency(Math.abs(change), baseCurrency);
    const percent = formatPercent(change, before);
    const args = { amount, percent };
    return change > 0 ? t('upOnLastYear', args) : t('downOnLastYear', args);
  };
  const openFigureLine = (figure: FirstPageFigure): string => {
    if (figure.id !== 'openInvoices' && figure.id !== 'openBills') return '';
    const overdue = figure.lateCents ?? 0;
    if (overdue <= 0) return t('figureNoneLate');
    const count = figure.lateCount ?? 0;
    const amount = formatCurrency(overdue, baseCurrency);
    if (figure.id === 'openInvoices') return count === 1 ? t('figureInvoicesLateOne', { amount }) : t('figureInvoicesLate', { count, amount });
    return count === 1 ? t('figureBillsLateOne', { amount }) : t('figureBillsLate', { count, amount });
  };
  const rateValue = (value: number): string => {
    const fixed = Number(value.toFixed(6));
    const decimals = (String(fixed).split('.')[1] || '').length;
    return fixed.toFixed(Math.min(6, Math.max(2, decimals)));
  };
  const actorName = (whoKey: string): string => {
    const actor = who?.answer?.who.find(item => item.key === whoKey);
    if (!actor) return t('actorUnnamed');
    if (actor.kind === 'flo') return t('actorFlo');
    if (actor.kind === 'self') return t('actorSelf');
    if (actor.kind === 'api') return actor.name ? `${t('actorApi')}: ${actor.name}` : t('actorApi');
    return actor.name || t('actorUnnamed');
  };
  const retry = () => setRound(value => value + 1);
  const undo = async (row: WhoRow) => {
    if (!row.undo || !canUndo || busyUndo) return;
    if (!safeConfirm(t('undoAsk', { what: row.text }))) return;
    setBusyUndo(row.id);
    try {
      await runNamedCommand(row.undo.command, row.undo.input, { workspaceId, operationId: `undo:${row.id}` });
      toast.success(t('undoDone'));
      retry();
    } catch (error) {
      toast.error(t('undoFailed', { reason: commandErrorMessage(error, language) }));
    } finally {
      setBusyUndo('');
    }
  };

  const firstFigureCap = (figure: FirstPageFigure) => figure.beforeCents === null;
  const forbidden = (name: ReportName) => currentLoaded?.errors[name]?.status === 403;
  const partialErrors = Object.entries(currentLoaded?.errors ?? {})
    .filter(([name]) => name !== 'pl' && name !== 'plBefore' && (name !== 'balanceSheet' || (!hasInvoices && !hasBills)))
    .map(([, error]) => error.message);
  const firstActionLabel = first ? needButton(first)
    : emptyBooks ? (canCreate ? t('recordFirstSale') : t('bringInData'))
      : canCreate && hasInvoices ? t('newInvoice')
        : canCreate && hasBills ? t('enterBill')
          : hasProjects ? t('openProjects')
            : canCreate ? t('newJournal') : t('openReports');
  const firstAction = () => {
    if (first) { openNeed(first); return; }
    if (emptyBooks) {
      if (canCreate) { openNewRecord('invoice'); return; }
      goToPage({ tab: 'settings', sub: 'import' }); return;
    }
    if (canCreate && hasInvoices) { openNewRecord('invoice'); return; }
    if (canCreate && hasBills) { openNewRecord('bill'); return; }
    if (hasProjects) { goToPage({ tab: 'projects' }); return; }
    if (canCreate) { openNewRecord('journalEntry'); return; }
    goToPage({ tab: 'reports', sub: 'pnl' });
  };
  const firstHeadline = first ? needHeadline(first)
    : emptyBooks ? t('emptyBooks')
      : t('nothingNeedsYou');
  const firstSub = first ? needLine(first) : emptyBooks ? t('emptyFirstSub') : '';

  return (
    <section aria-label={t('title')} className="space-y-5" data-testid="first-page">
      {loading && <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>}

      {fatal && !loading && (
        <div role="alert" className="rounded-lg border border-[var(--neg)] bg-[var(--panel)] p-3 text-sm">
          <p className="font-semibold">{fatal.status === 403 ? t('notAllowed') : t('loadFailed')}</p>
          <p>{fatal.status === 403 ? t('notAllowedFigures') : fatal.message}</p>
          <button type="button" onClick={retry} className="btn-tonal mt-2 min-h-11 px-4 text-sm">{t('retry')}</button>
        </div>
      )}

      {!loading && !fatal && model && (
        <>
          <section aria-labelledby="first-do-title" className={`rounded-xl border p-4 ${first && (first.daysLate ?? 0) > 0 ? 'border-[var(--warn)] bg-[var(--panel)]' : 'border-[var(--line)] bg-[var(--panel)]'}`} data-testid="first-do">
            <p id="first-do-title" className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('doFirst')}</p>
            <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-lg font-bold"><bdi>{firstHeadline}</bdi></p>
                {firstSub && <p className="text-sm text-[var(--muted)]">{firstSub}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <button type="button" onClick={firstAction} className="btn-primary min-h-11 px-5 text-sm">{firstActionLabel}</button>
                {emptyBooks && canCreate && (
                  <button type="button" onClick={() => goToPage({ tab: 'settings', sub: 'import' })} className="btn-tonal min-h-11 px-4 text-sm">{t('bringInData')}</button>
                )}
              </div>
            </div>
          </section>

          {(model.needs.length > 0 || forbidden('openBills') || forbidden('openInvoices') || partialErrors.length > 0) && (
          <section aria-labelledby="first-needs-title" className="space-y-2" data-testid="first-needs">
            <div>
              <h3 id="first-needs-title" className="text-base font-bold">{t('needsYou')}{rest.length > 0 && <span className="ms-2 rounded-full border border-[var(--line)] px-2 text-xs font-semibold tabular-nums">{rest.length}</span>}</h3>
              <p className="text-sm text-[var(--muted)]">{t('needsSub')}</p>
            </div>
            {rest.length === 0 && <p className="text-sm">{t('nothingElseNeedsYou')}</p>}
            {rest.length > 0 && (
              <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">
                {shownNeeds.map(need => (
                  <li key={need.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-sm">
                      <p className="font-semibold"><bdi>{needHeadline(need)}</bdi></p>
                      {needLine(need) && <p className="text-[var(--muted)]"><bdi>{needLine(need)}</bdi></p>}
                    </div>
                    <button type="button" onClick={() => openNeed(need)} className="btn-tonal min-h-11 shrink-0 px-3 text-sm">{needButton(need)}</button>
                  </li>
                ))}
              </ul>
            )}
            {rest.length > 5 && (
              <button type="button" onClick={() => setShowAll(value => !value)} className="min-h-11 text-sm underline">
                {showAll ? t('showFewer') : t('showAll', { count: rest.length })}
              </button>
            )}
            {(['openBills', 'openInvoices'] as const).map(name => forbidden(name) && (
              <p key={name} role="alert" className="text-sm text-[var(--neg)]">
                {t('notAllowed')}: {name === 'openBills' ? t('notAllowedBills') : t('notAllowedInvoices')}
              </p>
            ))}
            {partialErrors.length > 0 && (
              <p role="alert" className="text-sm text-[var(--neg)]">{t('partialReports', { reason: partialErrors.join('; ') })}</p>
            )}
          </section>
          )}

          {!model.emptyBooks && (
          <section aria-labelledby="first-stand-title" className="space-y-2" data-testid="first-stand">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 id="first-stand-title" className="text-base font-bold">{t('howYouStand')}</h3>
                <p className="text-sm text-[var(--muted)]">
                  <bdi>{t('comparedWith', { period: `${formatDate(model.period.startDate)}–${formatDate(model.period.endDate)}`, year: model.before.endDate.slice(0, 4) })}</bdi>
                  {label && <> · <bdi>{scopeName}</bdi></>}
                </p>
              </div>
              {labelGroups.length > 0 && (
                <label className="text-sm font-semibold">
                  {t('show')}{' '}
                  <select className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" value={activePickedLabel} onChange={event => setPickedLabel(event.target.value)} aria-label={t('show')}>
                    <option value="">{t('allBooks')}</option>
                    {labelGroups.map(group => (
                      <optgroup key={group.id} label={group.name}>
                        {group.values.map(value => (
                          <option key={`${group.id}=${value.id}`} value={`${group.id}=${value.id}`}>{value.description || value.id}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {labelMissing && <p role="status" className="text-sm text-[var(--muted)]">{t('labelGone')}</p>}
                <div className="grid grid-cols-2 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] md:grid-cols-4">
                  {model.figures.map(figure => (
                    <div key={figure.id} className="border-b border-[var(--line)] p-3 md:border-b-0 md:border-e md:last:border-e-0">
                      <p className="text-xs font-semibold text-[var(--muted)]">{figureLabel(figure)}</p>
                      <p className="mt-1 text-xl font-bold tabular-nums"><bdi>{formatCurrency(figure.valueCents, baseCurrency)}</bdi></p>
                      {figure.id === 'openInvoices' || figure.id === 'openBills' ? (
                        <>
                          <p className="text-xs text-[var(--muted)]">
                            {figure.valueCents === 0 ? t('figureCountInvoices', { count: 0 }) : t('figureCountInvoices', { count: figure.count ?? 0 })}
                          </p>
                          <p className={`text-xs ${(figure.lateCents ?? 0) > 0 ? 'font-semibold text-[var(--warn)]' : 'text-[var(--muted)]'}`}>{openFigureLine(figure)}</p>
                        </>
                      ) : firstFigureCap(figure) ? null : (
                        <p className="text-xs text-[var(--muted)]">{changeLine(figure)}</p>
                      )}
                    </div>
                  ))}
                </div>
                {model.rates.length > 0 && (
                  <p role="note" className="text-xs text-[var(--muted)]" data-testid="first-page-rates">
                    {model.rates.map((rate: FirstPageRate) => {
                      const min = rateValue(rate.min);
                      const max = rateValue(rate.max);
                      return min === max
                        ? t('rateUsed', { currency: rate.currency, rate: min, base: baseCurrency })
                        : t('ratesRange', { currency: rate.currency, min, max, base: baseCurrency });
                    }).join(' · ')}
                  </p>
                )}
          </section>
          )}

          <section aria-labelledby="first-quick-title" className="space-y-2" data-testid="first-quick">
            <h3 id="first-quick-title" className="text-base font-bold">{t('quickActions')}</h3>
            {isGuest ? (
              <p className="text-sm text-[var(--muted)]">{t('guestNote')}</p>
            ) : !canCreate ? (
              <p className="text-sm text-[var(--muted)]">{t('viewerNote')}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {showSale && <button type="button" onClick={() => openNewRecord('invoice')} className="btn-tonal min-h-11 px-3 text-sm">{t('recordSale')}</button>}
              {showBill && <button type="button" onClick={() => openNewRecord('bill')} className="btn-tonal min-h-11 px-3 text-sm">{t('enterBill')}</button>}
              {showMoney && <button type="button" onClick={() => setReceiving(true)} className="btn-tonal min-h-11 px-3 text-sm">{t('moneyReceived')}</button>}
              {canUseSnap && <button type="button" onClick={() => setSnapping(true)} className="btn-tonal min-h-11 px-3 text-sm">{t('uploadReceipt')}</button>}
              {hasProjects && <button type="button" onClick={() => goToPage({ tab: 'projects' })} className="btn-tonal min-h-11 px-3 text-sm">{t('openProjects')}</button>}
              {!canCreate && (
                <>
                  <button type="button" onClick={() => goToPage({ tab: 'sales' })} className="btn-tonal min-h-11 px-3 text-sm">{t('openSales')}</button>
                  <button type="button" onClick={() => goToPage({ tab: 'purchases' })} className="btn-tonal min-h-11 px-3 text-sm">{t('openPurchases')}</button>
                  <button type="button" onClick={() => goToPage({ tab: 'reports', sub: 'pnl' })} className="btn-tonal min-h-11 px-3 text-sm">{t('openReports')}</button>
                </>
              )}
            </div>
          </section>

          <section aria-labelledby="first-done-title" className="space-y-2" data-testid="first-done">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 id="first-done-title" className="text-base font-bold">{t('whatWasDone')}</h3>
                <p className="text-sm text-[var(--muted)]">{t('whatWasDoneSub')}</p>
              </div>
              {!isGuest && <button type="button" onClick={() => goToPage({ tab: 'audit-trail' })} className="btn-tonal min-h-11 px-3 text-sm">{t('openWho')}</button>}
            </div>
            {isGuest && <p className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-sm"><span className="font-semibold">{t('notPossible')}: </span>{t('notPossibleHistory')}</p>}
            {!isGuest && !canUndo && <p className="text-sm text-[var(--muted)]">{t('notAllowedUndo')}</p>}
            {!isGuest && whoLoading && <p role="status" className="text-sm text-[var(--muted)]">{t('activityLoading')}</p>}
            {!isGuest && who?.failed && (
              <p role="alert" className="text-sm text-[var(--neg)]">
                {who.status === 403 ? `${t('notAllowed')}: ${t('notAllowedActivity')}` : t('activityFailed')}
              </p>
            )}
            {!isGuest && !whoLoading && who?.answer && who.answer.rows.length === 0 && <p className="text-sm">{t('activityEmpty')}</p>}
            {!isGuest && who?.answer && who.answer.rows.length > 0 && (
              <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">
                {who.answer.rows.slice(0, 5).map(row => (
                  <li key={row.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-sm">
                      <p><bdi className="font-semibold">{actorName(row.who)}</bdi>{' · '}<bdi>{row.text}</bdi></p>
                      <p className="text-xs text-[var(--muted)]">
                        <time dateTime={row.at}>{formatDate(new Date(row.at))}</time>
                        {row.undone && <> · <strong>{t('undoDone')}</strong></>}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {row.record && !row.undone && (
                        <button type="button" aria-label={t('openAria', { what: row.text })} onClick={() => openRecord(row.record!)} className="btn-tonal min-h-11 px-3 text-sm">{t('open')}</button>
                      )}
                      {canUndo && row.undo && !row.undone && (
                        <button type="button" aria-label={t('undoAria', { what: row.text })} disabled={busyUndo === row.id} aria-busy={busyUndo === row.id} onClick={() => void undo(row)} className="btn-tonal min-h-11 px-3 text-sm">{busyUndo === row.id ? <><Loader2 aria-hidden="true" size={14} className="animate-spin" />{t('undoing')}</> : t('undo')}</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <footer data-testid="first-page-footer" data-print-hide className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[var(--line)] pt-3 text-sm text-[var(--muted)]">
            <div className="flex flex-wrap items-center gap-x-4">
              <button type="button" onClick={onBack} aria-label={t('back')} title={t('back')} className="min-h-11 underline">{t('viewsSettings')}</button>
              <button type="button" onClick={() => window.dispatchEvent(new window.Event('ledgerflow:feedback'))} className="min-h-11 underline">{t('newFeedback')}</button>
            </div>
            <button type="button" onClick={retry} className="min-h-11 underline">{t('retry')}</button>
          </footer>
        </>
      )}
      {snapping && <SnapReceiptDialog onClose={() => setSnapping(false)} />}
      {receiving && <ReceivePaymentModal isOpen onClose={() => setReceiving(false)} defaultDirection="received" />}
    </section>
  );
}
