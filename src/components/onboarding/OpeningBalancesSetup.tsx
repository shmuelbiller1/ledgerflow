import { useEffect, useMemo, useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { isOpeningBalanceEquity, openingBalanceAccounts, openingEntry } from '../../lib/openingBalances';
import { formatCurrency, getLocalDateISO, monthBoundsISO, formatDate } from '../../lib/utils';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import { failed, identityScope, ok } from '../../lib/serverAction';
import { BRAND_NAME } from '../../config/brand';
import { runCommand } from '../../lib/runCommand';
import { RowTable } from '../ui/RowTable';
import { onboardingScreensWords } from '../../locales/areas/onboarding-screens';
import { useArea } from '../../locales/useArea';
import { amountStep, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { formatDecimal } from '../../lib/moneyFormat';
import { useUIStore } from '../../stores/useUIStore';

/** Existing opening-entry preview/API, moved out of first-run setup; no posting rules change. */
export default function OpeningBalancesSetup({ onClose }: { onClose: () => void }) {
  const t = useArea(onboardingScreensWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const role = useCurrentRole();
  const accounts = useLedgerStore(s => s.accounts);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const [startDate, setStartDate] = useState(() => monthBoundsISO(getLocalDateISO()).start);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [posted, setPosted] = useState<number | null>(null);
  const eligible = useMemo(() => openingBalanceAccounts(accounts), [accounts]);
  const equity = accounts.find(a => isOpeningBalanceEquity(a) && !a.isArchived);
  const currency = workspace?.currency || openBooksCurrency();
  const balances = eligible.map(a => ({ accountId: a.id, amountCents: TruthEngine.parseAmountToCentsOrZero(amounts[a.id] || '0', currency) }));
  const preview = (() => { try { return equity ? openingEntry(accounts, balances, equity) : null; } catch { return null; } })();
  const money = (cents: number) => formatCurrency(cents, currency);
  if (!workspace || (role !== 'owner' && role !== 'accountant')) return null;
  const recordBalances = async () => {
    if (pending.current) return failed(t('openingBalancesSetup.openingBalancesAlreadyBeingRecorded'));
    pending.current = true;
    const scope = identityScope(() => useAuthStore.getState().user?.uid, () => useAuthStore.getState().currentWorkspaceId);
    const isCurrent = () => live.current && scope.isCurrent();
    setBusy(true);
    try {
      if (!isCurrent()) return failed(t('openingBalancesSetup.workspaceSignedAccountChanged'));
      const result = await runCommand<{ debitsCents?: number }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/opening-balances`,
        method: 'POST',
        body: { date: startDate, balances: balances.filter(b => b.amountCents !== 0) },
      }) ?? {};
      if (!isCurrent()) return failed(t('openingBalancesSetup.workspaceSignedAccountChanged'));
      setPosted(result.debitsCents || 0);
      toast.success(t('openingBalancesSetup.openingBalancesRecorded'));
      const store = useAuthStore.getState();
      store.setWorkspaces(store.workspaces.map(w => w.id === workspace.id ? { ...w, openingBalanceDate: startDate } : w));
      return ok(undefined);
    } catch (err) {
      const described = describeError(err, 'update', uiLanguageNow());
      if (isCurrent()) toast.error(described.title, { description: described.remedy });
      return failed(err);
    } finally { pending.current = false; if (isCurrent()) setBusy(false); }
  };
  const field = 'w-full min-h-11 px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm';
  if (posted !== null) return <section className="space-y-3" aria-label={t('openingBalancesSetup.openingBalancesRecorded')}><p>{t('openingBalancesSetup.openingBalancesRecordedDebitsCredits', { startDate: formatDate(startDate), amount: money(posted) })}</p><button className="btn-tonal min-h-11" onClick={onClose}>{t('openingBalancesSetup.done')}</button></section>;
  return (
          <section className="space-y-4" aria-labelledby="setup-opening">
            <h2 id="setup-opening" className="text-lg font-semibold">{t('openingBalancesSetup.openingBalances')}</h2>
            <p className="text-sm text-[var(--muted)]">
              {t('openingBalancesSetup.whatBusinessHadOwedDay', { product: BRAND_NAME })}
            </p>
            <button type="button" className="btn-tonal min-h-11 px-4 text-sm" onClick={() => { useUIStore.getState().goToPage({ tab: 'settings', sub: 'import' }); onClose(); }} disabled={busy} aria-busy={busy || undefined}>
              {t('openingBalancesSetup.fromOldProgram')}
            {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            <div className="space-y-1">
              <label htmlFor="setup-start" className="micro-label">{t('openingBalancesSetup.startDate')}</label>
              <input id="setup-start" type="date" className={`input-field ${field} sm:w-48`} value={startDate} onChange={e => setStartDate(e.target.value)} />
            </div>
            {!equity ? (
              <p className="text-sm text-[var(--neg)]">{t('openingBalancesSetup.addOpeningBalanceEquityAccount')}</p>
            ) : (
              <RowTable
                rowHeaderColumn={false}
                rowClassName="border-t border-[var(--line)]"
                caption={(<>{t('openingBalancesSetup.openingBalancePerAccount')}</>)}
                rows={eligible}
                rowKey={a => a.id}
                tableClassName="w-full text-sm"
                headRowClassName="text-left text-xs text-[var(--muted)]"
                bodyClassName=""
                columns={[
                  { header: t('openingBalancesSetup.account'), className: "py-1.5", headClassName: "py-1", cell: (a) => <label htmlFor={`ob-${a.id}`}>{a.code ? `${a.code} · ` : ''}{a.name}</label> },
                  { header: (<>{t('openingBalancesSetup.balance', { currency })}</>), align: 'right', className: "py-1.5", headClassName: "py-1", cell: (a) => <input id={`ob-${a.id}`} type="number" step={amountStep(currency)} inputMode="decimal" className={`input-field ${field} w-36 text-right font-mono`}
                          value={amounts[a.id] || ''} placeholder={formatDecimal(0, currency)} onChange={e => setAmounts({ ...amounts, [a.id]: e.target.value })} /> },
                ]}
              />
            )}
            {preview && preview.lines.length > 0 && (
              <p className="text-sm tabular-nums" aria-live="polite">
                {t('openingBalancesSetup.debitsCredits', { amount: money(preview.debitsCents), amount2: money(preview.creditsCents) })}{' '}
                {preview.equityCents !== 0 && <>{t(preview.equityCents > 0 ? 'openingBalancesSetup.goesWhatBusinessWorth' : 'openingBalancesSetup.goesOwesMoreThanHas', { amount: money(Math.abs(preview.equityCents)), name: equity?.name ?? '' })}</>}
              </p>
            )}
            <div className="flex flex-wrap justify-between gap-2">
              <button type="button" className="btn-tonal min-h-11" onClick={onClose} disabled={busy} aria-busy={busy || undefined}>{t('openingBalancesSetup.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              <div className="flex gap-2">
                <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={recordBalances} disabled={busy || !equity || !preview || preview.lines.length === 0} aria-busy={busy || undefined}>
                  {busy ? t('openingBalancesSetup.recording') : t('openingBalancesSetup.recordOpeningBalances')}
                </button>
              </div>
            </div>
          </section>
  );
}
