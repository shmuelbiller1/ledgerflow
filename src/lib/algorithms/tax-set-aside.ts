import { Transaction, ChartAccount } from '../../types';
import { formatCurrency } from '../../lib/moneyFormat';
import { currencyDigits } from '../../lib/currencyMinorUnits';
import { AlgorithmDefinition } from './types';
import { isCashAccount, isPostable, lineAmount } from '../../lib/txFilters';
import { percentOf } from '../percentBar';
import { insightWords } from '../../locales/areas/insight-words';
import { insightShared } from '../../locales/areas/insight-shared';

// Calculates running safe-to-spend balance based on virtual envelopes
export function calculateSafeToSpend(transactions: readonly Transaction[], accounts: readonly ChartAccount[], options: { entityType?: string; taxRatePercent?: number; homeCurrency?: string } = {}) {
    let revenue = 0;
    let expenses = 0;
    let rawCash = 0;

    const accountMap = new Map(accounts.map(a => [a.id, a]));

    transactions.forEach(t => {
        if (!isPostable(t)) return;
        // Raw cash is what moved through the cash and bank accounts. An entry's total has no sign, so adding totals up
        // counted every expense as more cash.
        // Revenue and expenses filtered by account type. PR-050/PR-054: accumulate the SIGNED amount, so
    // credit notes, returns and reversal entries reduce revenue/COGS instead of adding to profit.
        if (t.lines) {
            t.lines.forEach(line => {
                const account = accountMap.get(line.accountId);
                if (account) {
                    const amt = lineAmount(line, t, options.homeCurrency);
                    if (String(account.type).toLowerCase() === 'asset' && isCashAccount(account)) rawCash += amt;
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
  get name() { return insightWords.t('taxSetAside.virtualTaxEnvelopesSafeSpend'); },
  tags: ['Tax', 'Treasury', 'Liquidity', 'Envelopes'],
  get description() { return insightShared.t('taxSetAside.maintainsRunningTaxEstimateYtd'); },
  inputs: [
    {
      kind: 'select',
      key: 'entityType',
      get label() { return insightWords.t('taxSetAside.taxEntityStructure'); },
      options: [
        { value: 'c_corp', get label() { return insightWords.t('taxSetAside.cCorporation21FlatFederal'); } },
        { value: 'pass_through', get label() { return insightWords.t('taxSetAside.passThroughLlcSoleProp'); } },
        { value: 'flat_20', get label() { return insightWords.t('taxSetAside.flatTaxReserve20'); } }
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
        { label: insightWords.t('taxSetAside.rawLiquidity'), value: `${formatCurrency(result.rawCashCents, ctx.reportingCurrency)}` },
        { label: insightWords.t('taxSetAside.ytdTaxReserve'), value: `${formatCurrency(result.estimatedTaxCents, ctx.reportingCurrency)}`, color: 'red' },
        { label: insightWords.t('taxSetAside.operatingBuffer60Days'), value: `${formatCurrency(result.recommendedReserveCents, ctx.reportingCurrency)}`, color: 'orange' },
        { label: insightWords.t('taxSetAside.trueSafeSpend'), value: `${formatCurrency(result.safeToSpendCents, ctx.reportingCurrency)}`, color: 'green' }
      ],
      charts: [
          {
             data: [
                 { name: insightWords.t('taxSetAside.rawCash'), value: majorOf(result.rawCashCents) },
                 { name: insightWords.t('taxSetAside.taxReserve'), value: majorOf(result.estimatedTaxCents) },
                 { name: insightWords.t('taxSetAside.opexBuffer'), value: majorOf(result.recommendedReserveCents) },
                 { name: insightWords.t('taxSetAside.safeSpend'), value: Math.max(0, majorOf(result.safeToSpendCents)) }
             ],
             config: { xKey: 'name', yKeys: [{ key: 'value', color: '#10b981', name: insightWords.t('taxSetAside.allocation', { reportingCurrency: ctx.reportingCurrency }), type: 'bar' }] }
          }
      ],
      insights: [
        result.expensesCents > 0 ? insightWords.t('taxSetAside.calculatedEffectiveTaxRateResulting', { effectiveTaxRate: result.effectiveTaxRate.toFixed(2), amount: formatCurrency(result.estimatedTaxCents, ctx.reportingCurrency), amount2: formatCurrency(result.netProfitCents, ctx.reportingCurrency), amount3: formatCurrency(result.expensesCents, ctx.reportingCurrency) }) : insightWords.t('taxSetAside.calculatedEffectiveTaxRateResulting2', { effectiveTaxRate: result.effectiveTaxRate.toFixed(2), amount: formatCurrency(result.estimatedTaxCents, ctx.reportingCurrency), amount2: formatCurrency(result.netProfitCents, ctx.reportingCurrency) }),
        insightWords.t('taxSetAside.automaticallyModeled60DayOperating', { amount: formatCurrency(result.recommendedReserveCents, ctx.reportingCurrency) }),
        result.safeToSpendCents < 0 
          ? insightWords.t('taxSetAside.warningCurrentLiquidityInsufficientCover')
          : insightWords.t('taxSetAside.surfacingSafeSpendInsteadCash')
      ]
    };
  }
};
