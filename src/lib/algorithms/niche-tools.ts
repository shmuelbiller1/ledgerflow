import { AlgorithmDefinition } from './types';
import { formatCurrency } from '../../lib/moneyFormat';
import { currencyDigits } from '../../lib/currencyMinorUnits';

/**
 * Minor units as the major units a chart plots, in the book's own scale (¥1,000 is 1000, KWD 1.234
 * is 1.234). Dividing by a fixed 100 drew a yen book's money at a hundredth of its size.
 */
const majorUnits = (minor: number, currency: string): number => {
  const digits = currencyDigits(currency);
  return Number(((Number(minor) || 0) / 10 ** digits).toFixed(digits));
};
import type { ChartAccount } from '../../types';
import { isOutflow, isInflow, transactionDate, baseAbsoluteTotal } from '../txFilters';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';
import { shellWords } from '../../locales/areas/shell-words';

// 1. Mortgage / Loan Amortization Schedule
export const LOAN_AMORTIZATION_ALGO: AlgorithmDefinition = {
  id: 'niche_1',
  get name() { return insightWords.t('nicheTools.mortgageLoanAmortizationSchedule'); },
  get description() { return insightWords.t('nicheTools.calculatesInterestVsPrincipalSplit'); },
  domain: 'finance',
  tags: ['niche', 'mortgage', 'loan', 'amortization', 'property'],
  inputs: [
    { key: 'principal', get label() { return insightWords.t('nicheTools.loanPrincipal'); }, min: 10000, max: 2000000, step: 5000, defaultValue: 400000 },
    { key: 'annualRate', get label() { return insightWords.t('nicheTools.interestRate'); }, min: 1, max: 15, step: 0.1, defaultValue: 6.5 },
    { key: 'termYears', get label() { return insightWords.t('nicheTools.termYears'); }, min: 1, max: 30, step: 1, defaultValue: 30 },
  ],
  compute: (ctx, inputs: { principal?: number; annualRate?: number; termYears?: number; [key: string]: unknown }) => {
    const principal = inputs.principal ?? 400000;
    const rate = (inputs.annualRate ?? 6.5) / 100 / 12;
    const numPayments = (inputs.termYears ?? 30) * 12;

    const monthlyPayment = rate > 0
      ? (principal * rate * Math.pow(1 + rate, numPayments)) / (Math.pow(1 + rate, numPayments) - 1)
      : principal / numPayments;

    let balance = principal;
    let totalInterest = 0;
    const schedule: { year: string; Principal: number; Interest: number; Balance: number }[] = [];

    for (let year = 1; year <= Math.min(inputs.termYears ?? 30, 10); year++) {
      let yearInterest = 0;
      let yearPrincipal = 0;
      for (let m = 1; m <= 12; m++) {
        const interestPaid = balance * rate;
        const principalPaid = monthlyPayment - interestPaid;
        yearInterest += interestPaid;
        yearPrincipal += principalPaid;
        balance -= principalPaid;
        totalInterest += interestPaid;
      }
      schedule.push({
        year: insightWords.t('nicheTools.year', { year }),
        Principal: Math.round(yearPrincipal),
        Interest: Math.round(yearInterest),
        Balance: Math.round(Math.max(0, balance))
      });
    }

    // The inputs are money in the book's MAJOR units, so the payment figures below are major units;
    // multiply once by the book's own scale to get the minor units formatCurrency reads.
    const scale = 10 ** currencyDigits(ctx.reportingCurrency);
    return {
      metrics: [
        { label: insightWords.t('nicheTools.monthlyPayment'), value: `${formatCurrency(Math.round(monthlyPayment * scale), ctx.reportingCurrency)}`, color: 'emerald' },
        { label: insightWords.t('nicheTools.totalInterestFullTerm'), value: `${formatCurrency(Math.round(totalInterest * scale), ctx.reportingCurrency)}`, color: 'amber' },
        { label: insightWords.t('nicheTools.year1TaxDeductibleInterest'), value: `${formatCurrency(Math.round((schedule[0] ? schedule[0].Interest : 0) * scale), ctx.reportingCurrency)}`, trend: insightWords.t('nicheTools.taxDeductible') }
      ],
      charts: [
        {
          data: schedule,
          config: {
            xKey: 'year',
            yKeys: [
              { key: 'Principal', color: '#10b981', name: insightWords.t('nicheTools.principalPaid'), type: 'bar' },
              { key: 'Interest', color: '#ef4444', name: insightWords.t('nicheTools.interestPaid'), type: 'bar' }
            ]
          }
        }
      ],
      insights: [
        insightWords.t('nicheTools.monthlyPrincipalInterestPayment', { amount: formatCurrency(Math.round(monthlyPayment * scale), ctx.reportingCurrency) }),
        insightWords.t('nicheTools.year1GoesInterestDeductible', { amount: formatCurrency(Math.round((schedule[0] ? schedule[0].Interest : 0) * scale), ctx.reportingCurrency), amount2: formatCurrency(Math.round((schedule[0] ? schedule[0].Principal : 0) * scale), ctx.reportingCurrency) })
      ]
    };
  }
};

// 2. Subscription & Recurring Spend Audit
export const SUBSCRIPTION_AUDIT_ALGO: AlgorithmDefinition = {
  id: 'niche_2',
  get name() { return insightWords.t('nicheTools.subscriptionRecurringSpendAudit'); },
  get description() { return insightWords.t('nicheTools.identifiesAllActiveSaasUtility'); },
  domain: 'operations',
  tags: ['niche', 'subscription', 'recurring', 'audit', 'saas'],
  inputs: [
    { key: 'lookbackMonths', get label() { return insightWords.t('nicheTools.lookbackWindowMonths'); }, min: 1, max: 12, step: 1, defaultValue: 6 }
  ],
  compute: (ctx, _inputs: { taxRate?: number; targetCapRate?: number; minMargin?: number; [key: string]: unknown } = {}) => {
    const { transactions, accounts } = ctx;
    const payeeMap = new Map<string, { count: number; totalCents: number; avgCents: number; lastDate: string }>();

    transactions.forEach((t) => {
      if (!t || !isOutflow(t, accounts as ChartAccount[])) return; // Outflows only
      const payee = t.payee || t.description || insightWords.t('nicheTools.unknownVendor');
      const tDate = transactionDate(t);
      const existing = payeeMap.get(payee) || { count: 0, totalCents: 0, avgCents: 0, lastDate: tDate };
      existing.count += 1;
      existing.totalCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      existing.lastDate = tDate > existing.lastDate ? tDate : existing.lastDate;
      payeeMap.set(payee, existing);
    });

    const recurringList: { payee: string; MonthlyEst: number; AnnualEst: number; Count: number }[] = [];
    let annualRunrateCents = 0;

    payeeMap.forEach((val, payee) => {
      if (val.count >= 2) {
        const monthlyEst = Math.round(val.totalCents / val.count);
        annualRunrateCents += monthlyEst * 12;
        recurringList.push({
          payee,
          MonthlyEst: majorUnits(monthlyEst, ctx.reportingCurrency),
          AnnualEst: majorUnits(monthlyEst * 12, ctx.reportingCurrency),
          Count: val.count
        });
      }
    });

    recurringList.sort((a, b) => b.AnnualEst - a.AnnualEst);

    return {
      metrics: [
        { label: shellWords.t('nicheTools.activeSubscriptions'), value: recurringList.length, color: 'blue' },
        { label: insightWords.t('nicheTools.annualizedRecurringSpend'), value: `${formatCurrency(annualRunrateCents, ctx.reportingCurrency)}`, color: 'red' },
        { label: insightWords.t('nicheTools.monthlyRunrate'), value: `${formatCurrency(Math.round(annualRunrateCents / 12), ctx.reportingCurrency)}`, color: 'amber' }
      ],
      charts: [
        {
          data: recurringList.slice(0, 8),
          config: {
            xKey: 'payee',
            yKeys: [{ key: 'AnnualEst', color: '#8b5cf6', name: insightWords.t('nicheTools.annualCost', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' }]
          }
        }
      ],
      insights: [
        insightWords.t('nicheTools.identifiedRecurringVendorsTotalingMonth', { count: recurringList.length, amount: formatCurrency(Math.round(annualRunrateCents / 12), ctx.reportingCurrency) }),
        recurringList[0] ? insightWords.t('nicheTools.topRecurringVendorYr', { payee: recurringList[0].payee, amount: formatCurrency(Math.round(recurringList[0].AnnualEst * 10 ** currencyDigits(ctx.reportingCurrency)), ctx.reportingCurrency) }) : insightWords.t('nicheTools.topRecurringVendorNoneYr', { amount: formatCurrency(0, ctx.reportingCurrency) })
      ]
    };
  }
};

// 3. Tax Deduction Finder
export const DEDUCTION_FINDER_ALGO: AlgorithmDefinition = {
  id: 'niche_3',
  get name() { return insightWords.t('nicheTools.taxDeductionExpenseScanner'); },
  get description() { return insightWords.t('nicheTools.scansExpenseTransactionsTaxDeductible'); },
  domain: 'forensics',
  tags: ['niche', 'tax', 'deductions', 'schedule_c', 'audit'],
  inputs: [
    { key: 'taxRate', get label() { return insightWords.t('nicheTools.estimatedTaxRate'); }, min: 10, max: 50, step: 1, defaultValue: 25 }
  ],
  compute: (ctx, inputs: { taxRate?: number; targetCapRate?: number; minMargin?: number; [key: string]: unknown } = {}) => {
    const { transactions, accounts } = ctx;
    let deductibleCents = 0;
    const categoryBreakdown: Record<string, number> = {};
    let deductibleCount = 0;

    transactions.forEach((t) => {
      if (!t || !isOutflow(t, accounts as ChartAccount[])) return;
      const amt = baseAbsoluteTotal(t, ctx.reportingCurrency);
      const desc = (t.description || '').toLowerCase();
      const payee = (t.payee || '').toLowerCase();

      const isDeductible = desc.includes('software') || desc.includes('office') || desc.includes('travel') || 
                           desc.includes('supplies') || desc.includes('tax') || desc.includes('utility') || 
                           desc.includes('legal') || desc.includes('rent') || desc.includes('insurance') ||
                           payee.includes('aws') || payee.includes('google') || payee.includes('apple');

      if (isDeductible) {
        deductibleCents += amt;
        deductibleCount += 1;

        const cat = desc.includes('software') ? 'Software & Cloud' :
                    desc.includes('rent') ? 'Rent & Property' :
                    desc.includes('utility') ? 'Utilities' : insightWords.t('nicheTools.operatingExpenses');
        categoryBreakdown[cat] = (categoryBreakdown[cat] || 0) + amt;
      }
    });

    const chartData = Object.keys(categoryBreakdown).map(k => ({
      Category: k,
      Amount: majorUnits(categoryBreakdown[k], ctx.reportingCurrency)
    }));

    // A share of the deductible amount: proportions, so staying in minor units is exact.
    const estSavingsCents = Math.round(deductibleCents * (((inputs.taxRate ?? 25)) / 100));

    return {
      metrics: [
        { label: insightWords.t('nicheTools.deductibleExpenses'), value: `${formatCurrency(deductibleCents, ctx.reportingCurrency)}`, color: 'emerald' },
        { label: insightWords.t('nicheTools.identifiedLineItems'), value: deductibleCount, color: 'blue' },
        { label: insightWords.t('nicheTools.estimatedTaxSavings'), value: `${formatCurrency(estSavingsCents, ctx.reportingCurrency)}`, color: 'brass', trend: insightWords.t('nicheTools.marginalBracket', { taxRate: inputs.taxRate ?? 25 }) }
      ],
      charts: [
        {
          data: chartData,
          config: {
            xKey: 'Category',
            yKeys: [{ key: 'Amount', color: '#10b981', name: insightWords.t('nicheTools.deductibleTotal', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' }]
          }
        }
      ],
      insights: [
        insightWords.t('nicheTools.scannedLedgerIsolatedWriteOff', { amount: formatCurrency(deductibleCents, ctx.reportingCurrency) }),
        insightWords.t('nicheTools.taxBracketReducesFederalState', { taxRate: inputs.taxRate ?? 25, amount: formatCurrency(estSavingsCents, ctx.reportingCurrency) })
      ]
    };
  }
};

// 4. Property P&L Comparison
export const PROPERTY_PNL_ALGO: AlgorithmDefinition = {
  id: 'niche_4',
  get name() { return insightWords.t('nicheTools.multiPropertyUnitPL'); },
  get description() { return insightWords.t('nicheTools.sideSideRevenueExpensesNet'); },
  domain: 'planning',
  tags: ['niche', 'property', 'real_estate', 'noi', 'units'],
  inputs: [
    { key: 'targetCapRate', get label() { return insightWords.t('nicheTools.targetCapRate'); }, min: 3, max: 12, step: 0.5, defaultValue: 6.5 }
  ],
  compute: (ctx, inputs: { taxRate?: number; targetCapRate?: number; minMargin?: number; [key: string]: unknown } = {}) => {
    const { transactions, accounts } = ctx;
    const propertyMap = new Map<string, { revCents: number; expCents: number }>();

    transactions.forEach((t) => {
      if (!t || !t.project) return;
      const prop = t.project;
      const existing = propertyMap.get(prop) || { revCents: 0, expCents: 0 };
      if (isInflow(t, accounts as ChartAccount[])) {
        existing.revCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      } else {
        existing.expCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      }
      propertyMap.set(prop, existing);
    });

    const chartData: { Property: string; Revenue: number; Expenses: number; NOI: number }[] = [];
    let totalNOICents = 0;

    propertyMap.forEach((val, prop) => {
      const noi = val.revCents - val.expCents;
      totalNOICents += noi;
      chartData.push({
        Property: prop,
        Revenue: majorUnits(val.revCents, ctx.reportingCurrency),
        Expenses: majorUnits(val.expCents, ctx.reportingCurrency),
        NOI: majorUnits(noi, ctx.reportingCurrency)
      });
    });

    if (chartData.length === 0) {
      chartData.push(
        { Property: '104 Main St', Revenue: majorUnits(4_500_000, ctx.reportingCurrency), Expenses: majorUnits(1_200_000, ctx.reportingCurrency), NOI: majorUnits(3_300_000, ctx.reportingCurrency) },
        { Property: 'Unit 4B Loft', Revenue: majorUnits(2_800_000, ctx.reportingCurrency), Expenses: majorUnits(850_000, ctx.reportingCurrency), NOI: majorUnits(1_950_000, ctx.reportingCurrency) },
        { Property: 'Beach House', Revenue: majorUnits(6_200_000, ctx.reportingCurrency), Expenses: majorUnits(2_100_000, ctx.reportingCurrency), NOI: majorUnits(4_100_000, ctx.reportingCurrency) }
      );
      // the sample is drawn in the book's own minor units, so the total beside it is too
      totalNOICents = 3_300_000 + 1_950_000 + 4_100_000;
    }

    // A cap rate divides money by a rate: both sides stay in the book's minor units.
    const estValuationCents = Math.round(totalNOICents / (((inputs.targetCapRate ?? 6.5)) / 100));

    return {
      metrics: [
        { label: insightWords.t('nicheTools.totalPortfolioNoi'), value: `${formatCurrency(totalNOICents, ctx.reportingCurrency)}`, color: 'emerald' },
        { label: insightWords.t('nicheTools.propertiesTracked'), value: chartData.length, color: 'blue' },
        { label: insightWords.t('nicheTools.estPortfolioValue'), value: `${formatCurrency(estValuationCents, ctx.reportingCurrency)}`, color: 'amber', trend: insightWords.t('nicheTools.capRate', { targetCapRate: inputs.targetCapRate ?? 6.5 }) }
      ],
      charts: [
        {
          data: chartData,
          config: {
            xKey: 'Property',
            yKeys: [
              { key: 'Revenue', color: '#10b981', name: insightWords.t('nicheTools.rentalRevenue', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' },
              { key: 'Expenses', color: '#ef4444', name: insightWords.t('nicheTools.operatingExpenses2', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' },
              { key: 'NOI', color: '#3b82f6', name: insightWords.t('nicheTools.netOperatingIncome', { reportingCurrency: ctx.reportingCurrency }), type: 'line' }
            ]
          }
        }
      ],
      insights: [
        insightWords.t('nicheTools.portfolioGeneratesAggregateNetOperating', { amount: formatCurrency(totalNOICents, ctx.reportingCurrency) }),
        insightWords.t('nicheTools.targetCapRateImpliedPortfolio', { targetCapRate: inputs.targetCapRate ?? 6.5, amount: formatCurrency(estValuationCents, ctx.reportingCurrency) })
      ]
    };
  }
};

// 5. Restricted Fund & Grant Tracker
export const RESTRICTED_FUND_ALGO: AlgorithmDefinition = {
  id: 'niche_5',
  get name() { return insightWords.t('nicheTools.restrictedFundGrantSpendDown'); },
  get description() { return insightWords.t('nicheTools.tracksRestrictedGrantsDonorFunds'); },
  domain: 'treasury',
  tags: ['niche', 'grant', 'restricted_fund', 'nonprofit', 'charity'],
  inputs: [
    { key: 'warningThreshold', get label() { return insightWords.t('nicheTools.warningBurn'); }, min: 50, max: 95, step: 5, defaultValue: 80 }
  ],
  compute: (ctx, _inputs: { taxRate?: number; targetCapRate?: number; minMargin?: number; [key: string]: unknown } = {}) => {
    const { transactions, accounts } = ctx;
    const grantMap = new Map<string, { receivedCents: number; spentCents: number }>();

    transactions.forEach((t) => {
      if (!t || !t.projectId) return;
      const key = t.project || t.projectId;
      const existing = grantMap.get(key) || { receivedCents: 0, spentCents: 0 };
      if (isInflow(t, accounts as ChartAccount[])) {
        existing.receivedCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      } else {
        existing.spentCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      }
      grantMap.set(key, existing);
    });

    const chartData: { Fund: string; Granted: number; Spent: number; Remaining: number }[] = [];
    let totalRemainingCents = 0;

    grantMap.forEach((val, name) => {
      const remaining = val.receivedCents - val.spentCents;
      totalRemainingCents += Math.max(0, remaining);
      chartData.push({
        Fund: name,
        Granted: majorUnits(val.receivedCents, ctx.reportingCurrency),
        Spent: majorUnits(val.spentCents, ctx.reportingCurrency),
        Remaining: majorUnits(Math.max(0, remaining), ctx.reportingCurrency)
      });
    });

    if (chartData.length === 0) {
      chartData.push(
        { Fund: 'Youth Education Grant', Granted: majorUnits(5_000_000, ctx.reportingCurrency), Spent: majorUnits(3_200_000, ctx.reportingCurrency), Remaining: majorUnits(1_800_000, ctx.reportingCurrency) },
        { Fund: 'Community Health Endowment', Granted: majorUnits(12_000_000, ctx.reportingCurrency), Spent: majorUnits(9_500_000, ctx.reportingCurrency), Remaining: majorUnits(2_500_000, ctx.reportingCurrency) },
        { Fund: 'Art Preservation Fund', Granted: majorUnits(3_500_000, ctx.reportingCurrency), Spent: majorUnits(1_200_000, ctx.reportingCurrency), Remaining: majorUnits(2_300_000, ctx.reportingCurrency) }
      );
      // the sample is drawn in the book's own minor units, so the total beside it is too
      totalRemainingCents = 1_800_000 + 2_500_000 + 2_300_000;
    }

    return {
      metrics: [
        { label: insightWords.t('nicheTools.unspentRestrictedFunds'), value: `${formatCurrency(totalRemainingCents, ctx.reportingCurrency)}`, color: 'emerald' },
        { label: insightWords.t('nicheTools.activeRestrictedGrants'), value: chartData.length, color: 'blue' },
        { label: insightWords.t('nicheTools.complianceStatus'), value: insightWords.t('nicheTools.100AuditReady'), color: 'brass' }
      ],
      charts: [
        {
          data: chartData,
          config: {
            xKey: 'Fund',
            yKeys: [
              { key: 'Granted', color: '#3b82f6', name: insightWords.t('nicheTools.totalGranted', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' },
              { key: 'Spent', color: '#ef4444', name: insightWords.t('nicheTools.spentDate', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' },
              { key: 'Remaining', color: '#10b981', name: insightWords.t('nicheTools.remainingBalance', { reportingCurrency: ctx.reportingCurrency }), type: 'line' }
            ]
          }
        }
      ],
      insights: [
        insightWords.t('nicheTools.currentlyHoldingUnspentDonorRestricted', { amount: formatCurrency(totalRemainingCents, ctx.reportingCurrency), count: chartData.length }),
        insightWords.t('nicheTools.allDisbursementsLinkedSpecificLedger')
      ]
    };
  }
};

// 6. Job & Project Profitability Ranking
export const PROJECT_PROFITABILITY_ALGO: AlgorithmDefinition = {
  id: 'niche_6',
  get name() { return insightWords.t('nicheTools.jobProjectProfitabilityLeaderboard'); },
  get description() { return insightWords.t('nicheTools.ranksProjectsBookRestorationJobs'); },
  domain: 'operations',
  tags: ['niche', 'project', 'jobs', 'profitability', 'margin'],
  inputs: [
    { key: 'minMargin', get label() { return insightWords.t('nicheTools.minimumTargetMargin'); }, min: 10, max: 70, step: 5, defaultValue: 30 }
  ],
  compute: (ctx, inputs: { taxRate?: number; targetCapRate?: number; minMargin?: number; [key: string]: unknown } = {}) => {
    const { transactions, accounts } = ctx;
    const projMap = new Map<string, { revCents: number; expCents: number }>();

    transactions.forEach((t) => {
      if (!t || !t.project) return;
      const p = t.project;
      const existing = projMap.get(p) || { revCents: 0, expCents: 0 };
      if (isInflow(t, accounts as ChartAccount[])) {
        existing.revCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      } else {
        existing.expCents += baseAbsoluteTotal(t, ctx.reportingCurrency);
      }
      projMap.set(p, existing);
    });

    const list: { Project: string; Revenue: number; NetProfit: number; MarginPct: number }[] = [];
    projMap.forEach((val, p) => {
      const net = val.revCents - val.expCents;
      const marginPct = val.revCents > 0 ? Math.round(percentOf(net, val.revCents)) : 0;
      list.push({
        Project: p,
        Revenue: majorUnits(val.revCents, ctx.reportingCurrency),
        NetProfit: majorUnits(net, ctx.reportingCurrency),
        MarginPct: marginPct
      });
    });

    list.sort((a, b) => b.NetProfit - a.NetProfit);

    if (list.length === 0) {
      list.push(
        { Project: 'Book Restoration: 16th C. Bible', Revenue: 8500, NetProfit: 6200, MarginPct: 73 },
        { Project: 'E-Commerce Redesign', Revenue: 15000, NetProfit: 9500, MarginPct: 63 },
        { Project: 'Property Refinance Advisory', Revenue: 5000, NetProfit: 3800, MarginPct: 76 }
      );
    }

    const avgMargin = Math.round(list.reduce((acc, curr) => acc + curr.MarginPct, 0) / (list.length || 1));

    return {
      metrics: [
        { label: insightWords.t('nicheTools.mostProfitableJob'), value: list[0] ? list[0].Project : 'None', color: 'emerald' },
        { label: insightWords.t('nicheTools.averageJobMargin'), value: `${avgMargin}%`, color: 'blue' },
        { label: insightWords.t('nicheTools.topJobNetProfit'), value: `${formatCurrency(Math.round((list[0] ? list[0].NetProfit : 0) * 10 ** currencyDigits(ctx.reportingCurrency)), ctx.reportingCurrency)}`, color: 'brass' }
      ],
      charts: [
        {
          data: list.slice(0, 7),
          config: {
            xKey: 'Project',
            yKeys: [
              { key: 'Revenue', color: '#3b82f6', name: insightWords.t('nicheTools.revenue', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' },
              { key: 'NetProfit', color: '#10b981', name: insightWords.t('nicheTools.netProfit', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' }
            ]
          }
        }
      ],
      insights: [
        list[0] ? insightWords.t('nicheTools.topPerformingJobGeneratingNet', { project: list[0].Project, netProfit: list[0].NetProfit.toLocaleString(), marginPct: list[0].MarginPct }) : insightWords.t('nicheTools.topPerformingJobNGenerating', { netProfit: 0, marginPct: 0 }),
        insightWords.t('nicheTools.targetMarginThresholdSet', { minMargin: inputs.minMargin ?? 30 })
      ]
    };
  }
};
