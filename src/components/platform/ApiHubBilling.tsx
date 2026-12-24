import { CreditCard } from 'lucide-react';
import { inBackground } from '../../lib/inBackground';
import { planFor } from '../../lib/plans';
import { useUIStore } from '../../stores/useUIStore';
import type { useApiHubModel } from './useApiHubModel';

/** What the workspace's plan gives the API, from the server; plans themselves are changed in Settings → Billing. */
export function ApiHubBilling({ model }: { model: ReturnType<typeof useApiHubModel> }) {
  const { billing, billingError, loadBillingStatus, apiLogs } = model;
  const facts = [
    { label: 'Plan', value: billing ? planFor(billing.effectivePlan || billing.plan).name : '—', note: 'The plan these books are on now.' },
    {
      label: 'People',
      value: !billing ? '—' : billing.effectiveBillingBypassed ? 'No limit' : String(billing.effectiveSeatLimit ?? '—'),
      note: 'How many people these books can have.',
    },
    { label: 'Recent API requests', value: String(apiLogs.length), note: 'The requests listed on the Logs tab.' },
  ];
  return (
    <div className="space-y-6">
      {billingError && (
        <div role="alert" className="ledger-card p-4 flex flex-wrap items-center justify-between gap-3 border border-[var(--line)] text-sm text-[var(--text)]">
          <p>The plan could not be loaded: {billingError}</p>
          <button type="button" onClick={() => inBackground(loadBillingStatus())} className="min-h-11 px-4 rounded-full border border-[var(--line)] font-bold text-xs">Load the plan again</button>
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
        <p className="text-sm text-[var(--text)]">Prices, what each plan includes and your usage are in Settings, under Billing.</p>
        <button
          type="button"
          onClick={() => { useUIStore.getState().setActiveSettingsTab('billing'); useUIStore.getState().setActiveTab('settings'); }}
          className="min-h-11 px-4 btn-tonal text-sm font-semibold rounded-xl inline-flex items-center justify-center gap-2 shrink-0"
        >
          <CreditCard aria-hidden="true" size={16} /> Open Billing
        </button>
      </div>
    </div>
  );
}
