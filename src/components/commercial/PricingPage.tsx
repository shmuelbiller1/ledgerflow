import { useUIStore } from '../../stores/useUIStore';
// Keep trial helpers reachable for the structural module guard.
import { getTrialStatus as _getTrialStatus } from '../../lib/trialManager';
import React, { useState } from 'react';
import { PlanPeriodChoice } from '../../areas/platform/ui/PlanPeriodChoice';
import type { PlanPeriod } from '../../lib/plans';
import { Check, Shield, Zap, Building, Sparkles } from 'lucide-react';
import { PRICING_TIERS } from '../../lib/featureFlags';
import { commercialWords } from '../../locales/areas/commercial';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

export const PricingPage: React.FC = () => {
  const t = useArea(commercialWords);
  const [period, setPeriod] = useState<PlanPeriod>('month');
  return (
    <div className="max-w-7xl mx-auto px-4 py-12">
      <div className="text-center max-w-3xl mx-auto mb-12">
        <div className="inline-flex items-center gap-2 px-3 py-1 bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)] rounded-full text-xs font-semibold uppercase tracking-wider mb-4 border border-[var(--pos)]/30 dark:border-[var(--pos)]/30">
          <Sparkles className="w-3.5 h-3.5" /> {t('pricingPage.commercialPlans')}
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold text-[var(--text)] tracking-tight">
          {t('pricingPage.pricing')}
        </h1>
        <p className="mt-3 text-base sm:text-lg text-[var(--muted)]">
          {t('pricingPage.onePricePerWorkspaceBilled')}
        </p>
        <div className="mt-6"><PlanPeriodChoice value={period} onChange={setPeriod} /></div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {PRICING_TIERS.map((tier) => {
          const price = (period === 'year' ? tier.yearlyPriceUsd : tier.monthlyPriceUsd).toLocaleString('en-US');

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
                  {t('pricingPage.mostPopular')}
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
                  <span className="text-xs text-[var(--muted)] dark:text-[var(--faint)]"> {period === 'year' ? t('planPeriod.perYear') : t('planPeriod.perMonth')}</span>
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
                {t('pricingPage.reviewPlansBilling')}
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-10 max-w-3xl mx-auto text-sm text-slate-600 dark:text-slate-400 space-y-2">
        <p>{fillNodes(t('pricingPage.perWorkspacePerMonthUs'), { prices: <strong className="text-slate-900 dark:text-white">{t('pricingPage.prices')}</strong> })}</p>
        <p>{fillNodes(t('pricingPage.usedWhenFloAnswersQuestions'), { aiCredits: <strong className="text-slate-900 dark:text-white">{t('pricingPage.aiCredits')}</strong> })}</p>
        <p><strong className="text-slate-900 dark:text-white">{t('pricingPage.freePlan')}</strong> {t('pricingPage.helpImproveFloCleanedDiagnostics')}</p>
        <p><strong className="text-slate-900 dark:text-white">{t('pricingPage.privateBeta')}</strong> {t('pricingPage.featuresStillChangingKeepYour')}</p>
      </div>
    </div>
  );
};
