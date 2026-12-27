import { Transaction, ChartAccount } from '../../types';
import { formatCurrency } from '../../lib/moneyFormat';
import { AlgorithmDefinition } from './types';
import { isPostable, lineAmount } from '../txFilters';
import { entryFacts } from '../../areas/reports/domain/entryFacts';
import { resultKind } from '../../areas/reports/domain/resultKind';
import { workspaceYearMonth } from '../utils';
import { insightWords } from '../../locales/areas/insight-words';
import { shellWords } from '../../locales/areas/shell-words';

// Takes a number (e.g. net profit) and the transactions that make it up, and generates a natural sentence.
// `whoOf`: the customer or supplier an entry is with today, so all of one customer's invoices are one driver.
export function explainNetProfit(transactions: readonly Transaction[], month: string, accounts?: readonly ChartAccount[], homeCurrency?: string, whoOf?: (tx: Transaction) => string) {
    let revenue = 0;
    let expenses = 0;
    const expenseMap = new Map<string, number>();
    const revenueMap = new Map<string, number>();
    const accountMap = accounts ? new Map(accounts.map(a => [a.id, a])) : undefined;

    transactions.forEach(t => {
        if (!isPostable(t)) return;
        if (!t.date.startsWith(month)) return; // Filter by month (YYYY-MM)

        const payee = whoOf?.(t) || t.payee || t.description || insightWords.t('isolationForestAlgo.generalLedger');
        let txRev = 0;
        let txExp = 0;

        if (Array.isArray(t.lines) && t.lines.length > 0) {
          t.lines.forEach(l => {
            const acc = accountMap?.get(l.accountId);
            const amt = lineAmount(l, t, homeCurrency);
            if (acc) {
              // signed: a credit note, a refund or a reversal takes away from what it corrects
              const kind = resultKind(l, acc);
              if (kind === 'income') txRev -= amt;
              else if (kind === 'cost') txExp += amt;
            } else {
              if (t.type === 'income') {
                if (amt < 0) txRev += Math.abs(amt);
              } else if (t.type === 'expense') {
                if (amt > 0) txExp += amt;
              }
            }
          });
        } else {
          const amt = Math.abs(t.totalAmountCents || 0);
          if (t.type === 'income') {
            txRev += amt;
          } else if (t.type === 'expense') {
            txExp += amt;
          }
        }

        if (txRev !== 0) {
          revenue += txRev;
          revenueMap.set(payee, (revenueMap.get(payee) || 0) + txRev);
        }
        if (txExp !== 0) {
          expenses += txExp;
          expenseMap.set(payee, (expenseMap.get(payee) || 0) + txExp);
        }
    });

    const netProfit = revenue - expenses;

    // Find biggest drivers
    let biggestRev = { payee: '', amt: 0 };
    revenueMap.forEach((amt, payee) => { if (amt > biggestRev.amt) biggestRev = { payee, amt }; });

    let biggestExp = { payee: '', amt: 0 };
    expenseMap.forEach((amt, payee) => { if (amt > biggestExp.amt) biggestExp = { payee, amt }; });

    const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const monthIndex = Number.parseInt(month.split('-')[1], 10) - 1;
    const monthStr = monthNames[monthIndex] || month;

    let sentence = insightWords.t('numberExplainer.youGeneratedNetEarningsOperating', { amount: formatCurrency(netProfit, homeCurrency), monthStr, amount2: formatCurrency(revenue, homeCurrency) });
    if (biggestRev.amt > 0) sentence += ` ${insightWords.t('numberExplainer.topDriver', { payee: biggestRev.payee, amount: formatCurrency(biggestRev.amt, homeCurrency) })}`;
    
    sentence += ` ${insightWords.t('numberExplainer.minusExpenses', { amount: formatCurrency(expenses, homeCurrency) })}`;
    if (biggestExp.amt > 0) sentence += ` (largest: ${biggestExp.payee}, ${formatCurrency(biggestExp.amt, homeCurrency)}).`;

    return { sentence, netProfit, revenue, expenses };
}

export const NUMBER_EXPLAINER_ALGO: AlgorithmDefinition = {
  id: 'number_explainer',
  domain: 'finance',
  get name() { return insightWords.t('numberExplainer.numberExplainerDataText'); },
  get description() { return insightWords.t('numberExplainer.turnsRawFiguresLikeNet'); },
  inputs: [
      { key: 'targetMonth', get label() { return insightWords.t('numberExplainer.monthIndex112'); }, min: 1, max: 12, step: 1, defaultValue: workspaceYearMonth().month + 1 }
  ],
  compute: (ctx, inputs: { "targetMonth": number; [key: string]: unknown }) => {
    const { transactions, accounts } = ctx;
    const start = performance.now();
    
    const year = workspaceYearMonth().year;
    const targetMonth = Number(inputs?.targetMonth) || (workspaceYearMonth().month + 1);
    const monthStr = `${year}-${targetMonth.toString().padStart(2, '0')}`;
    
    const result = explainNetProfit(transactions, monthStr, accounts, ctx.reportingCurrency, entryFacts(ctx.entities, transactions).who);
    const ms = performance.now() - start;

    return {
      metrics: [
        { label: insightWords.t('numberExplainer.netProfit'), value: `${formatCurrency(result.netProfit, ctx.reportingCurrency)}` },
        { label: insightWords.t('numberExplainer.revenue'), value: `${formatCurrency(result.revenue, ctx.reportingCurrency)}` },
        { label: insightWords.t('numberExplainer.expenses'), value: `${formatCurrency(result.expenses, ctx.reportingCurrency)}` },
        { label: shellWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` }
      ],
      charts: [],
      insights: [
        insightWords.t('numberExplainer.explanationGenerated', { sentence: result.sentence }),
        insightWords.t('numberExplainer.layeringTemplateGeneratorOverExisting'),
        insightWords.t('numberExplainer.addsGlossaryLayersImplicitlyE')
      ]
    };
  }
};

