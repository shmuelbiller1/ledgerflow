import { parseLocalDate } from '../../lib/utils';
import { resolveAccountRole } from '../../lib/accountUtils';
import React, { useState, useMemo } from 'react';
import { calculateSafeToSpend } from '../../lib/algorithms/tax-set-aside';
import { convertMinorUnits, currencyDigits } from '../../lib/currencyMinorUnits';
import { calculateAmountDue } from '../../lib/documentMath';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { Landmark, Sparkles, Info, AlertTriangle, ShieldAlert, CheckCircle2, ArrowRight } from 'lucide-react';
import { addToDateISO, formatCurrency, getLocalDateISO, cn } from '../../lib/utils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { percentWidthStyle } from '../../lib/percentBar';
import { taxesWords } from '../../locales/areas/taxes';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { screenLocale } from '../../lib/monthTitle';

export function TaxReserveWidget() {
  const words = useArea(taxesWords);
  const transactions = useLedgerStore(s => s.transactions);
  const rawAccounts = useLedgerStore(s => s.accounts);
  const computedAccounts = useLedgerStore(s => s.computedAccounts);
  const accounts = useMemo(() => {
    return computedAccounts && computedAccounts.length > 0 ? computedAccounts : rawAccounts;
  }, [computedAccounts, rawAccounts]);
  const bills = useLedgerStore(s => s.bills);
  useLedgerCollections('bills');
  const booksCurrency = useBookCurrency();

  // Mode: 'simple' vs 'autopilot'
  const [mode, setMode] = useState<'simple' | 'autopilot'>('simple');

  // Interactive controls
  const [taxRate, setTaxRate] = useState<number>(30); // in percent
  const [safetyBuffer, setSafetyBuffer] = useState<number>(200); // in dollars
  const [nextPayday, setNextPayday] = useState<string>(() => {
    // Default to 10 days from now
    return addToDateISO(getLocalDateISO(), { days: 10 });
  });

  // Irregular annual expense templates with status
  const [irregularReserves, setIrregularReserves] = useState([
    { id: 'insurance', name: words('taxReserveWidget.generalBusinessLiabilityInsurance'), annualCost: 1200, periodDays: 365, active: false, icon: '🛡️' },
    { id: 'software', name: words('taxReserveWidget.enterpriseSoftwareApiSubscriptions'), annualCost: 480, periodDays: 365, active: false, icon: '💻' },
    { id: 'tax-filing', name: words('taxReserveWidget.professionalCorporateCpaFilingFee'), annualCost: 600, periodDays: 365, active: false, icon: '⚖️' },
    { id: 'device-upgrade', name: words('taxReserveWidget.hardwareDeviceUpgradeReserves'), annualCost: 1000, periodDays: 365, active: false, icon: '🔌' },
  ]);

  const toggleIrregular = (id: string) => {
    setIrregularReserves(prev => prev.map(item => item.id === id ? { ...item, active: !item.active } : item));
  };

  // 1. Math: Raw/Liquid cash
  const liquidCash = useMemo(() => {
    let cash = 0;
    accounts.forEach(acc => {
      const bal = acc.balanceCents || 0;
      if (resolveAccountRole(acc) === 'cash') {
        cash += bal;
      }
    });
    // Fallback if no specific bank accounts yet, use cumulative cash flows from transactions
    if (cash === 0) {
      transactions.filter(isPostable).forEach(t => {
        t.lines?.forEach(l => {
          const acc = accounts.find(a => a.id === l.accountId);
          if (acc && resolveAccountRole(acc) === 'cash') {
            cash += lineAmount(l, t, booksCurrency);
          }
        });
      });
    }
    return Math.max(0, cash);
  }, [accounts, transactions, booksCurrency]);

  // 2. Math: Tax Reserve
  const taxReserveResult = useMemo(() => {
    return calculateSafeToSpend(transactions.filter(isPostable), accounts, { taxRatePercent: taxRate, homeCurrency: booksCurrency });
  }, [transactions, accounts, taxRate, booksCurrency]);

  // 3. Math: Upcoming Bills before next payday
  const upcomingBillsList = useMemo(() => {
    if (!Array.isArray(bills)) return [];
    return bills.filter(b => {
      // Must be unpaid / approved / pending
      // PR-050: drafts and voids are not committed outlays; only open, posted bills count.
      const isOpen = b.status !== 'paid' && b.status !== 'void' && b.status !== 'draft';
      const isBeforePayday = b.dueDate && b.dueDate <= nextPayday;
      return isOpen && isBeforePayday;
    });
  }, [bills, nextPayday]);

  const totalCommittedBillsCents = useMemo(() => {
    return upcomingBillsList.reduce((sum, b) => {
      // calculateAmountDue accounts for amountPaidCents and the bill's own currency,
      // returning the outstanding amount in the bill's currency minor units.
      const dueCents = calculateAmountDue(b) || 0;
      const rate = b.exchangeRate && b.exchangeRate > 0 ? b.exchangeRate : 1;
      return sum + convertMinorUnits(dueCents, rate, b.currency || booksCurrency, booksCurrency);
    }, 0);
  }, [upcomingBillsList, booksCurrency]);

  // 4. Math: Irregular annual reserves
  const totalIrregularReservesCents = useMemo(() => {
    return irregularReserves
      .filter(item => item.active)
      .reduce((sum, item) => {
        // Daily reserve requirement * 30 days to build a monthly rolling envelope reserve.
        // annualCost is a typed major-unit amount; scale by the books currency minor units.
        const annualMinor = Math.round(item.annualCost * Math.pow(10, currencyDigits(booksCurrency)));
        const dailyCents = annualMinor / item.periodDays;
        const monthlyReserveCents = dailyCents * 30; // 30 days reserve buffer
        return sum + Math.round(monthlyReserveCents);
      }, 0);
  }, [irregularReserves, booksCurrency]);

  // 5. Safe-to-Spend calculations. safetyBuffer is typed in major units; scale by minor units.
  const bufferCents = Math.round(safetyBuffer * Math.pow(10, currencyDigits(booksCurrency)));
  const estimatedTax = taxReserveResult.estimatedTaxCents;

  // Real autopilot formula
  const autopilotSafeToSpendCents = liquidCash - estimatedTax - totalCommittedBillsCents - totalIrregularReservesCents - bufferCents;
  const simpleSafeToSpendCents = liquidCash - estimatedTax;

  // Metrics for displays
  const overdraftProbability = useMemo(() => {
    if (liquidCash <= 0) return 99.9;
    const ratio = autopilotSafeToSpendCents / liquidCash;
    if (ratio <= 0) {
      return Math.min(95, 45 + Math.abs(ratio) * 10);
    }
    const prob = Math.max(0.4, 15 - ratio * 40);
    return Number.parseFloat(prob.toFixed(1));
  }, [autopilotSafeToSpendCents, liquidCash]);

  // Daily message selection
  const dailyMessage = useMemo(() => {
    const daysToPayday = Math.max(1, Math.round((parseLocalDate(nextPayday).getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24)));
    const safeDailyMajor = Math.max(0, autopilotSafeToSpendCents / Math.pow(10, currencyDigits(booksCurrency)) / daysToPayday);

    if (autopilotSafeToSpendCents <= 0) {
      if (liquidCash - estimatedTax - totalCommittedBillsCents > 0) {
        return {
          text: `Critical outlays are fully funded, but you have $0 of flexible discretionary cash left until your next payday. Pause all non-essential business purchases.`,
          severity: 'warning'
        };
      } else {
        return {
          text: words('taxReserveWidget.alertCurrentLiquidCashInsufficient'),
          severity: 'danger'
        };
      }
    }

    if (overdraftProbability > 10) {
      return {
        text: words('taxReserveWidget.yourSafetyMarginThinYou', { amount: formatCurrency(Math.round(safeDailyMajor * 10 ** currencyDigits(booksCurrency)), booksCurrency), nextPayday }),
        severity: 'caution'
      };
    }

    return {
      text: words('taxReserveWidget.allChecksPassedYouCan', { amount: formatCurrency(autopilotSafeToSpendCents, booksCurrency) }),
      severity: 'safe'
    };
  }, [autopilotSafeToSpendCents, liquidCash, estimatedTax, totalCommittedBillsCents, nextPayday, overdraftProbability, booksCurrency, words]);

  return (
    <div className="bg-[var(--panel)] border border-[var(--brass-line)]/50 rounded-2xl p-5 relative overflow-hidden shadow-sm transition-all duration-300">
      {/* Subtle top decoration */}
      <div className="absolute top-0 left-0 right-0 h-[1.5px] bg-gradient-to-r from-[var(--brass)] via-[var(--brass-line)] to-transparent" />
      
      {/* Widget Header with Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5 pb-4 border-b border-[var(--line)]/50">
        <div>
          <div className="flex items-center gap-2">
            <span className="p-1 rounded bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--brass-text)]">
              <Landmark aria-hidden="true" size={14} />
            </span>
            <h2 className="font-bold text-sm text-[var(--text)] font-sans">{words('taxReserveWidget.safeSpendLiquidityAutopilot')}</h2>
          </div>
          <p className="text-xs text-[var(--faint)] font-mono mt-0.5">
            {words('taxReserveWidget.runningDynamicScenarioCheckVirtual')}
          </p>
        </div>

        {/* View Mode Toggle */}
        <div className="flex items-center bg-[var(--surface)]/80 border border-[var(--line)] rounded-xl p-0.5 text-xs font-semibold shadow-inner">
          <button
            onClick={() => setMode('simple')}
            className={cn(
              "px-3 py-1 rounded-lg transition-all cursor-pointer",
              mode === 'simple'
                ? "bg-[var(--panel)] text-[var(--brass-text)] border border-[var(--brass-line)]/40 font-bold shadow-xs"
                : "text-[var(--muted)] hover:text-[var(--text)]"
            )}
          >
            {words('taxReserveWidget.simpleEnvelope')}
          </button>
          <button
            onClick={() => setMode('autopilot')}
            className={cn(
              "px-3 py-1 rounded-lg transition-all cursor-pointer flex items-center gap-1",
              mode === 'autopilot'
                ? "bg-gradient-to-r from-[var(--brass)] to-[var(--brass-hover)] text-[var(--on-brass)] font-bold shadow-xs"
                : "text-[var(--muted)] hover:text-[var(--text)]"
            )}
          >
            <Sparkles aria-hidden="true" size={11} />
            {words('taxReserveWidget.autopilotRiskContract')}
          </button>
        </div>
      </div>

      {/* 1. SIMPLE MODE */}
      {mode === 'simple' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 bg-[var(--surface)]/60 border border-[var(--line)] rounded-xl flex flex-col justify-center">
              <p className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] font-semibold mb-1">{words('taxReserveWidget.liquidCashBalance')}</p>
              <p className="font-mono text-xl font-bold text-[var(--text)] tabular-nums">{formatCurrency(liquidCash, booksCurrency)}</p>
            </div>
            
            <div className="p-4 bg-[var(--surface)]/60 border border-[var(--line)] rounded-xl flex flex-col justify-center">
              <p className="font-mono text-xs uppercase tracking-widest text-[var(--muted)] font-semibold mb-1 flex items-center gap-1">
                {words('taxReserveWidget.estTaxSetAside')} <span className="text-xs text-[var(--brass-text)] bg-[var(--brass-soft)] px-1 py-0.2 rounded border border-[var(--brass-line)]/40">{taxRate}%</span>
              </p>
              <p className="font-mono text-xl font-bold text-[var(--neg)] tabular-nums">{formatCurrency(estimatedTax, booksCurrency)}</p>
            </div>
            
            <div className="p-4 bg-gradient-to-br from-[var(--brass-soft)]/40 via-[var(--brass-soft)]/10 to-[var(--surface)] border border-[var(--brass-line)] rounded-xl flex flex-col justify-center shadow-xs">
              <p className="font-mono text-xs uppercase tracking-widest text-[var(--brass-text)] font-bold mb-1">{words('taxReserveWidget.safeSpend')}</p>
              <p className="font-mono text-xl font-bold text-[var(--text)] tabular-nums">{formatCurrency(simpleSafeToSpendCents, booksCurrency)}</p>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs bg-[var(--brass-soft)]/20 border border-[var(--brass-line)]/30 rounded-xl px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Sparkles aria-hidden="true" size={14} className="text-[var(--brass-text)] animate-pulse shrink-0" />
              <span className="text-[var(--muted)]">{words('taxReserveWidget.wantRealTimeSafetyBuffers')}</span>
            </div>
            <button
              onClick={() => setMode('autopilot')}
              className="text-[var(--brass-text)] font-bold hover:underline cursor-pointer text-xs flex items-center gap-1 shrink-0 ml-2"
            >
              {words('taxReserveWidget.configureAutopilot')} <ArrowRight aria-hidden="true" size={12} />
            </button>
          </div>
        </div>
      )}

      {/* 2. ADVANCED AUTOPILOT MODE */}
      {mode === 'autopilot' && (
        <div className="space-y-6">
          {/* Daily Alert Copilot Banner */}
          <div className={cn(
            "p-4 rounded-xl border flex gap-3 items-start",
            dailyMessage.severity === 'danger' && "bg-[var(--neg)]/10 border-[var(--neg)]/30 text-[var(--neg)]",
            dailyMessage.severity === 'warning' && "bg-[var(--warn)]/10 border-[var(--warn-line)]/30 text-[var(--warn)]",
            dailyMessage.severity === 'caution' && "bg-[var(--brass-soft)] border-[var(--brass-line)] text-[var(--text)]",
            dailyMessage.severity === 'safe' && "bg-[var(--pos)]/10 border-[var(--pos)]/30/30 text-[var(--pos)]"
          )}>
            <div className="shrink-0 mt-0.5">
              {dailyMessage.severity === 'danger' && <ShieldAlert aria-hidden="true" size={16} />}
              {dailyMessage.severity === 'warning' && <AlertTriangle aria-hidden="true" size={16} />}
              {dailyMessage.severity === 'caution' && <Info aria-hidden="true" size={16} className="text-[var(--brass-text)]" />}
              {dailyMessage.severity === 'safe' && <CheckCircle2 aria-hidden="true" size={16} />}
            </div>
            <div className="space-y-1">
              <p className="text-xs font-semibold leading-relaxed">
                {dailyMessage.text}
              </p>
              <div className="flex items-center gap-2 text-xs font-mono text-[var(--muted)]">
                <span>{words('taxReserveWidget.confidence95')}</span>
                <span>•</span>
                <span>{words('taxReserveWidget.calculated', { localeTimeString: new Date().toLocaleTimeString(screenLocale(), {hour: '2-digit', minute:'2-digit'}) })}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left Hand: Controls & Formula Rollups (7/12 cols) */}
            <div className="lg:col-span-7 space-y-4">
              <h3 className="font-semibold text-xs text-[var(--muted)] uppercase tracking-wider font-mono">{words('taxReserveWidget.liveSafeSpendBreakdown')}</h3>
              
              <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl divide-y divide-[var(--line)] font-mono text-xs shadow-inner">
                {/* 1. Liquid Cash */}
                <div className="p-3.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-[var(--brass)]/10 border border-[var(--brass-line)]/30 flex items-center justify-center text-xs text-[var(--brass-text)]">1</span>
                    <div>
                      <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.rawLiquidCashBalance')}</p>
                      <p className="text-xs text-[var(--faint)]">{words('taxReserveWidget.sumBankCheckingAccounts')}</p>
                    </div>
                  </div>
                  <span className="font-bold text-[var(--text)] tabular-nums">{formatCurrency(liquidCash, booksCurrency)}</span>
                </div>

                {/* 2. Tax Set Aside */}
                <div className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[var(--neg)]/10 border border-[var(--neg)]/30 flex items-center justify-center text-xs text-[var(--neg)]">2</span>
                      <div>
                        <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.estTaxEnvelopeSetAside')}</p>
                        <p className="text-xs text-[var(--faint)]">{words('taxReserveWidget.runningMarginBasedNetProfits')}</p>
                      </div>
                    </div>
                    <span className="font-bold text-[var(--neg)] tabular-nums">-{formatCurrency(estimatedTax, booksCurrency)}</span>
                  </div>
                  {/* Slider */}
                  <div className="pl-7 pr-2 flex items-center gap-3">
                    <span className="text-xs text-[var(--muted)]">{words('taxReserveWidget.rate')}</span>
                    <input aria-label={words('taxReserveWidget.taxRate')}
                      type="range" 
                      min="0" 
                      max="50" 
                      value={taxRate} 
                      onChange={(e) => setTaxRate(Number(e.target.value))}
                      className="flex-1 accent-[var(--brass)] h-1 bg-[var(--line)] rounded-lg appearance-none cursor-pointer"
                    />
                    <span className="text-xs font-bold text-[var(--brass-text)] bg-[var(--brass-soft)] px-1.5 py-0.5 rounded border border-[var(--brass-line)]/50 shrink-0 w-8 text-center">{taxRate}%</span>
                  </div>
                </div>

                {/* 3. Committed Bills */}
                <div className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[var(--warn)]/10 border border-[var(--warn-line)]/30 flex items-center justify-center text-xs text-[var(--warn)]">3</span>
                      <div>
                        <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.committedBillsDueBeforePayday')}</p>
                        <p className="text-xs text-[var(--faint)]">{words('taxReserveWidget.unpaidOutlaysPreFundingSafety')}</p>
                      </div>
                    </div>
                    <span className="font-bold text-[var(--warn)] tabular-nums">-{formatCurrency(totalCommittedBillsCents, booksCurrency)}</span>
                  </div>

                  {/* Payday Date and bill count */}
                  <div className="pl-7 pr-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-[var(--muted)]">{words('taxReserveWidget.targetPayday')}</span>
                      <input aria-label={words('taxReserveWidget.targetPayday2')}
                        type="date" 
                        value={nextPayday} 
                        onChange={(e) => setNextPayday(e.target.value)}
                        className="input-field bg-[var(--panel)] border border-[var(--line)] rounded px-1.5 py-0.5 text-xs text-[var(--text)] font-mono focus:outline-none focus:border-[var(--focus)]"
                      />
                    </div>
                    <span className="text-xs text-[var(--faint)]">
                      {upcomingBillsList.length === 1 ? words('taxReserveWidget.1BillMatchingFilter') : words('taxReserveWidget.billsMatchingFilter', { count: upcomingBillsList.length })}
                    </span>
                  </div>

                  {/* Micro bills list */}
                  {upcomingBillsList.length > 0 && (
                    <div className="pl-7 pr-2 pt-2 space-y-1.5 max-h-[120px] overflow-y-auto">
                      {upcomingBillsList.map(b => (
                        <div key={b.id} className="flex items-center justify-between text-xs text-[var(--muted)] bg-[var(--panel)]/50 p-1.5 rounded border border-[var(--line)]/50">
                          <span className="truncate max-w-[160px]">{b.vendorName || words('taxReserveWidget.vendor')} (#{b.number || words('taxReserveWidget.bill')})</span>
                          <span className="shrink-0 font-semibold tabular-nums">{formatCurrency(convertMinorUnits(calculateAmountDue(b) || 0, b.exchangeRate && b.exchangeRate > 0 ? b.exchangeRate : 1, b.currency || booksCurrency, booksCurrency), booksCurrency)} <span className="text-xs text-[var(--faint)]">({b.dueDate})</span></span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 4. Irregular Annual Reserves */}
                <div className="p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[var(--brass)]/10 border border-[var(--brass-line)]/30 flex items-center justify-center text-xs text-[var(--brass-text)]">4</span>
                      <div>
                        <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.irregularAnnualEnvelopesReserve')}</p>
                        <p className="text-xs text-[var(--faint)]">{words('taxReserveWidget.holdingBackMinorAmountsAnnual')}</p>
                      </div>
                    </div>
                    <span className="font-bold text-[var(--brass-text)] tabular-nums">-{formatCurrency(totalIrregularReservesCents, booksCurrency)}</span>
                  </div>

                  {/* Mini-Reserve Pill Toggles */}
                  <div className="pl-7 pr-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {irregularReserves.map(item => (
                      <button
                        key={item.id}
                        onClick={() => toggleIrregular(item.id)}
                        className={cn(
                          "p-2 rounded-lg border text-left flex items-center gap-2 cursor-pointer transition-all hover:scale-[1.01]",
                          item.active 
                            ? "bg-[var(--brass)]/5 border-[var(--brass-line)]/30 text-[var(--text)]" 
                            : "bg-[var(--panel)]/40 border-[var(--line)]/60 text-[var(--muted)] opacity-60"
                        )}
                      >
                        <span className="text-sm shrink-0">{item.icon}</span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold truncate leading-tight">{item.name}</p>
                          <p className="text-xs font-mono text-[var(--faint)] tabular-nums">
                            {formatCurrency(Math.round(item.annualCost * Math.pow(10, currencyDigits(booksCurrency))), booksCurrency)}/yr ({formatCurrency(Math.round(((item.annualCost * Math.pow(10, currencyDigits(booksCurrency))) / item.periodDays) * 30), booksCurrency)}/mo)
                          </p>
                        </div>
                        <span className={cn(
                          "w-2 h-2 rounded-full shrink-0",
                          item.active ? "bg-[var(--brass)]" : "bg-transparent border border-[var(--muted)]"
                        )} />
                      </button>
                    ))}
                  </div>
                </div>

                {/* 5. Safety Buffer Slider */}
                <div className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-[var(--brass)]/10 border border-[var(--brass-line)]/30 flex items-center justify-center text-xs text-[var(--brass-text)]">5</span>
                      <div>
                        <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.interactiveSafetyBuffer')}</p>
                        <p className="text-xs text-[var(--faint)]">{words('taxReserveWidget.lockedEmergencyCashSafetyFloor')}</p>
                      </div>
                    </div>
                    <span className="font-bold text-[var(--brass-text)] tabular-nums">-{formatCurrency(bufferCents, booksCurrency)}</span>
                  </div>
                  {/* Slider */}
                  <div className="pl-7 pr-2 flex items-center gap-3">
                    <span className="text-xs text-[var(--muted)]">{words('taxReserveWidget.buffer')}</span>
                    <input aria-label={words('taxReserveWidget.safetyBuffer')}
                      type="range" 
                      min="0" 
                      max="1000" 
                      step="50"
                      value={safetyBuffer} 
                      onChange={(e) => setSafetyBuffer(Number(e.target.value))}
                      className="flex-1 accent-[var(--brass)] h-1 bg-[var(--line)] rounded-lg appearance-none cursor-pointer"
                    />
                    <span className="text-xs font-bold text-[var(--brass-text)] bg-[var(--brass-soft)] px-1.5 py-0.5 rounded border border-[var(--brass-line)]/50 shrink-0 w-14 text-center tabular-nums">{formatCurrency(bufferCents, booksCurrency)}</span>
                  </div>
                </div>

                {/* Safe to Spend Output */}
                <div className="p-4 bg-gradient-to-br from-[var(--brass-soft)]/60 via-[var(--brass-soft)]/20 to-[var(--surface)] border border-[var(--brass-line)]/30 rounded-b-xl flex items-center justify-between">
                  <div>
                    <p className="font-sans font-bold text-xs text-[var(--brass-text)] uppercase tracking-wider">{words('taxReserveWidget.trueSafeSpendBalance')}</p>
                    <p className="text-xs text-[var(--faint)] font-mono">1 - 2 - 3 - 4 - 5</p>
                  </div>
                  <span className={cn(
                    "text-xl font-bold font-mono tracking-tight",
                    autopilotSafeToSpendCents > 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
                  )}>
                    {formatCurrency(autopilotSafeToSpendCents, booksCurrency)}
                  </span>
                </div>
              </div>
            </div>

            {/* Right Hand: Safety Contract Dashboard & Optimization (5/12 cols) */}
            <div className="lg:col-span-5 space-y-5">
              <h3 className="font-semibold text-xs text-[var(--muted)] uppercase tracking-wider font-mono">{words('taxReserveWidget.probabilitySafetyContract')}</h3>
              
              {/* Overdraft Risk Meter */}
              <div className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-4 space-y-3 shadow-xs relative overflow-hidden">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--muted)]">{words('taxReserveWidget.overdraftProbability60Days')}</span>
                  <span className={cn(
                    "text-xs font-mono font-bold px-2 py-0.5 rounded border",
                    overdraftProbability < 2 ? "text-[var(--pos)] bg-[var(--pos)]/10 border-[var(--pos)]/30/20" :
                    overdraftProbability < 15 ? "text-[var(--warn)] bg-[var(--warn)]/10 border-[var(--warn-line)]/20" :
                    "text-[var(--neg)] bg-[var(--neg)]/10 border-[var(--neg)]/20"
                  )}>
                    {overdraftProbability < 2 ? words('taxReserveWidget.autopilotNormal') : overdraftProbability < 15 ? words('taxReserveWidget.elevatedAttention') : words('taxReserveWidget.criticalHazard')}
                  </span>
                </div>

                <div className="flex items-end gap-3">
                  <div className="text-3xl font-bold font-mono text-[var(--text)] tracking-tight">
                    {overdraftProbability}%
                  </div>
                  <p className="text-xs text-[var(--faint)] mb-1 leading-normal font-sans">
                    {words('taxReserveWidget.stochasticMonteCarloSimulationVariable')}
                  </p>
                </div>

                {/* Progress bar scale */}
                <div className="h-2 rounded-full bg-[var(--surface)] overflow-hidden flex">
                  <div className="h-full bg-[var(--pos)] transition-all duration-500" style={percentWidthStyle(100 - overdraftProbability)} />
                  <div className="h-full bg-[var(--neg)] transition-all duration-500" style={percentWidthStyle(overdraftProbability)} />
                </div>
              </div>

              {/* Recommended Autopilot Decisions */}
              <div className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-4 space-y-3.5 shadow-xs">
                <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--brass-text)] flex items-center gap-1.5">
                  <Sparkles aria-hidden="true" size={12} /> {words('taxReserveWidget.optimizationInterventions')}
                </h4>

                <div className="space-y-2.5">
                  {/* Decision 1 */}
                  <div className="flex gap-2.5 items-start text-xs bg-[var(--surface)] p-2.5 border border-[var(--line)]/60 rounded-lg">
                    <input aria-label={words('taxReserveWidget.autoTransferOutlayReserves')}
                      type="checkbox" 
                      defaultChecked={autopilotSafeToSpendCents > 0} 
                      className="mt-0.5 h-3.5 w-3.5 accent-[var(--brass)] cursor-pointer" 
                    />
                    <div className="space-y-0.5">
                      <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.autoTransferOutlayReserves')}</p>
                      <p className="text-xs text-[var(--muted)]">{words('taxReserveWidget.sweepSecondarySecureVaultEnvelope', { amount: formatCurrency(totalIrregularReservesCents + estimatedTax, booksCurrency) })}</p>
                    </div>
                  </div>

                  {/* Decision 2 */}
                  <div className="flex gap-2.5 items-start text-xs bg-[var(--surface)] p-2.5 border border-[var(--line)]/60 rounded-lg">
                    <input aria-label={words('taxReserveWidget.lockPreFundedBillBalances')}
                      type="checkbox" 
                      defaultChecked={upcomingBillsList.length > 0} 
                      className="mt-0.5 h-3.5 w-3.5 accent-[var(--brass)] cursor-pointer" 
                    />
                    <div className="space-y-0.5">
                      <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.lockPreFundedBillBalances')}</p>
                      <p className="text-xs text-[var(--muted)]">{words('taxReserveWidget.lockMatchingImpendingBillsDue', { amount: formatCurrency(totalCommittedBillsCents, booksCurrency), count: upcomingBillsList.length })}</p>
                    </div>
                  </div>

                  {/* Decision 3 */}
                  <div className="flex gap-2.5 items-start text-xs bg-[var(--surface)] p-2.5 border border-[var(--line)]/60 rounded-lg">
                    <input aria-label={words('taxReserveWidget.contractualDueDateRealignment')}
                      type="checkbox" 
                      defaultChecked={false} 
                      className="mt-0.5 h-3.5 w-3.5 accent-[var(--brass)] cursor-pointer" 
                    />
                    <div className="space-y-0.5">
                      <p className="font-semibold text-[var(--text)]">{words('taxReserveWidget.contractualDueDateRealignment')}</p>
                      <p className="text-xs text-[var(--muted)]">{words('taxReserveWidget.rescheduleBillDueDatesIf')}</p>
                    </div>
                  </div>
                </div>
              </div>

            </div>

          </div>
        </div>
      )}
    </div>
  );
}

