import React, { useState } from 'react';
import { Calculator } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { resolveAccountRole } from '../../lib/accountUtils';
import { Labelled } from '../ui/Labelled';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { percentOf } from '../../lib/percentBar';

interface FinancialCalculatorViewProps {
  type: 'breakeven' | 'compound' | 'rule72' | 'ltv' | 'npv' | 'cac' | 'wacc' | 'roas' | 'caprate' | 'ratios' | 'ebitda';
}

/** How many times `whole` goes into `part`, as "2.50". */
const ratioText = (part: number, whole: number) => (part / whole).toFixed(2);

export default function FinancialCalculatorView({ type }: FinancialCalculatorViewProps) {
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Fixed Operating Costs ($)">
                  <input type="number" value={fixedCosts} onChange={e => setFixedCosts(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Unit Price ($)">
                  <input type="number" value={unitPrice} onChange={e => setUnitPrice(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Variable Cost per Unit ($)">
                  <input type="number" value={unitVarCost} onChange={e => setUnitVarCost(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--panel)] text-[var(--text)] rounded-xl border border-[var(--line)] shadow-lg">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">Required Break-Even Units</span>
                <p className="text-3xl font-black mt-1">{breakEvenUnits.toLocaleString()} Units</p>
                <p className="text-xs text-[var(--muted)] mt-1">Contribution margin per unit: ${cm.toLocaleString()}</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">Break-Even Revenue Volume</span>
                <p className="text-3xl font-black mt-1">${breakEvenRev.toLocaleString()}</p>
                <p className="text-xs text-[var(--muted)] mt-1">Revenue needed to cover fixed and variable expenses</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Principal Amount ($)">
                  <input type="number" value={principal} onChange={e => setPrincipal(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Annual Interest Rate (%)">
                  <input type="number" step="0.1" value={rate} onChange={e => setRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Duration (Years)">
                  <input type="number" value={years} onChange={e => setYears(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">Future Value</span>
                <p className="text-3xl font-black mt-1">${Math.round(futureVal).toLocaleString()}</p>
                <p className="text-xs text-[var(--muted)] mt-1">Total accumulated value after {years} years</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">Compounded Interest Yield</span>
                <p className="text-3xl font-black mt-1">${Math.round(totalInterest).toLocaleString()}</p>
                <p className="text-xs text-[var(--muted)] mt-1">Gain over initial principal</p>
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
              <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Annual Growth / Rate of Return (%)">
                <input type="number" step="0.5" value={rate} onChange={e => setRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
              </Labelled>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">Estimated Years to Double Capital</span>
              <p className="text-4xl font-black mt-2">{yearsToDouble} Years</p>
              <p className="text-xs text-[var(--muted)] mt-2">At a constant return of {rate}%, capital doubles every {yearsToDouble} years.</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Monthly ARPU ($)">
                  <input type="number" value={arpu} onChange={e => setArpu(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Gross Margin (%)">
                  <input type="number" value={marginPct} onChange={e => setMarginPct(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Monthly Churn Rate (%)">
                  <input type="number" step="0.1" value={churn} onChange={e => setChurn(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">Customer Lifetime Value (LTV)</span>
              <p className="text-4xl font-black mt-2">${Math.round(ltvVal).toLocaleString()}</p>
              <p className="text-xs text-[var(--muted)] mt-2">Expected net profit generated per customer relationship</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Total Marketing & Sales Cost ($)">
                  <input type="number" value={mktgCost} onChange={e => setMktgCost(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="New Acquired Customers">
                  <input type="number" value={newCustomers} onChange={e => setNewCustomers(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--neg)]">Customer Acquisition Cost (CAC)</span>
              <p className="text-4xl font-black mt-2">${cacVal.toLocaleString()}</p>
              <p className="text-xs text-[var(--muted)] mt-2">Average cost required to acquire one new customer</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Total Ad Spend ($)">
                  <input type="number" value={adSpend} onChange={e => setAdSpend(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Attributable Ad Revenue ($)">
                  <input type="number" value={adRevenue} onChange={e => setAdRevenue(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">ROAS Multiple</span>
                <p className="text-4xl font-black mt-1">{roasVal}x</p>
                <p className="text-xs text-[var(--muted)] mt-1">For every $1 spent on ads, ${roasVal} revenue is generated</p>
              </div>
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">ROAS Percentage</span>
                <p className="text-4xl font-black mt-1">{roasPct}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">Return on marketing capital efficiency</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Net Operating Income (NOI) ($)">
                  <input type="number" value={noi} onChange={e => setNoi(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Asset Value / Purchase Price ($)">
                  <input type="number" value={propValue} onChange={e => setPropValue(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">Capitalization Rate (Cap Rate)</span>
              <p className="text-4xl font-black mt-2">{capRateVal}%</p>
              <p className="text-xs text-[var(--muted)] mt-2">Unleveraged rate of return generated by the asset</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Cost of Equity (%)">
                  <input type="number" step="0.1" value={costEquity} onChange={e => setCostEquity(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Pre-Tax Cost of Debt (%)">
                  <input type="number" step="0.1" value={costDebt} onChange={e => setCostDebt(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Corporate Tax Rate (%)">
                  <input type="number" value={taxRate} onChange={e => setTaxRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--brass-text)]">Weighted Average Cost of Capital (WACC)</span>
              <p className="text-4xl font-black mt-2">{waccVal}%</p>
              <p className="text-xs text-[var(--muted)] mt-2">Hurdle rate required to generate economic value add (EVA)</p>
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
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Initial Outlay ($)">
                  <input type="number" value={initialInv} onChange={e => setInitialInv(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
              <div className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <Labelled labelClassName="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block mb-1" label="Discount Rate / Hurdle Rate (%)">
                  <input type="number" step="0.5" value={discountRate} onChange={e => setDiscountRate(Number(e.target.value))} className="input-field w-full text-lg font-bold bg-[var(--ink)] border border-[var(--line)] rounded-xl p-2.5 text-[var(--text)]" />
                </Labelled>
              </div>
            </div>

            <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl border border-[var(--line)]">
              <span className="text-xs font-bold uppercase tracking-widest text-[var(--pos)]">Net Present Value (NPV)</span>
              <p className="text-4xl font-black mt-2">${Math.round(npvVal).toLocaleString()}</p>
              <p className="text-xs text-[var(--muted)] mt-2">{npvVal >= 0 ? 'Project creates value above required discount hurdle rate' : 'Project destroys value at current discount rate'}</p>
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
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Current Ratio</span>
                <p className="text-2xl font-black text-[var(--text)] mt-1">{currentRatio}</p>
                <p className="text-xs text-[var(--muted)] mt-1">Total Assets / Total Liabilities</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Gross Margin</span>
                <p className="text-2xl font-black text-[var(--pos)] mt-1">{grossMargin}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">Derived from live ledger entries</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Net Profit Margin</span>
                <p className="text-2xl font-black text-[var(--brass-text)] mt-1">{netMargin}%</p>
                <p className="text-xs text-[var(--muted)] mt-1">Live net profitability yield</p>
              </div>
              <div className="p-5 bg-[var(--surface)] border border-[var(--line)] rounded-2xl">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Estimated EBITDA</span>
                <p className="text-2xl font-black text-[var(--text)] mt-1">${ebitdaVal.toLocaleString()}</p>
                <p className="text-xs text-[var(--muted)] mt-1">Operational earnings indicator</p>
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
            {type.toUpperCase()} Analytical Lens Calculator
          </h2>
          <p className="text-xs text-[var(--muted)] font-mono">
            Interactive financial computation powered by live workspace ledger physics
          </p>
        </div>
      </div>

      {renderCalculatorContent()}
    </div>
  );
}
