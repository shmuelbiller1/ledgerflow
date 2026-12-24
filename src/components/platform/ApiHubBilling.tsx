import { CreditCard } from 'lucide-react';
import { inBackground } from '../../lib/inBackground';
import { planFor } from '../../lib/plans';
import { useUIStore } from '../../stores/useUIStore';
import type { useApiHubModel } from './useApiHubModel';
import { apiHubWords } from '../../locales/areas/api-hub';
import { useArea } from '../../locales/useArea';

/** What the workspace's plan gives the API, from the server; plans themselves are changed in Settings → Billing. */
export function ApiHubBilling({ model }: { model: ReturnType<typeof useApiHubModel> }) {
  const t = useArea(apiHubWords);
  const { billing, billingError, loadBillingStatus, apiLogs } = model;
  const facts = [
    { label: t('apiHubBilling.plan'), value: billing ? planFor(billing.effectivePlan || billing.plan).name : '—', note: t('apiHubBilling.planTheseBooksNow') },
    {
      label: t('apiHubBilling.people'),
      value: !billing ? '—' : billing.effectiveBillingBypassed ? t('apiHubBilling.noLimit') : String(billing.effectiveSeatLimit ?? '—'),
      note: t('apiHubBilling.howManyPeopleTheseBooks'),
    },
    { label: t('apiHubBilling.recentApiRequests'), value: String(apiLogs.length), note: t('apiHubBilling.requestsListedLogsTab') },
  ];
  return (
    <div className="space-y-6">
      {billingError && (
        <div role="alert" className="ledger-card p-4 flex flex-wrap items-center justify-between gap-3 border border-[var(--line)] text-sm text-[var(--text)]">
          <p>{t('apiHubBilling.planCouldNotLoaded', { billingError })}</p>
          <button type="button" onClick={() => inBackground(loadBillingStatus())} className="min-h-11 px-4 rounded-full border border-[var(--line)] font-bold text-xs">{t('apiHubBilling.loadPlanAgain')}</button>
        </div>
      )}
      <dl className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {facts.map(fact => (
          <div key={fact.label} className="ledger-card p-6 space-y-2 border border-[var(--line)]">
            <dt className="text-sm font-semibold text-[var(--muted)]">{fact.label}</dt>
            <dd className="text-2xl font-bold text-[var(--text)]">{fact.value}</dd>
            <dd className="text-sm text-[var(--muted)]">{fact.note}</dd>
          </div>
        ))}
      </dl>
      <div className="ledger-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-[var(--line)]">
        <p className="text-sm text-[var(--text)]">{t('apiHubBilling.pricesWhatEachPlanIncludes')}</p>
        <button
          type="button"
          onClick={() => { useUIStore.getState().setActiveSettingsTab('billing'); useUIStore.getState().setActiveTab('settings'); }}
          className="min-h-11 px-4 btn-tonal text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-2 shrink-0"
        >
          <CreditCard aria-hidden="true" size={16} /> {t('apiHubBilling.openBilling')}
        </button>
      </div>
    </div>
  );
}
