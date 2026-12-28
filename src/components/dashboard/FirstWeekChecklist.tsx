import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle, X } from 'lucide-react';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { anyCollectionCapped } from '../../lib/ledgerCollections';
import { useUIStore } from '../../stores/useUIStore';
import {
  evaluateFirstWeekChecklist,
  clearFirstWeekDismissed,
  loadFirstWeekDismissed,
  loadProfitAndLossVisited,
  loadStartsFresh,
  saveFirstWeekDismissed,
  saveProfitAndLossVisited,
  saveStartsFresh,
} from '../../lib/firstWeekChecklist';
import { forgetSetupAskedFor, SETUP_REOPEN_EVENT, setupAskedFor } from '../../lib/setupReopen';
import { fillOnboarding } from '../../lib/i18n/onboardingTranslations';
import { firstWeekStepText, overviewText } from '../../lib/i18n/overviewTranslations';
import { directionOf, useUiLanguage } from '../../lib/i18n/useUiLanguage';
import ExpandableSection from '../ui/ExpandableSection';
import OpeningBalancesSetup from '../onboarding/OpeningBalancesSetup';
import StartHerePanel from './StartHerePanel';
import { ConnectAiLine } from '../../areas/connect-ai/ui/ConnectAiPrompt';

const CARD = 'min-w-0 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)]';

/**
 * The one setup list of the Overview (EASY-4): what to do first, then the steps, each ticked from what is saved in
 * these books. It took the place of four separate parts. The list of accounts and the opening balances are only for who
 * may set them up; nobody else sees a question they cannot answer. It guides, it is not a bookkeeping control.
 *
 * AI12-N10-01 (#838): the words follow the selected UI language. The count is isolated between the two sentences, so
 * "0 מתוך 5 שלבים הושלמו" keeps its reading order in a right-to-left page.
 */
export default function FirstWeekChecklist({ onVisibilityChange }: { onVisibilityChange?: (visible: boolean) => void } = {}) {
  const language = useUiLanguage();
  const t = (key: Parameters<typeof overviewText>[0]) => overviewText(key, language);
  const userId = useAuthStore(state => state.user?.uid);
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const isGuest = useAuthStore(state => state.isGuest && !state.user);
  const { loading } = useLedgerCollections('accounts', 'customers', 'invoices', 'payments', 'bankLines');
  const accounts = useLedgerStore(state => state.accounts);
  const customers = useLedgerStore(state => state.customers);
  const invoices = useLedgerStore(state => state.invoices);
  const payments = useLedgerStore(state => state.payments);
  const bankLines = useLedgerStore(state => state.bankLines);
  const truncated = useLedgerStore(state => state.truncatedCollections);
  const failed = useDataNeedsStore(state => state.failed);
  const retry = useDataNeedsStore(state => state.retry);
  const goToPage = useUIStore(state => state.goToPage);
  const setTemplateSelectorOpen = useUIStore(state => state.setTemplateSelectorOpen);
  const role = useCurrentRole();
  const openingRecorded = useAuthStore(state => Boolean(state.getCurrentWorkspace()?.openingBalanceDate));
  const noEntries = useLedgerStore(state => state.transactions.length === 0);
  const isNew = noEntries && !invoices.length && !payments.length && !bankLines.length;
  const maySetUp = role === 'owner' || role === 'accountant';
  const [startsFresh, setStartsFresh] = useState(() => loadStartsFresh(userId, workspaceId));
  const [openingOpen, setOpeningOpen] = useState(false);
  // open for new books, one line once there is work in them; from then on as the person left it
  const [opened, setOpened] = useState<boolean | null>(() => setupAskedFor(userId, workspaceId) || null);
  const [dismissed, setDismissed] = useState(() => loadFirstWeekDismissed(userId, workspaceId));
  const [profitAndLossVisited, setProfitAndLossVisited] = useState(() => loadProfitAndLossVisited(userId, workspaceId));
  const [reopened, setReopened] = useState(() => setupAskedFor(userId, workspaceId));
  useEffect(() => {
    const reopen = () => { setReopened(true); clearFirstWeekDismissed(userId, workspaceId); setDismissed(false); setOpened(true); };
    window.addEventListener(SETUP_REOPEN_EVENT, reopen);
    return () => window.removeEventListener(SETUP_REOPEN_EVENT, reopen);
  }, [userId, workspaceId]);

  const steps = useMemo(() => evaluateFirstWeekChecklist({
    workspaceId: workspaceId || '', accounts, customers, invoices, payments, bankLines, profitAndLossVisited,
    ...(maySetUp ? { setup: { openingRecorded, startsFresh } } : {}),
  }), [workspaceId, accounts, customers, invoices, payments, bankLines, profitAndLossVisited, maySetUp, openingRecorded, startsFresh]);
  const shown = useMemo(() => steps.map(step => ({ ...step, ...firstWeekStepText(step, language) })), [steps, language]);
  const failedCollections = (['accounts', 'customers', 'invoices', 'payments', 'bankLines'] as const).filter(key => Boolean(failed[key]));
  const completed = steps.filter(step => step.done).length;
  const visible = !(isGuest || !workspaceId || dismissed)
    && (failedCollections.length > 0 || loading || completed < steps.length || Boolean(reopened));
  useEffect(() => { onVisibilityChange?.(visible); }, [onVisibilityChange, visible]);

  if (isGuest || !workspaceId || dismissed) return null;

  if (failedCollections.length) {
    return (
      <section lang={language} dir={directionOf(language)} aria-labelledby="first-week-heading" className={`${CARD} p-4 sm:p-5`}>
        <h2 id="first-week-heading" className="text-sm font-bold text-[var(--text)]">{t('firstWeek.heading')}</h2>
        <p role="alert" className="mt-2 text-sm text-[var(--muted)]">{t('firstWeek.failed')}</p>
        <button type="button" onClick={() => failedCollections.forEach(key => retry(key))} className="btn-tonal mt-3 min-h-11">{t('firstWeek.retry')}</button>
      </section>
    );
  }
  if (loading) {
    return <section lang={language} dir={directionOf(language)} aria-labelledby="first-week-heading" className={`${CARD} p-4 sm:p-5`}><h2 id="first-week-heading" className="text-sm font-bold text-[var(--text)]">{t('firstWeek.heading')}</h2><p role="status" className="mt-2 text-sm text-[var(--muted)]">{t('firstWeek.loading')}</p></section>;
  }

  if (completed === steps.length && !reopened) return null;

  const openStep = (step: typeof steps[number]) => {
    if (step.id === 'accounts') return setTemplateSelectorOpen(true);
    if (step.id === 'opening') return setOpeningOpen(true);
    if (step.id === 'profit-and-loss') {
      saveProfitAndLossVisited(userId, workspaceId);
      setProfitAndLossVisited(true);
    }
    if (step.page) goToPage(step.page);
  };

  return (
    <section lang={language} dir={directionOf(language)} aria-labelledby="first-week-heading" className={CARD}>
      <h2 id="first-week-heading" className="sr-only">{t('firstWeek.heading')}</h2>
      <StartHerePanel />
      <ExpandableSection open={opened ?? isNew} onOpenChange={setOpened} className="rounded-none border-0 bg-transparent" title={<><span className="group-open:hidden">{fillOnboarding(t('firstWeek.summaryShow'), { done: completed, total: steps.length })}</span><span className="hidden group-open:inline">{fillOnboarding(t('firstWeek.summaryHide'), { done: completed, total: steps.length })}</span></>} bodyClassName="px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div>
              {/* The count is filled into the translated sentence, so it keeps the sentence's own reading order. */}
              <p className="text-xs font-semibold text-[var(--muted)]">{fillOnboarding(
                t('firstWeek.progress'), { done: completed, total: steps.length })}</p>
              <p className="mt-1 text-sm text-[var(--muted)]">{t('firstWeek.intro')}</p>
            </div>
            <button type="button" onClick={() => { saveFirstWeekDismissed(userId, workspaceId); setDismissed(true); setReopened(false); forgetSetupAskedFor(); }} aria-label={t('firstWeek.hide')} title={t('firstWeek.hideTitle')} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--panel)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {anyCollectionCapped(truncated, ['accounts', 'customers', 'invoices', 'payments', 'bankLines']) && <p role="note" className="mt-3 text-xs text-[var(--muted)]">{t('firstWeek.capped')}</p>}
          {openingOpen ? <div className="mt-3"><OpeningBalancesSetup key={workspaceId} onClose={() => setOpeningOpen(false)} /></div> : <ol className="mt-3 divide-y divide-[var(--line)]">
            {shown.map(step => (
              <li key={step.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 items-start gap-3">
                  {step.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--pos)]" aria-label={t('firstWeek.complete')} /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--muted)]" aria-hidden="true" />}
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-[var(--text)]">{step.title}</h3>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">{step.skipped ? t('firstWeek.skipped') : step.description}</p>
                  </div>
                </div>
                {(!step.done || step.skipped) && <div className="flex flex-wrap gap-2">
                  {step.id === 'opening' && !step.done && <button type="button" onClick={() => { saveStartsFresh(userId, workspaceId); setStartsFresh(true); }} className="btn-quiet min-h-11">{t('firstWeek.optional')}</button>}
                  <button type="button" onClick={() => openStep(step)} className="btn-tonal min-h-11">{step.action}</button>
                </div>}
              </li>
            ))}
          </ol>}
          <ConnectAiLine />
          <button type="button" onClick={() => goToPage({ tab: 'help' })} className="btn-quiet mt-2 min-h-11">{t('firstWeek.moreHelp')}</button>
        </div>
      </ExpandableSection>
    </section>
  );
}
