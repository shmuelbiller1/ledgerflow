import type { AlgoResult, AlgorithmDefinition } from './types';
import { detectRecurrences } from './recurrence';
import { projectResults } from '../../areas/work/domain/project-results';
import { addMonthsYMD } from '../calendarDate';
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
import { isExpenseAccount, isOutflow, isPostable, lineAmount, transactionDate } from '../txFilters';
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

/** How often a charge with this many days between payments comes round in a year: whole weeks, months and quarters as such. */
function timesAYear(days: number): number {
  if (days >= 6 && days <= 8) return 52;
  if (days >= 13 && days <= 15) return 26;
  if (days >= 27 && days <= 33) return 12;
  if (days >= 88 && days <= 94) return 4;
  return 365 / days;
}

/** The project tools read the books and nothing else: with no labelled entries they say so instead of drawing a sample. */
const noProjects = (): AlgoResult => ({
  metrics: [{ label: insightWords.t('assetAmortizer.status'), value: insightWords.t('cashRunway.noData') }],
  charts: [],
  insights: [insightWords.t('nicheTools.noProjectsYet')],
});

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
  compute: (ctx, inputs: { lookbackMonths?: number; [key: string]: unknown } = {}) => {
    const from = addMonthsYMD(ctx.asOfDate.slice(0, 10), -Number(inputs.lookbackMonths ?? 6));
    const payments = ctx.transactions.filter(t => isOutflow(t, ctx.accounts as ChartAccount[]) && transactionDate(t) >= from);
    let annualRunrateCents = 0;
    // a regular charge: three payments or more, about the same amount, at an even interval. Two payments to one shop are not.
    const recurringList = detectRecurrences(payments, ctx.reportingCurrency, 3).filter(r => r.confidence === 'High').map(r => {
      const annualCents = Math.round(r.medianAmount * timesAYear(r.medianInterval));
      annualRunrateCents += annualCents;
      return {
        payee: r.name || insightWords.t('nicheTools.unknownVendor'),
        MonthlyEst: majorUnits(annualCents / 12, ctx.reportingCurrency),
        AnnualEst: majorUnits(annualCents, ctx.reportingCurrency),
        Count: r.txCount,
      };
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

// 3. Costs by account, before tax: the accounts say what each cost is; which of them are deductible is for a person
export const DEDUCTION_FINDER_ALGO: AlgorithmDefinition = {
  id: 'niche_3',
  get name() { return insightWords.t('nicheTools.costsForTax'); },
  get description() { return insightWords.t('nicheTools.costsForTaxHelp'); },
  domain: 'forensics',
  tags: ['niche', 'tax', 'deductions', 'schedule_c', 'audit'],
  inputs: [
    { key: 'taxRate', get label() { return insightWords.t('nicheTools.estimatedTaxRate'); }, min: 10, max: 50, step: 1, defaultValue: 25 }
  ],
  compute: (ctx, inputs: { taxRate?: number; [key: string]: unknown } = {}) => {
    const currency = ctx.reportingCurrency;
    const taxRate = inputs.taxRate ?? 25;
    const accountOf = new Map((ctx.accounts as ChartAccount[]).map(a => [a.id, a]));
    const byAccount = new Map<string, number>();
    for (const tx of ctx.transactions) {
      if (!tx || !isPostable(tx)) continue;
      for (const line of tx.lines || []) {
        if (isExpenseAccount(accountOf.get(line.accountId))) byAccount.set(line.accountId, (byAccount.get(line.accountId) || 0) + lineAmount(line, tx, currency));
      }
    }
    const rows = [...byAccount].filter(([, cents]) => cents !== 0).sort((a, b) => b[1] - a[1]);
    if (rows.length === 0) return { metrics: [], charts: [], insights: [insightWords.t('nicheTools.noCosts')] };
    const totalCents = rows.reduce((sum, [, cents]) => sum + cents, 0);
    const taxCents = Math.round(totalCents * (taxRate / 100));

    return {
      metrics: [
        { label: insightWords.t('nicheTools.costsRecorded'), value: formatCurrency(totalCents, currency), color: 'emerald' },
        { label: insightWords.t('nicheTools.costAccounts'), value: rows.length, color: 'blue' },
        { label: insightWords.t('nicheTools.taxOnCosts', { taxRate }), value: formatCurrency(taxCents, currency), color: 'brass' }
      ],
      charts: [
        {
          data: rows.slice(0, 12).map(([id, cents]) => ({ Category: accountOf.get(id)?.name || id, Amount: majorUnits(cents, currency) })),
          config: { xKey: 'Category', yKeys: [{ key: 'Amount', color: '#10b981', name: insightWords.t('nicheTools.costsRecorded'), type: 'bar' }] }
        }
      ],
      insights: [insightWords.t('nicheTools.costsForTaxNote', { taxRate, amount: formatCurrency(taxCents, currency) })]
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
    const results = projectResults(ctx);
    if (results.length === 0) return noProjects();
    const totalNOICents = results.reduce((sum, r) => sum + r.netCents, 0);
    const chartData = results.map(r => ({
      Property: r.name,
      Revenue: majorUnits(r.incomeCents, ctx.reportingCurrency),
      Expenses: majorUnits(r.costCents, ctx.reportingCurrency),
      NOI: majorUnits(r.netCents, ctx.reportingCurrency),
    }));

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
  compute: (ctx, inputs: { warningThreshold?: number; [key: string]: unknown } = {}) => {
    const results = projectResults(ctx);
    if (results.length === 0) return noProjects();
    const threshold = Number(inputs.warningThreshold ?? 80);
    const leftCents = results.reduce((sum, r) => sum + Math.max(0, r.netCents), 0);
    const share = threshold / 100; // a percentage, not money
    // money spent with nothing received is past any share of it
    const nearlySpent = results.filter(r => r.costCents > 0 && r.costCents >= r.incomeCents * share);

    return {
      metrics: [
        { label: insightWords.t('nicheTools.moneyLeft'), value: formatCurrency(leftCents, ctx.reportingCurrency), color: 'emerald' },
        { label: insightWords.t('nicheTools.projectsWithMoney'), value: results.length, color: 'blue' },
        { label: insightWords.t('nicheTools.nearlySpent', { percent: threshold }), value: nearlySpent.length, color: nearlySpent.length ? 'red' : 'emerald' }
      ],
      charts: [
        {
          data: results.map(r => ({
            Fund: r.name,
            Granted: majorUnits(r.incomeCents, ctx.reportingCurrency),
            Spent: majorUnits(r.costCents, ctx.reportingCurrency),
            Remaining: majorUnits(r.netCents, ctx.reportingCurrency),
          })),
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
        ...nearlySpent.slice(0, 5).map(r => insightWords.t('nicheTools.fundSpentOf', {
          project: r.name, spent: formatCurrency(r.costCents, ctx.reportingCurrency), received: formatCurrency(r.incomeCents, ctx.reportingCurrency),
        })),
        insightWords.t('nicheTools.fundScope')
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
    const results = projectResults(ctx);
    if (results.length === 0) return noProjects();
    const list = results.map(r => ({
      Project: r.name,
      Revenue: majorUnits(r.incomeCents, ctx.reportingCurrency),
      NetProfit: majorUnits(r.netCents, ctx.reportingCurrency),
      MarginPct: r.incomeCents > 0 ? Math.round(percentOf(r.netCents, r.incomeCents)) : null,
    }));
    // a job with no income has no margin: it is not counted as one of 0%
    const margins = list.flatMap(j => (j.MarginPct === null ? [] : [j.MarginPct]));
    const best = results[0];
    const bestProfit = formatCurrency(best.netCents, ctx.reportingCurrency);

    return {
      metrics: [
        { label: insightWords.t('nicheTools.mostProfitableJob'), value: best.name, color: 'emerald' },
        { label: insightWords.t('nicheTools.averageJobMargin'), value: margins.length ? `${Math.round(margins.reduce((sum, m) => sum + m, 0) / margins.length)}%` : '—', color: 'blue' },
        { label: insightWords.t('nicheTools.topJobNetProfit'), value: bestProfit, color: 'brass' }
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
        insightWords.t('nicheTools.topPerformingJobGeneratingNet', { project: best.name, netProfit: bestProfit }),
        insightWords.t('nicheTools.jobsBelowMargin', { count: margins.filter(m => m < (inputs.minMargin ?? 30)).length, minMargin: inputs.minMargin ?? 30 })
      ]
    };
  }
};
