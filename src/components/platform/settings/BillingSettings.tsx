import { formatDate } from '../../../lib/utils';
import { commonWords } from '../../../locales/areas/common';

import { planSourceText } from '../../../lib/planSourceText';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import React, { useEffect, useRef, useState } from 'react';
import { PLANS, planFor, planPriceUsd, type PlanPeriod } from '../../../lib/plans';
import { PlanPeriodChoice } from '../../../areas/platform/ui/PlanPeriodChoice';
import { commercialWords } from '../../../locales/areas/commercial';
import { useAuthStore } from '../../../stores/useAuthStore';
import { CreditCard, ChevronRight, CheckCircle2, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { auth } from '../../../firebase';
import { RequireRole } from '../../ui/RequireRole';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import UsagePanel from './UsagePanel';
import SellerBillingPanel from '../SellerBillingPanel';
import { inBackground } from '../../../lib/inBackground';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { serverAnswer } from '../../../locales/serverAnswer';

type BillingStatus = { plan?: string; billingCycle?: string; paymentStatus?: string | null; hasSubscription?: boolean; checkoutReady?: boolean; planEndsAt?: string | null; effectiveTester?: boolean; effectivePlan?: string; planSource?: string; effectiveGrantExpiresAt?: string | null };

export default function BillingSettings() {
  const t = useArea(settingsAccessWords);
  const pricing = useArea(commercialWords);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const isGuest = useAuthStore(state => state.isGuest);
  const workspaces = useAuthStore(state => state.workspaces);
  const currentWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
  // the answer is kept with the company it is about: another company's plan must never show under this one's name
  const [read, setRead] = useState<{ workspaceId: string; status: BillingStatus | null } | null>(null);
  const billingStatus = read && read.workspaceId === currentWorkspace?.id ? read.status : null;
  // until the person picks one: how this company pays now, else by the month
  const [picked, setPicked] = useState<PlanPeriod | null>(null);
  const period: PlanPeriod = picked ?? (billingStatus?.hasSubscription && billingStatus.billingCycle === 'yearly' ? 'year' : 'month');
  const statusFailed = !!read && read.workspaceId === currentWorkspace?.id && !read.status;
  const role = useCurrentRole();
  const canSeeSellerBilling = role === 'owner' || role === 'accountant';
  const [attempt, setAttempt] = useState(0);
  const [verifyingFor, setVerifyingFor] = useState<string | null>(null);
  const [billingBusy, setBillingBusy] = useState(false);
  const billingPending = useRef(false);
  const isVerifying = !!verifyingFor && verifyingFor === currentWorkspace?.id;
  // the payment the person came back from belongs to the company it was started for: it is checked once
  const checkedSession = useRef('');

  useEffect(() => {
    if (!currentWorkspace?.id || !auth.currentUser) return;

    const workspaceId = currentWorkspace.id;
    const isOpen = () => useAuthStore.getState().currentWorkspaceId === workspaceId;
    const fetchStatus = async () => {
      try {
        const data = await runCommand<Record<string, unknown>>({ path: `/api/v1/billing/status?workspaceId=${encodeURIComponent(currentWorkspace.id)}` });
        if (isOpen()) setRead({ workspaceId, status: data as BillingStatus });
      } catch {
        if (isOpen()) setRead({ workspaceId, status: null });
      }
    };
    
    const verifyCheckout = async () => {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const checkoutStatus = params.get('checkout');
        const session_id = params.get('session_id');

        if (checkoutStatus === 'success' && session_id && checkedSession.current !== session_id) {
          checkedSession.current = session_id;
          setVerifyingFor(workspaceId);
          try {
            const data = await runCommand<{ status?: string; message?: string }>({
              path: '/api/v1/billing/verify-session',
              method: 'POST',
              body: { workspaceId: currentWorkspace.id, session_id },
            });
            if (data.status === 'success') {
              toast.success(settingsAccessWords.t('billingSettings.subscriptionPaymentSuccessfullyProcessedThank'));
              await fetchStatus();
            } else {
              toast.error(settingsAccessWords.t('billingSettings.subscriptionCouldNotBeVerified'), { description: serverAnswer(data.message) });
              await fetchStatus();
            }
          } catch (e) {
            toast.error(settingsAccessWords.t('billingSettings.verificationFailed'), { description: (e as Error).message || String(e) });
            // a refused checkout (a second one, refunded) still leaves a plan to show
            await fetchStatus();
          } finally {
            setVerifyingFor(null);
            window.history.replaceState({}, document.title, window.location.pathname);
          }
        } else if (checkoutStatus === 'canceled') {
          toast.info(settingsAccessWords.t('billingSettings.checkoutWasCanceled'));
          window.history.replaceState({}, document.title, window.location.pathname);
          await fetchStatus();
        } else {
          await fetchStatus();
        }
      }
    };

    inBackground(verifyCheckout());
  }, [currentWorkspace?.id, attempt]);

  const handleCheckout = async (plan: string) => {
    if (billingPending.current) return;
    if (isGuest || !auth.currentUser) {
      toast.info(t('billingSettings.signChoosePlan'));
      return;
    }
    if (!currentWorkspace?.id) return;
    billingPending.current = true;
    setBillingBusy(true);
    const toastId = toast.loading(t('billingSettings.openingSecureCheckout'));
    try {
      const data = await runCommand<{ url?: string; message?: string }>({
        path: '/api/v1/billing/checkout',
        method: 'POST',
        body: { workspaceId: currentWorkspace.id, plan, period },
      });
      if (data.url) {
        toast.dismiss(toastId);
        window.location.assign(data.url);
      } else {
        throw new Error(serverAnswer(data.message) || t('billingSettings.failedCreateCheckoutSession'));
      }
    } catch (e) {
      toast.dismiss(toastId);
      toast.error(t('billingSettings.checkoutCouldNotBeOpened'), { description: commandErrorMessage(e, uiLanguageNow()) });
    } finally {
      billingPending.current = false;
      setBillingBusy(false);
    }
  };

  const handleOpenPortal = async () => {
    if (!currentWorkspace?.id || !auth.currentUser || billingPending.current) return;
    billingPending.current = true;
    setBillingBusy(true);
    const toastId = toast.loading(t('billingSettings.openingManageSubscription'));
    try {
      const data = await runCommand<{ url?: string; message?: string }>({
        path: '/api/v1/billing/portal',
        method: 'POST',
        body: { workspaceId: currentWorkspace.id },
      });
      if (data.url) {
        toast.dismiss(toastId);
        window.location.assign(data.url);
      } else {
        throw new Error(serverAnswer(data.message) || t('billingSettings.customerPortalUnavailable'));
      }
    } catch (e) {
      toast.dismiss(toastId);
      toast.error(t('billingSettings.manageSubscriptionCouldNotBe'), { description: commandErrorMessage(e, uiLanguageNow()) });
    } finally {
      billingPending.current = false;
      setBillingBusy(false);
    }
  };

  const activePlan = planFor(billingStatus?.effectivePlan || billingStatus?.plan || currentWorkspace?.plan).id;
  const isPastDue = billingStatus?.paymentStatus === 'past_due' || (currentWorkspace as typeof currentWorkspace & { paymentStatus?: string })?.paymentStatus === 'past_due';

  // #1335 B7: the plan shown is the EFFECTIVE one enforcement applies. The source says where it
  // comes from, so a platform grant or preserved legacy bypass is never mistaken for a paid plan.
  const planSource = billingStatus?.planSource;
  const planSourceLabel = planSource ? planSourceText(planSource) : null;
  // #1335 B7: when the plan comes from a platform grant, show when that grant ends — the same
  // detail the admin grant directory shows, so the customer screen is not left without it
  const grantExpiry = billingStatus?.effectiveGrantExpiresAt;

  // no card payments on this installation yet: say so, and offer no button that can only fail
  const notOpenYet = billingStatus?.checkoutReady === false && !billingStatus.hasSubscription;

  // the one plan table (src/lib/plans.ts), shared with the public pricing page and the checkout
  const plans = PLANS.map(p => ({
    id: p.id, name: p.name, price: `$${planPriceUsd(p, period).toLocaleString('en-US')}`, period: period === 'year' ? pricing('planPeriod.perYear') : t('billingSettings.aMonth'),
    ...(p.recommended ? { badge: t('billingSettings.popular') } : {}),
    desc: p.description, features: p.features,
  }));

  return (
    <div className="space-y-8">
      <UsagePanel />
      {!isGuest && currentWorkspace && canSeeSellerBilling && <SellerBillingPanel />}
      {/* Payment Warning Banner */}
      {isPastDue && (
        <div className="p-4 bg-[var(--warn-soft)] border border-[var(--warn-line)] dark:border-[var(--warn-line)] rounded-2xl flex items-center justify-between text-[var(--warn)] dark:text-[var(--warn)] shadow-sm">
          <div className="flex items-center gap-3">
            <AlertTriangle className="text-[var(--warn)] dark:text-[var(--warn)] shrink-0" size={20} />
            <div>
              <h3 className="font-bold text-sm">{t('billingSettings.paymentPastDue')}</h3>
              <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">{t('billingSettings.yourLastSubscriptionPaymentFailed')}</p>
            </div>
          </div>
          <RequireRole requiredRole="owner" disableOnly tooltip={t('billingSettings.onlyWorkspaceOwnerCanManage')}>
            <button
              type="button"
              onClick={() => void handleOpenPortal()}
              disabled={billingBusy}
              aria-busy={billingBusy || undefined}
              className="px-4 py-2 bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] text-xs font-bold rounded-xl transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              {billingBusy ? t('billingSettings.openingManageSubscription') : t('billingSettings.updatePaymentMethod')}
            {billingBusy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          </RequireRole>
        </div>
      )}

      {billingStatus?.hasSubscription && billingStatus.planEndsAt && (
        <p role="status" className="p-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--text)]">
          {fillNodes(t('billingSettings.yourPlanCancelledEndsUntil'), { name: planFor(activePlan).name, planEndsAt: <bdi>{formatDate(billingStatus.planEndsAt.slice(0, 10))}</bdi> })}
        </p>
      )}

      {/* Main Container */}
      <div className="ledger-card p-6 md:p-10 bg-[var(--panel)] border border-[var(--line)] rounded-3xl shadow-sm">
        <div className="flex flex-col md:flex-row gap-6 md:items-center justify-between mb-8 pb-6 border-b border-[var(--line)]">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-[var(--brass)] text-[var(--on-brass)] rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-600/20">
              <CreditCard size={24} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-[var(--text)] tracking-tight">{t('billingSettings.subscriptionPlanTiers')}</h2>
              <p className="text-xs text-[var(--muted)] font-medium">{t('billingSettings.manageWorkspacePlanCapacityBilling')}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold text-[var(--muted)]">{t('billingSettings.currentPlan')}</span>
            <span className="px-3 py-1 bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--text)] text-xs font-bold rounded-full uppercase tracking-wider">
              {planFor(activePlan).name}
            </span>
            {planSourceLabel && (
              <span className="text-xs text-[var(--muted)] font-medium" title={t('billingSettings.whereWorkspacesPlanComesFrom')}>
                · {planSourceLabel}{billingStatus?.effectiveTester && <> {t('billingSettings.testerAccess')}</>}
                {grantExpiry && <> {fillNodes(t('billingSettings.until'), { grantExpiry: <bdi>{formatDate(grantExpiry.slice(0, 10))}</bdi> })}</>}
              </span>
            )}
            {billingStatus?.hasSubscription && (
              <RequireRole requiredRole="owner" disableOnly tooltip={t('billingSettings.onlyWorkspaceOwnerCanManage')}>
                <button
                  type="button"
                  onClick={() => void handleOpenPortal()}
                  disabled={billingBusy}
                  aria-busy={billingBusy || undefined}
                  className="px-4 py-2 bg-[var(--text)] hover:opacity-90 text-[var(--ink)] text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer shadow-sm disabled:opacity-50"
                >
                  <CheckCircle2 size={14} /> {billingBusy ? t('billingSettings.openingManageSubscription') : t('billingSettings.managePortal')}
                {billingBusy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              </RequireRole>
            )}
          </div>
        </div>

        {statusFailed && (
          <div role="alert" className="mb-6 p-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--text)] flex flex-wrap items-center justify-between gap-3">
            <p>{t('billingSettings.planCouldNotLoadedSo')}</p>
            <button type="button" onClick={() => setAttempt(n => n + 1)} className="btn-tonal font-bold text-xs">{t('billingSettings.loadPlanAgain')}</button>
          </div>
        )}
        {notOpenYet && <p role="status" className="mb-6 p-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--text)]">
          {t('billingSettings.paidPlansNotOpenYet')}
        </p>}
        {billingStatus && <p role="note" className="mb-6 text-sm text-[var(--muted)]">
          {billingStatus.hasSubscription ? t('billingSettings.stripeBillingSeparateFromWorkspace') : t('billingSettings.noStripeSubscriptionRecordedWorkspace')}
        </p>}

        {isVerifying ? (
          <div className="p-12 text-center text-[var(--muted)] font-medium animate-pulse">
            {t('billingSettings.verifyingSecureCheckoutPaymentSession')}
          </div>
        ) : (<>
          <div className="mb-8 space-y-2">
            <PlanPeriodChoice value={period} onChange={setPicked} />
            {billingStatus?.hasSubscription && <p className="text-center text-xs text-[var(--muted)]">{pricing('planPeriod.switchInPortal')}</p>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
            {plans.map(p => {
              const isCurrent = activePlan === p.id;
              return (
                <div
                  key={p.id}
                  className={`relative p-6 rounded-2xl border flex flex-col justify-between transition-all ${
                    isCurrent
                      ? 'border-[var(--brass)] bg-[var(--brass-soft)] shadow-md'
                      : 'border-[var(--line)] bg-[var(--surface)] hover:border-[var(--brass-line)] hover:shadow-sm'
                  }`}
                >
                  {p.badge && !isCurrent && (
                    <div className="absolute -top-3 right-4 bg-[var(--brass)] text-[var(--on-brass)] text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-sm">
                      {p.badge}
                    </div>
                  )}

                  {isCurrent && (
                    <div className="absolute -top-3 right-4 bg-[var(--pos)] text-[var(--on-pos)] text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-sm">
                      {t('billingSettings.active')}
                    </div>
                  )}

                  <div>
                    <h3 className="text-base font-bold text-[var(--text)]">{p.name}</h3>
                    <p className="text-xs text-[var(--muted)] dark:text-[var(--muted)] mt-1 min-h-[32px]">{p.desc}</p>
                    <div className="mt-4 mb-6">
                      <span className="text-3xl font-extrabold text-[var(--text)]">{p.price}</span>
                      <span className="text-xs text-[var(--muted)] dark:text-[var(--muted)] font-medium">{p.period}</span>
                    </div>

                    <ul className="space-y-2.5 text-xs text-[var(--muted)] dark:text-[var(--muted)] mb-6">
                      {p.features.map((f) => (
                        <li key={f} className="flex items-center gap-2">
                          <CheckCircle2 size={14} className="text-[var(--brass-text)] shrink-0" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {isCurrent ? (
                    <button
                      disabled
                      className="w-full py-2.5 bg-[var(--brass-soft)] text-[var(--text)] font-bold text-xs rounded-xl cursor-default"
                    >
                      {t('billingSettings.currentPlan2')}
                    </button>
                  ) : p.id === 'free' ? (
                    <button
                      disabled
                      className="w-full py-2.5 bg-[var(--elevated)] text-[var(--muted)] font-semibold text-xs rounded-xl cursor-not-allowed"
                    >
                      {t('billingSettings.included')}
                    </button>
                  ) : notOpenYet ? (
                    <button
                      disabled
                      className="w-full py-2.5 bg-[var(--elevated)] text-[var(--muted)] font-semibold text-xs rounded-xl cursor-not-allowed"
                    >
                      {t('billingSettings.notOpenYet')}
                    </button>
                  ) : (
                    <RequireRole requiredRole="owner" disableOnly tooltip={t('billingSettings.onlyWorkspaceOwnerCanUpgrade')}>
                      <button
                        type="button"
                        disabled={(!billingStatus && !isGuest) || billingBusy}
                        aria-busy={billingBusy || undefined}
                        onClick={() => void (billingStatus?.hasSubscription ? handleOpenPortal() : handleCheckout(p.id))}
                        className="w-full py-2.5 btn-tonal hover:bg-[var(--brass)] font-bold text-xs rounded-xl transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {billingBusy
                          ? (billingStatus?.hasSubscription ? t('billingSettings.openingManageSubscription') : t('billingSettings.openingSecureCheckout'))
                          : <>{billingStatus?.hasSubscription ? t('billingSettings.changeManageSubscription', { name: p.name }) : t('billingSettings.upgrade', { name: p.name })} <ChevronRight size={14} /></>}
                      {billingBusy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
                    </RequireRole>
                  )}
                </div>
              );
            })}
          </div>
        </>)}
      </div>
    </div>
  );
}
