import { Transaction, ChartAccount } from '../../types';
import { formatCurrency } from '../../lib/moneyFormat';
import { convertMinorUnits, currencyDigits } from '../../lib/currencyMinorUnits';
import { AlgorithmDefinition } from './types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { percentOf } from '../percentBar';

// Calculates running safe-to-spend balance based on virtual envelopes
export function calculateSafeToSpend(transactions: readonly Transaction[], accounts: readonly ChartAccount[], options: { entityType?: string; taxRatePercent?: number; homeCurrency?: string } = {}) {
    let revenue = 0;
    let expenses = 0;
    let rawCash = 0;

    const accountMap = new Map(accounts.map(a => [a.id, a]));

    transactions.forEach(t => {
        if (!isPostable(t)) return;
        
        // Raw cash is the sum of positive vs negative transaction totals
        const rate = t.exchangeRate || 1;
        const convertedCents = options.homeCurrency
            ? convertMinorUnits(t.totalAmountCents, rate, t.currency || options.homeCurrency, options.homeCurrency)
            : Math.round(t.totalAmountCents * rate);
        if (convertedCents > 0) {
            rawCash += convertedCents;
        } else {
            rawCash -= Math.abs(convertedCents);
        }

        // Revenue and expenses filtered by account type. PR-050/PR-054: accumulate the SIGNED amount, so
    // credit notes, returns and reversal entries reduce revenue/COGS instead of adding to profit.
        if (t.lines) {
            t.lines.forEach(line => {
                const account = accountMap.get(line.accountId);
                if (account) {
                    const amt = lineAmount(line, t, options.homeCurrency);
                    const catLower = (account.category || '').toLowerCase();
                    if (account.type === 'income' || account.type === 'revenue' || catLower === 'revenue' || catLower === 'income') {
                        // Ledger convention: revenue/income lines are credits (negative). Negate so a sale
                        // adds and a credit note or reversal (a debit to sales) subtracts.
                        revenue += -amt;
                    } else if (account.type === 'expense' || account.type === 'cost_of_goods' || catLower === 'cogs' || catLower === 'expense' || catLower === 'direct costs') {
                        // Expenses/COGS are debits (positive); a reversal credit reduces them.
                        expenses += amt;
                    }
                }
            });
        }
    });

    // Signed P&L: credit notes and reversals already lower revenue/expenses above.
    const netProfitCents = revenue - expenses;

    // PR-050: the caller (the widget's rate slider) can supply an explicit rate in percent. Without it,
    // fall back to the entity-type defaults so the Intelligence Center's entity select still works.
    const entityType = options.entityType || 'c_corp';
    let ratePercent: number;
    if (typeof options.taxRatePercent === 'number' && options.taxRatePercent >= 0) {
        ratePercent = options.taxRatePercent;
    } else if (entityType === 'pass_through') {
        ratePercent = 25;
    } else if (entityType === 'flat_20') {
        ratePercent = 20;
    } else {
        ratePercent = 21;
    }
    // Tax is only owed on positive profit. Worked in the books' minor units throughout: dividing by
    // 100 and multiplying back assumed a two-decimal currency (¥1,000 is 1,000 minor units, KWD is
    // three decimals), which miscalculated the reserve on any other book.
    const estimatedTaxCents = Math.round(Math.max(0, netProfitCents) * (ratePercent / 100));
    const effectiveTaxRate = netProfitCents > 0 ? percentOf(estimatedTaxCents, netProfitCents) : 0;
    
    // Operating Reserve Policy (2 months of average expenses)
    const monthKeys = new Set<string>();
    transactions.forEach(t => {
        if (!isPostable(t)) return;
        if (t.date && typeof t.date === 'string') {
            const m = t.date.slice(0, 7);
            if (/^\d{4}-\d{2}$/.test(m)) monthKeys.add(m);
        }
    });
    const activeMonths = Math.max(1, monthKeys.size);
    const averageMonthlyExpenseCents = expenses / activeMonths;
    const recommendedReserveCents = Math.round(averageMonthlyExpenseCents * 2);

    const safeToSpendCents = rawCash - estimatedTaxCents - recommendedReserveCents;

    return { 
        revenueCents: revenue, 
        expensesCents: expenses, 
        netProfitCents, 
        estimatedTaxCents, 
        effectiveTaxRate,
        recommendedReserveCents,
        rawCashCents: rawCash, 
        safeToSpendCents 
    };
}

export const TAX_SET_ASIDE_ALGO: AlgorithmDefinition = {
  id: 'tax_set_aside',
  domain: 'planning',
  name: 'Virtual Tax Envelopes (Safe-to-Spend)',
  tags: ['Tax', 'Treasury', 'Liquidity', 'Envelopes'],
  description: 'Maintains a running tax estimate on YTD net profit and a standard operating reserve to calculate a mathematically rigorous "Safe to Spend" number.',
  inputs: [
    {
      kind: 'select',
      key: 'entityType',
      label: 'Tax Entity Structure',
      options: [
        { value: 'c_corp', label: 'C-Corporation (21% Flat Federal Tax)' },
        { value: 'pass_through', label: 'Pass-Through / LLC / Sole Prop (25% Blended Inc + SE Tax)' },
        { value: 'flat_20', label: 'Flat Tax Reserve (20%)' }
      ],
      defaultValue: 'c_corp'
    }
  ],
  compute: (ctx, inputs: { "entityType": string; [key: string]: unknown }) => {
    const { transactions, accounts } = ctx;
    const entityType = inputs['entityType'] || 'c_corp';
    const result = calculateSafeToSpend(transactions, accounts, { entityType, homeCurrency: ctx.reportingCurrency });
    // The chart plots major units of the reporting currency (¥1,000, KWD 1.234), not assumed cents.
    const digits = currencyDigits(ctx.reportingCurrency);
    const majorOf = (minor: number) => Number((minor / 10 ** digits).toFixed(digits));

    return {
      metrics: [
        { label: 'Raw Liquidity', value: `${formatCurrency(result.rawCashCents, ctx.reportingCurrency)}` },
        { label: 'YTD Tax Reserve', value: `${formatCurrency(result.estimatedTaxCents, ctx.reportingCurrency)}`, color: 'red' },
        { label: 'Operating Buffer (60-Days)', value: `${formatCurrency(result.recommendedReserveCents, ctx.reportingCurrency)}`, color: 'orange' },
        { label: 'True Safe-to-Spend', value: `${formatCurrency(result.safeToSpendCents, ctx.reportingCurrency)}`, color: 'green' }
      ],
      charts: [
          {
             data: [
                 { name: 'Raw Cash', value: majorOf(result.rawCashCents) },
                 { name: 'Tax Reserve', value: majorOf(result.estimatedTaxCents) },
                 { name: 'Opex Buffer', value: majorOf(result.recommendedReserveCents) },
                 { name: 'Safe to Spend', value: Math.max(0, majorOf(result.safeToSpendCents)) }
             ],
             config: { xKey: 'name', yKeys: [{ key: 'value', color: '#10b981', name: `Allocation (${ctx.reportingCurrency})`, type: 'bar' }] }
          }
      ],
      insights: [
        `Calculated an effective tax rate of ${result.effectiveTaxRate.toFixed(2)}% resulting in a ${formatCurrency(result.estimatedTaxCents, ctx.reportingCurrency)} projected liability on ${formatCurrency(result.netProfitCents, ctx.reportingCurrency)} YTD net profit (${result.expensesCents > 0 ? `${formatCurrency(result.expensesCents, ctx.reportingCurrency)} recognized expenses` : 'zero expenses'}).`,
        `Automatically modeled a 60-day operating expense buffer of ${formatCurrency(result.recommendedReserveCents, ctx.reportingCurrency)} based on trailing transactional averages.`,
        result.safeToSpendCents < 0 
          ? 'WARNING: Current liquidity is insufficient to cover accrued tax liabilities and standard operating reserves. Immediate capital intervention required.'
          : 'By surfacing "Safe to Spend" instead of "Cash Balance", structural insolvency anxiety is removed. The books are mathematically clear.'
      ]
    };
  }
};
