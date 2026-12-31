import { runCommand } from '../../lib/runCommand';
import ExpandableSection from '../ui/ExpandableSection';
import React, { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { currentIdentity, useAuthStore } from '../../stores/useAuthStore';
import { identityScope } from '../../lib/serverAction';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatDate, formatCurrency, getLocalDateISO } from '../../lib/utils';
import { CLOSE_ROLES } from '../../lib/periodLock';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { RowTable } from '../ui/RowTable';
import { formatRate } from '../../lib/rateFormat';
import { financeWords } from '../../locales/areas/finance';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { labelName } from '../../lib/dimensionUtils';
import { labelKey } from '../../kernel/templates/TransactionTemplates';

/**
 * The month-end currency revaluation (R-07), shown in the currency tool.
 *
 * Nothing here does arithmetic: the panel asks the server for the plan (`/revaluation/preview`, which
 * posts nothing), shows the same numbers it computed, and runs `period.fxrevaluation` or
 * `period.fxrevaluationundo` only when the person presses the matching button. Undo is offered only while the
 * reversal is still ahead: once it has taken effect the server refuses (AUP-34). That is also why there is
 * no date to choose by default — the plan uses today's rate and the entry reverses the next day, so
 * the documents keep their own rates.
 */

interface Detail {
  id: string; side: 'customer' | 'vendor'; number: string; partyName: string; currency: string;
  openCents: number; bookedRate: number; todayRate: number; bookedBaseCents: number; todayBaseCents: number; deltaCents: number;
}
interface Line { accountId: string; accountName: string; amountCents: number; description: string; dimensions?: Record<string, string> }
interface Skip { id: string; number: string; reason: string }

interface Plan {
  date: string;
  reversalDate: string;
  baseCurrency: string;
  posted: boolean;
  transactionId: string | null;
  summary: string;
  lines: Line[];
  details: Detail[];
  skipped: Skip[];
  unpriced: string[];
  currencies: string[];
  netGainCents: number;
}

function normalizePlan(value: unknown): Plan {
  const data = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    date: typeof data.date === 'string' ? data.date : '',
    reversalDate: typeof data.reversalDate === 'string' ? data.reversalDate : '',
    baseCurrency: typeof data.baseCurrency === 'string' ? data.baseCurrency : 'USD',
    posted: data.posted === true,
    transactionId: typeof data.transactionId === 'string' ? data.transactionId : null,
    summary: typeof data.summary === 'string' ? data.summary : financeWords.t('fxRevaluationPanel.revaluationPreviewReturnedNoDetails'),
    lines: Array.isArray(data.lines) ? data.lines as Line[] : [],
    details: Array.isArray(data.details) ? data.details as Detail[] : [],
    skipped: Array.isArray(data.skipped) ? data.skipped as Skip[] : [],
    unpriced: Array.isArray(data.unpriced) ? data.unpriced.filter((item): item is string => typeof item === 'string') : [],
    currencies: Array.isArray(data.currencies) ? data.currencies.filter((item): item is string => typeof item === 'string') : [],
    netGainCents: typeof data.netGainCents === 'number' ? data.netGainCents : 0,
  };
}

async function ask(path: string, body: Record<string, unknown>, headers?: Record<string, string>): Promise<unknown> {
  return runCommand<Record<string, unknown>>({ path, method: 'POST', body, ...(headers ? { headers } : {}) });
}

function newOperationId(): string {
  return globalThis.crypto.randomUUID();
}

export function FxRevaluationPanel() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const identity = useAuthStore(() => currentIdentity());
  return <ScopedFxRevaluationPanel key={JSON.stringify([identity, workspaceId])} />;
}

function ScopedFxRevaluationPanel() {
  const t = useArea(financeWords);
  const id = useId();
  const mounted = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const base = useBookCurrency();
  const nodes = useLedgerStore(s => s.dimensionNodes);
  // the pair that may close a period is the pair that may post a period entry
  const canRun = CLOSE_ROLES.includes(useCurrentRole());
  const today = getLocalDateISO();
  const [valuationDate, setValuationDate] = useState(today);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [rateCurrencies, setRateCurrencies] = useState<string[]>([]);
  const [manualRates, setManualRates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operationId = useRef<string | null>(null);
  const historical = valuationDate < today;

  const requestRates = (): Record<string, number> => Object.fromEntries(rateCurrencies.flatMap(currency => {
    const text = manualRates[currency]?.trim();
    const rate = text ? Number(text) : Number.NaN;
    return Number.isFinite(rate) && rate > 0 ? [[currency, rate]] : [];
  }));

  const run = async (kind: 'preview' | 'run' | 'undo') => {
    if (busy || inFlight.current) return;
    const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
    if (!scope.uid || !workspaceId || scope.workspaceId !== workspaceId) {
      setError(t('fxRevaluationPanel.signSelectWorkspaceFirst'));
      return;
    }
    const isCurrent = () => mounted.current && scope.isCurrent();
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const date = kind === 'undo' ? plan?.date || valuationDate : valuationDate;
      const rates = kind === 'undo' || !historical ? undefined : requestRates();
      let path: string;
      let body: Record<string, unknown>;
      let headers: Record<string, string> | undefined;
      if (kind === 'preview') {
        path = '/api/v1/transactions/revaluation/preview';
        body = { workspaceId, date, ...(rates ? { rates } : {}) };
      } else {
        operationId.current ||= newOperationId();
        headers = { 'Idempotency-Key': operationId.current };
        path = kind === 'run' ? '/api/v1/commands/period.fxrevaluation' : '/api/v1/commands/period.fxrevaluationundo';
        body = { workspaceId, input: kind === 'run' ? { date, ...(rates ? { rates } : {}) } : { date } };
      }
      const response = await ask(path, body, headers);
      if (!isCurrent()) return;
      if (kind === 'undo') {
        operationId.current = null;
        setPlan(null);
        setRateCurrencies([]);
        setManualRates({});
        toast.success(t('fxRevaluationPanel.revaluationUndone'));
        return;
      }
      const result = kind === 'run' && response && typeof response === 'object'
        ? (response as Record<string, unknown>).data
        : response;
      const data = normalizePlan(result);
      if (kind === 'run') operationId.current = null;
      setPlan(data);
      if (historical) {
        setRateCurrencies(previous => [...new Set([...previous, ...data.currencies, ...data.unpriced])].sort(byCodeUnit));
      } else {
        setRateCurrencies([]);
        setManualRates({});
      }
      if (kind === 'preview' && data.lines.length === 0 && data.unpriced.length === 0) toast.info(data.summary);
      if (kind === 'run') toast.success(data.posted ? t('fxRevaluationPanel.postedReverses', { reversalDate: formatDate(data.reversalDate) }) : data.summary);
    } catch (err) {
      if (isCurrent()) {
        const message = err instanceof Error ? err.message : t('fxRevaluationPanel.revaluationCouldNotBeRun');
        setError(message);
        toast.error(message);
      }
    } finally {
      inFlight.current = false;
      if (isCurrent()) setBusy(false);
    }
  };

  const chooseDate = (value: string) => {
    operationId.current = null;
    setValuationDate(value);
    setPlan(null);
    setRateCurrencies([]);
    setManualRates({});
    setError('');
  };

  const setRate = (currency: string, value: string) => {
    operationId.current = null;
    setManualRates(previous => ({ ...previous, [currency]: value }));
    setPlan(null);
    setError('');
  };

  // the next-day reversal is still ahead: undoing now cannot change any earlier report (AUP-34)
  const undoable = Boolean(plan?.posted && plan.reversalDate && plan.reversalDate > today);
  const money = (cents: number, currency?: string) => formatCurrency(cents, currency || base);
  const nothingToPost = !plan || plan.lines.length === 0 || plan.unpriced.length > 0;

  return (
    <div className="space-y-3 pt-4 border-t border-[var(--line)] mt-6">
      <div>
        <h3 className="text-sm font-semibold text-[var(--text)]">{t('fxRevaluationPanel.revalueOpenForeignInvoicesBills')}</h3>
        <p className="text-xs text-[var(--muted)]">
          {historical ? t('fxRevaluationPanel.enterDaysRateEachOpen', { valuationDate: formatDate(valuationDate) }) : t('fxRevaluationPanel.whatOpenBalancesLookLike', { base })}
        </p>
      </div>

      <div className="space-y-1">
        <label htmlFor={`${id}-date`} className="block text-xs font-semibold text-[var(--text)]">{t('fxRevaluationPanel.dateValueBalances')}</label>
        <input id={`${id}-date`} type="date" value={valuationDate} max={today} aria-describedby={`${id}-date-help`}
          disabled={busy || Boolean(plan?.posted)} onChange={event => chooseDate(event.target.value)}
          className="input-field rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] disabled:opacity-50" />
        <p id={`${id}-date-help`} className="text-xs text-[var(--muted)]">
          {t('fxRevaluationPanel.todayUsesLiveExchangeRate')}
        </p>
      </div>

      {historical && rateCurrencies.length > 0 && (
        <fieldset disabled={busy || Boolean(plan?.posted)} className="space-y-2 rounded-lg border border-[var(--line)] p-3 disabled:opacity-60">
          <legend className="px-1 text-xs font-semibold text-[var(--text)]">{t('fxRevaluationPanel.rates', { valuationDate: formatDate(valuationDate) })}</legend>
          <p className="text-xs text-[var(--muted)]">{t('fxRevaluationPanel.enterBaseCurrencyValueOne', { currency: base })}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {rateCurrencies.map(currency => (
              <div key={currency}>
                <label htmlFor={`${id}-rate-${currency}`} className="mb-1 block text-xs text-[var(--muted)]">{t('fxRevaluationPanel.1', { currency, base, valuationDate: formatDate(valuationDate) })}</label>
                <input id={`${id}-rate-${currency}`} type="number" min="0.00000001" step="any" inputMode="decimal"
                  value={manualRates[currency] || ''} onChange={event => setRate(currency, event.target.value)}
                  className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]" />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {error && <p role="alert" className="text-xs text-[var(--neg)]">{error}</p>}

      {plan && (
        <div className="space-y-2 text-xs">
          <p role="status" className="font-semibold text-[var(--text)]">{plan.summary}</p>
          {plan.unpriced.length > 0 && (
            <p className="text-[var(--neg)]">{t('fxRevaluationPanel.previewIncompleteNoPartialEntry')}</p>
          )}
          {plan.unpriced.length === 0 && plan.details.length > 0 && (
            <div className="overflow-x-auto">
              <RowTable
                rowClassName="border-t border-[var(--line)]"
                caption={(<>{t('fxRevaluationPanel.whatRevaluationMovesDocumentDocument')}</>)}
                rows={plan.details}
                rowKey={d => `${d.side}:${d.id}`}
                tableClassName="w-full border-collapse"
                headRowClassName="text-left text-[var(--muted)]"
                bodyClassName=""
                columns={[
                  { header: t('fxRevaluationPanel.document'), className: "py-1 pr-3 text-left font-normal text-[var(--text)]", headClassName: "py-1 pr-3 font-semibold", cell: (d) => (<>{d.number}<span className="block text-[var(--muted)]">{d.partyName}</span></>) },
                  { header: t('fxRevaluationPanel.open'), className: "py-1 pr-3 text-[var(--text)] whitespace-nowrap", headClassName: "py-1 pr-3 font-semibold", align: 'right', cell: (d) => money(d.openCents, d.currency) },
                  { header: t('fxRevaluationPanel.booked'), align: 'right', className: "py-1 pr-3 text-[var(--muted)] tabular-nums", headClassName: "py-1 pr-3 font-semibold", cell: (d) => formatRate(d.bookedRate) },
                  { header: historical ? t('fxRevaluationPanel.rate', { valuationDate: formatDate(valuationDate) }) : t('fxRevaluationPanel.today'), align: 'right', className: "py-1 pr-3 text-[var(--muted)] tabular-nums", headClassName: "py-1 pr-3 font-semibold", cell: (d) => formatRate(d.todayRate) },
                  { header: (<>{t('fxRevaluationPanel.in', { base })}</>), align: 'right', className: "py-1 pr-3 text-[var(--muted)] tabular-nums whitespace-nowrap", headClassName: "py-1 pr-3 font-semibold", cell: (d) => (<>{money(d.bookedBaseCents)} → {money(d.todayBaseCents)}</>) },
                  { header: t('fxRevaluationPanel.moves'), align: 'right', className: "py-1 font-semibold tabular-nums text-[var(--text)]", headClassName: "py-1 font-semibold", cell: (d) => money(d.deltaCents) },
                ]}
              />
            </div>
          )}
          {plan.unpriced.length === 0 && plan.lines.length > 0 && (
            <ul className="space-y-1">
              {plan.lines.map(l => (
                <li key={`${l.accountId}:${labelKey(l.dimensions)}:${l.description}`} className="flex justify-between gap-3">
                  <span className="text-[var(--text)]">{l.accountName}{Object.entries(l.dimensions ?? {}).map(([label, value]) => <bdi key={label}> · {labelName(nodes, label, value)}</bdi>)}<span className="block text-[var(--muted)]">{l.description}</span></span>
                  <span className="shrink-0 font-semibold tabular-nums text-[var(--text)]">{money(l.amountCents)}</span>
                </li>
              ))}
            </ul>
          )}
          {plan.skipped.length > 0 && (
            <ExpandableSection className="text-[var(--muted)]" title={<>{plan.skipped.length === 1 ? t('fxRevaluationPanel.1DocumentLeftOutWhy') : t('fxRevaluationPanel.documentsLeftOutWhy', { count: plan.skipped.length })}</>}>
              <ul className="mt-1 space-y-1">
                {plan.skipped.map(s => <li key={`${s.id}:${s.reason}`}>{s.number || s.id}: {s.reason}</li>)}
              </ul>
            </ExpandableSection>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => run('preview')}
          className="rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-bold text-[var(--text)] disabled:opacity-50">
          {busy ? t('fxRevaluationPanel.working') : plan ? t('fxRevaluationPanel.checkRatesAgain', { valuationDate: formatDate(valuationDate) }) : t('fxRevaluationPanel.showWhatWouldMove')}
        </button>
        {plan && !plan.posted && (
          <button type="button" disabled={busy || nothingToPost || !canRun} onClick={() => run('run')}
            title={canRun ? t('fxRevaluationPanel.postsEntryOneReversesTomorrow') : t('fxRevaluationPanel.ownersAccountantsPostLedgerEntries')}
            className="rounded-lg bg-[var(--brass)] px-3 py-2 text-xs font-bold text-[var(--on-brass)] disabled:opacity-50">
            {busy ? t('fxRevaluationPanel.working') : t('fxRevaluationPanel.post')}
          </button>
        )}
        {plan?.posted && (
          <button type="button" disabled={busy || !canRun || !undoable} onClick={() => run('undo')}
            title={undoable ? t('fxRevaluationPanel.postsMirrorEntryTodayCancels') : t('fxRevaluationPanel.alreadyReversedItself', { reversalDate: formatDate(plan.reversalDate) })}
            className="rounded-lg border border-[var(--line)] px-3 py-2 text-xs font-bold text-[var(--text)] disabled:opacity-50">
            {busy ? t('fxRevaluationPanel.working') : t('fxRevaluationPanel.undo')}
          </button>
        )}
        {plan?.posted && (
          <div className="text-xs text-[var(--muted)]">
            <p>{fillNodes(t('fxRevaluationPanel.postedEntryReversing'), { date: formatDate(plan.date), transactionId: <code className="font-mono">{String(plan.transactionId || '').slice(0, 8)}</code>, reversalDate: formatDate(plan.reversalDate) })}</p>
            {!undoable && <p>{t('fxRevaluationPanel.alreadyReversedItselfSoThere', { reversalDate: formatDate(plan.reversalDate) })}</p>}
          </div>
        )}
        {!canRun && <p className="text-xs text-[var(--muted)]">{t('fxRevaluationPanel.ownerAccountantCanPostYou')}</p>}
      </div>
    </div>
  );
}

export default FxRevaluationPanel;
