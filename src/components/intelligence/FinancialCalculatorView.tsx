import React, { useState } from 'react';
import { Calculator } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { resolveAccountRole } from '../../lib/accountUtils';
import { Labelled } from '../ui/Labelled';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useArea } from '../../locales/useArea';
import { percentOf } from '../../lib/percentBar';
import { screenLocale } from '../../lib/monthTitle';

interface FinancialCalculatorViewProps {
  type: 'breakeven' | 'compound' | 'rule72' | 'ltv' | 'npv' | 'cac' | 'wacc' | 'roas' | 'caprate' | 'ratios' | 'ebitda';
}

/** How many times `whole` goes into `part`, as "2.50". */
const ratioText = (part: number, whole: number) => (part / whole).toFixed(2);

export default function FinancialCalculatorView({ type }: FinancialCalculatorViewProps) {
  const words = useArea(intelligenceWords);
  const transactions = useLedgerStore(state => state.transactions || []);
  const rawAccounts = useLedgerStore(state => state.accounts || []);
  const computedAccounts = useLedgerStore(state => state.computedAccounts || []);
  const homeCurrency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  const accounts = computedAccounts.length > 0 ? computedAccounts : rawAccounts;

  // Compute live ledger base figures
  const totalIncome = transactions.filter(isPostable).reduce((sum, t) => {
    let inc = 0;
    t.lines?.forEach(l => {
      const acc = accounts.find(a => a.id === l.accountId);
      const role = resolveAccountRole(acc);
      const amt = lineAmount(l, t, homeCurrency);
      if (role === 'revenue' || acc?.type === 'income' || acc?.type === 'revenue') {
        inc += Math.abs(amt);
      }
    });
    return sum + minorToMajor(inc, homeCurrency);
  }, 0);

  const totalExpense = transactions.filter(isPostable).reduce((sum, t) => {
    let exp = 0;
    t.lines?.forEach(l => {
      const acc = accounts.find(a => a.id === l.accountId);
      const role = resolveAccountRole(acc);
      const amt = lineAmount(l, t, homeCurrency);
      if (role === 'expense' || role === 'cogs' || acc?.type === 'expense' || acc?.type === 'cost_of_goods') {
        exp += Math.abs(amt);
      }
    });
    return sum + minorToMajor(exp, homeCurrency);
  }, 0);
  const totalAssets = accounts.filter(a => a.type === 'asset').reduce((s, a) => s + Math.abs(minorToMajor(a.balanceCents, homeCurrency)), 0);
  const totalLiabilities = accounts.filter(a => a.type === 'liability').reduce((s, a) => s + Math.abs(minorToMajor(a.balanceCents, homeCurrency)), 0);

  // Dynamic state per calculator type
  const [fixedCosts, setFixedCosts] = useState<number>(totalExpense > 0 ? Math.round(totalExpense * 0.4) : 10000);
  const [unitPrice, setUnitPrice] = useState<number>(150);
  const [unitVarCost, setUnitVarCost] = useState<number>(50);

  const [principal, setPrincipal] = useState<number>(totalIncome > 0 ? Math.round(totalIncome) : 25000);
  const [rate, setRate] = useState<number>(7.5);
  const [years, setYears] = useState<number>(5);

  const [arpu, setArpu] = useState<number>(120);
  const [churn, setChurn] = useState<number>(2.5);
  const [marginPct, setMarginPct] = useState<number>(75);

  const [adSpend, setAdSpend] = useState<number>(5000);
  const [adRevenue, setAdRevenue] = useState<number>(22500);

  const [noi, setNoi] = useState<number>(totalIncome > totalExpense ? totalIncome - totalExpense : 45000);
  const [propValue, setPropValue] = useState<number>(650000);

  const [mktgCost, setMktgCost] = useState<number>(15000);
  const [newCustomers, setNewCustomers] = useState<number>(50);

  const [costEquity, setCostEquity] = useState<number>(10);
  const [costDebt, setCostDebt] = useState<number>(5);
  const [equityVal] = useState<number>(500000);
  const [debtVal] = useState<number>(200000);
  const [taxRate, setTaxRate] = useState<number>(21);

  const [initialInv, setInitialInv] = useState<number>(100000);
  const [cashFlow1] = useState<number>(30000);
  const [cashFlow2] = useState<number>(40000);
  const [cashFlow3] = useState<number>(50000);
  const [discountRate, setDiscountRate] = useState<number>(8);

  // Renderer mapping
  const renderCalculatorContent = () => {
    switch (type) {
      case 'breakeven': {
        const cm = unitPrice - unitVarCost;
        const breakEvenUnits = cm > 0 ? Math.ceil(fixedCosts / cm) : 0;
        const breakEvenRev = breakEvenUnits * unitPrice;
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.fixedOperatingCosts')}>
                  <input type="number" value={fixedCosts} onChange={e => setFixedCosts(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.unitPrice')}>
                  <input type="number" value={unitPrice} onChange={e => setUnitPrice(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.variableCostPerUnit')}>
                  <input type="number" value={unitVarCost} onChange={e => setUnitVarCost(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--panel)] text-[var(--text)] rounded-xl border border-[var(--line)] shadow-lg">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.requiredBreakEvenUnits')}</span>
                <p className="text-3xl font-black mt-1">{words('financialCalculatorView.units', { units: breakEvenUnits.toLocaleString(screenLocale()) })}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.contributionMarginPerUnit', { cm: cm.toLocaleString(screenLocale()) })}</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">{words('financialCalculatorView.breakEvenRevenueVolume')}</span>
                <p className="text-3xl font-black mt-1">${breakEvenRev.toLocaleString(screenLocale())}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.revenueNeededCoverFixedVariable')}</p>
              </div>
            </div>
          </div>
        );
      }

      case 'compound': {
        const r = rate / 100;
        const futureVal = principal * Math.pow(1 + r, years);
        const totalInterest = futureVal - principal;
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.principalAmount')}>
                  <input type="number" value={principal} onChange={e => setPrincipal(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.annualInterestRate')}>
                  <input type="number" step="0.1" value={rate} onChange={e => setRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.durationYears')}>
                  <input type="number" value={years} onChange={e => setYears(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">{words('financialCalculatorView.futureValue')}</span>
                <p className="text-3xl font-black mt-1">${Math.round(futureVal).toLocaleString(screenLocale())}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.totalAccumulatedValueAfterYears', { years })}</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.compoundedInterestYield')}</span>
                <p className="text-3xl font-black mt-1">${Math.round(totalInterest).toLocaleString(screenLocale())}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.gainOverInitialPrincipal')}</p>
              </div>
            </div>
          </div>
        );
      }

      case 'rule72': {
        const yearsToDouble = rate > 0 ? (72 / rate).toFixed(1) : '∞';
        return (
          <div className="space-y-6">
            <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl max-w-md">
              <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.annualGrowthRateReturn')}>
                <input type="number" step="0.5" value={rate} onChange={e => setRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
              </Labelled>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.estimatedYearsDoubleCapital')}</span>
              <p className="text-4xl font-black mt-2">{words('financialCalculatorView.years', { years: yearsToDouble })}</p>
              <p className="text-xs text-[var(--muted)] mt-2">{words('financialCalculatorView.constantReturnCapitalDoublesEvery', { rate, yearsToDouble })}</p>
            </div>
          </div>
        );
      }

      case 'ltv': {
        const ltvVal = churn > 0 ? ((arpu * (marginPct / 100)) / (churn / 100)) : 0;
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.monthlyArpu')}>
                  <input type="number" value={arpu} onChange={e => setArpu(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.grossMargin')}>
                  <input type="number" value={marginPct} onChange={e => setMarginPct(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.monthlyChurnRate')}>
                  <input type="number" step="0.1" value={churn} onChange={e => setChurn(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">{words('financialCalculatorView.customerLifetimeValueLtv')}</span>
              <p className="text-4xl font-black mt-2">${Math.round(ltvVal).toLocaleString(screenLocale())}</p>
              <p className="text-xs text-[var(--muted)] mt-2">{words('financialCalculatorView.expectedNetProfitGeneratedPer')}</p>
            </div>
          </div>
        );
      }

      case 'cac': {
        const cacVal = newCustomers > 0 ? Math.round(mktgCost / newCustomers) : 0;
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.totalMarketingSalesCost')}>
                  <input type="number" value={mktgCost} onChange={e => setMktgCost(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.newAcquiredCustomers')}>
                  <input type="number" value={newCustomers} onChange={e => setNewCustomers(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--neg)]">{words('financialCalculatorView.customerAcquisitionCostCac')}</span>
              <p className="text-4xl font-black mt-2">${cacVal.toLocaleString(screenLocale())}</p>
              <p className="text-xs text-[var(--muted)] mt-2">{words('financialCalculatorView.averageCostRequiredAcquireOne')}</p>
            </div>
          </div>
        );
      }

      case 'roas': {
        const roasVal = adSpend > 0 ? ratioText(adRevenue, adSpend) : '0';
        const roasPct = adSpend > 0 ? Math.round(percentOf(adRevenue, adSpend)) : 0;
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.totalAdSpend')}>
                  <input type="number" value={adSpend} onChange={e => setAdSpend(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.attributableAdRevenue')}>
                  <input type="number" value={adRevenue} onChange={e => setAdRevenue(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">{words('financialCalculatorView.roasMultiple')}</span>
                <p className="text-4xl font-black mt-1">{roasVal}x</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.every1SpentAdsRevenue', { roasVal })}</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.roasPercentage')}</span>
                <p className="text-4xl font-black mt-1">{roasPct}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.returnMarketingCapitalEfficiency')}</p>
              </div>
            </div>
          </div>
        );
      }

      case 'caprate': {
        const capRateVal = propValue > 0 ? (percentOf(noi, propValue)).toFixed(2) : '0';
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.netOperatingIncomeNoi')}>
                  <input type="number" value={noi} onChange={e => setNoi(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.assetValuePurchasePrice')}>
                  <input type="number" value={propValue} onChange={e => setPropValue(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.capitalizationRateCapRate')}</span>
              <p className="text-4xl font-black mt-2">{capRateVal}%</p>
              <p className="text-xs text-[var(--muted)] mt-2">{words('financialCalculatorView.unleveragedRateReturnGeneratedAsset')}</p>
            </div>
          </div>
        );
      }

      case 'wacc': {
        const totalV = equityVal + debtVal;
        const eWeight = totalV > 0 ? equityVal / totalV : 0;
        const dWeight = totalV > 0 ? debtVal / totalV : 0;
        // currency-fixed: a yearly rate in percent
        const afterTaxDebtCost = (costDebt / 100) * (1 - taxRate / 100);
        // currency-fixed: rates in percent
        const waccVal = totalV > 0 ? ((eWeight * (costEquity / 100) + dWeight * afterTaxDebtCost) * 100).toFixed(2) : '0';

        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.costEquity')}>
                  <input type="number" step="0.1" value={costEquity} onChange={e => setCostEquity(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.preTaxCostDebt')}>
                  <input type="number" step="0.1" value={costDebt} onChange={e => setCostDebt(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.corporateTaxRate')}>
                  <input type="number" value={taxRate} onChange={e => setTaxRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">{words('financialCalculatorView.weightedAverageCostCapitalWacc')}</span>
              <p className="text-4xl font-black mt-2">{waccVal}%</p>
              <p className="text-xs text-[var(--muted)] mt-2">{words('financialCalculatorView.hurdleRateRequiredGenerateEconomic')}</p>
            </div>
          </div>
        );
      }

      case 'npv': {
        const r = discountRate / 100;
        const npvVal = -initialInv + (cashFlow1 / Math.pow(1 + r, 1)) + (cashFlow2 / Math.pow(1 + r, 2)) + (cashFlow3 / Math.pow(1 + r, 3));
        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.initialOutlay')}>
                  <input type="number" value={initialInv} onChange={e => setInitialInv(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label={words('financialCalculatorView.discountRateHurdleRate')}>
                  <input type="number" step="0.5" value={discountRate} onChange={e => setDiscountRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">{words('financialCalculatorView.netPresentValueNpv')}</span>
              <p className="text-4xl font-black mt-2">${Math.round(npvVal).toLocaleString(screenLocale())}</p>
              <p className="text-xs text-[var(--muted)] mt-2">{npvVal >= 0 ? words('financialCalculatorView.projectCreatesValueAboveRequired') : words('financialCalculatorView.projectDestroysValueCurrentDiscount')}</p>
            </div>
          </div>
        );
      }

      case 'ratios':
      case 'ebitda':
      default: {
        const currentRatio = totalLiabilities > 0 ? ratioText(totalAssets, totalLiabilities) : 'N/A';
        const grossMargin = totalIncome > 0 ? (percentOf(totalIncome - totalExpense * 0.3, totalIncome)).toFixed(1) : '0';
        const netMargin = totalIncome > 0 ? (percentOf(totalIncome - totalExpense, totalIncome)).toFixed(1) : '0';
        const ebitdaVal = Math.round(totalIncome - totalExpense * 0.85);

        return (
          <div className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('financialCalculatorView.currentRatio')}</span>
                <p className="text-2xl font-black text-[var(--text)] mt-1">{currentRatio}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.totalAssetsTotalLiabilities')}</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('financialCalculatorView.grossMargin2')}</span>
                <p className="text-2xl font-black text-[var(--pos)] mt-1">{grossMargin}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.derivedFromLiveLedgerEntries')}</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('financialCalculatorView.netProfitMargin')}</span>
                <p className="text-2xl font-black text-[var(--brass-text)] mt-1">{netMargin}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.liveNetProfitabilityYield')}</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('financialCalculatorView.estimatedEbitda')}</span>
                <p className="text-2xl font-black text-[var(--text)] mt-1">${ebitdaVal.toLocaleString(screenLocale())}</p>
                <p className="text-xs text-[var(--muted)] mt-1">{words('financialCalculatorView.operationalEarningsIndicator')}</p>
              </div>
            </div>
          </div>
        );
      }
    }
  };

  return (
    <div className="p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)]/80 rounded-xl shadow-sm space-y-6">
      <div className="flex items-center gap-3 border-b border-[var(--line)] pb-5">
        <div className="w-10 h-10 bg-[var(--brass)] text-[var(--ink)] rounded-xl flex items-center justify-center font-bold">
          <Calculator size={20} />
        </div>
        <div>
          <h2 className="text-lg font-bold text-[var(--text)] uppercase tracking-tight">
            {words('financialCalculatorView.analyticalLensCalculator', { type: type.toUpperCase() })}
          </h2>
          <p className="text-xs text-[var(--muted)] font-mono">
            {words('financialCalculatorView.interactiveFinancialComputationPoweredLive')}
          </p>
        </div>
      </div>

      {renderCalculatorContent()}
    </div>
  );
}
