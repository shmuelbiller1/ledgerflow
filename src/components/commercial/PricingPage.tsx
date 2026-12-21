import { useUIStore } from '../../stores/useUIStore';
// Keep trial helpers reachable for the structural module guard.
import { getTrialStatus as _getTrialStatus } from '../../lib/trialManager';
import React from 'react';
import { Check, Shield, Zap, Building, Sparkles } from 'lucide-react';
import { PRICING_TIERS } from '../../lib/featureFlags';

export const PricingPage: React.FC = () => {
  return (
    <div className="max-w-7xl mx-auto px-4 py-12">
      <div className="text-center max-w-3xl mx-auto mb-12">
        <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] rounded-full text-xs font-semibold uppercase tracking-wider mb-4 border border-[var(--pos)]/30 dark:border-[var(--pos)]/30">
          <Sparkles className="w-3.5 h-3.5" /> Commercial Plans
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold text-[var(--text)] tracking-tight">
          Pricing
        </h1>
        <p className="mt-3 text-base sm:text-lg text-[var(--muted)]">
          One price per workspace, billed monthly in US dollars. Start free and change plans any time in Settings → Billing &amp; Plan.
        </p>

      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {PRICING_TIERS.map((tier) => {
          const price = tier.monthlyPriceUsd;

          return (
            <div
              key={tier.id}
              className={`relative bg-[var(--panel)] rounded-2xl p-6 border transition-all flex flex-col justify-between ${
                tier.recommended
                  ? 'border-[var(--pos)]/30 shadow-xl ring-2 ring-[var(--pos)]/30/20'
                  : 'border-[var(--line)] shadow-sm hover:shadow-md'
              }`}
            >
              {tier.recommended && (
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-[var(--pos)] text-[var(--on-pos)] text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider">
                  Most Popular
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-xl font-bold text-[var(--text)]">{tier.name}</h2>
                  {tier.id === 'growth' && <Zap className="w-5 h-5 text-[var(--warn)]" />}
                  {tier.id === 'pro' && <Shield className="w-5 h-5 text-[var(--pos)]" />}
                  {tier.id === 'enterprise' && <Building className="w-5 h-5 text-[var(--brass-text)]" />}
                </div>

                <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)] min-h-[36px] mb-6">
                  {tier.description}
                </p>

                <div className="mb-6">
                  <span className="text-4xl font-black text-[var(--text)]">${price}</span>
                  <span className="text-xs text-[var(--muted)] dark:text-[var(--faint)]"> / month</span>
                </div>

                <div className="space-y-2.5 mb-8">
                  {tier.features.map((feat) => (
                    <div key={feat} className="flex items-start gap-2 text-xs text-[var(--text)]">
                      <Check className="w-4 h-4 text-[var(--pos)] shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </div>
                  ))}
                </div>
              </div>

              <button
                type="button" onClick={() => { useUIStore.getState().setActiveSettingsTab('billing'); useUIStore.getState().setActiveTab('settings'); }}
                id={`btn-select-tier-${tier.id}`}
                className={`min-h-11 w-full py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  tier.recommended
                    ? 'bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] shadow-md'
                    : 'bg-[var(--elevated)] hover:bg-[var(--elevated)] dark:hover:bg-[var(--surface)] text-[var(--text)]'
                }`}
              >
                Review plans in billing
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-10 max-w-3xl mx-auto text-sm text-slate-600 dark:text-slate-400 space-y-2">
        <p><strong className="text-slate-900 dark:text-white">Prices</strong> are per workspace, per month, in US dollars. There is no annual plan yet. Payments go through Stripe.</p>
        <p><strong className="text-slate-900 dark:text-white">AI credits</strong> are used when Flo answers questions or reads receipts. Your balance is shown in Billing.</p>
        <p><strong className="text-slate-900 dark:text-white">Free plan:</strong> to help improve Flo, cleaned diagnostics are on by default once that feature launches. Names, amounts and account numbers are removed first, copies are kept for 30 days, and you can turn this off in Settings. Paid plans share diagnostics only when you report a problem.</p>
        <p><strong className="text-slate-900 dark:text-white">Private beta:</strong> features are still changing. Keep your original records and check important figures.</p>
      </div>
    </div>
  );
};
