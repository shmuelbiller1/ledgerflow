import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import { isPostable, lineAmount, transactionDate } from "../txFilters";
import { validCustomReportPeriod } from "../reportCustomPeriod";
import {
  allocateMinor,
  guardedPreview,
  integer,
  numberInput,
  safeMinor,
} from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const SEASONAL_BUDGET: AlgorithmDefinition = {
  id: "seasonal-budget-preview",
  get name() { return insightWords.t('seasonalBudget.seasonalBudgetDistribution'); },
  domain: "planning",
  requires: ["transactions", "accounts"],
  tags: ["Budget", "Seasonality"],
  get description() { return insightWords.t('seasonalBudget.spreadTypedAnnualBudgetUsing'); },
  help: {
    get scope() { return insightWords.t('seasonalBudget.suppliedPostedTransactionsExpenseCogs'); },
    method:
      "Monthly net debits become allocation weights. Floor each positive share to minor units; the last positive month receives the rounding remainder. Zero months receive zero.",
    get example() { return insightWords.t('seasonalBudget.januaryCosts100February300'); },
    get limits() { return insightWords.t('seasonalBudget.zeroAnnualPatternNegativeNet'); },
  },
  inputs: [
    numberInput("annualCents", "Annual budget (minor units)", 120000),
    numberInput("priorYear", "Prior pattern year", 2025, 2998, 1900),
    { kind: "account", key: "accountId", get label() { return insightWords.t('seasonalBudget.optionalExpenseAccount'); } },
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const annual = integer(inputs, "annualCents", 120000),
        year = integer(inputs, "priorYear", 2025, 1900, 2998),
        accountId = inputs.accountId;
      if (
        !validCustomReportPeriod({
          startDate: ctx.asOfDate,
          endDate: ctx.asOfDate,
        }) ||
        year >= Number(ctx.asOfDate.slice(0, 4))
      )
        throw new Error(
          insightWords.t('seasonalBudget.chooseCompletePriorCalendarYear'),
        );
      const eligible = (id: string) =>
        ctx.accounting.isExpense(id) || ctx.accounting.isCOGS(id);
      if (accountId !== undefined && typeof accountId !== "string")
        throw new Error(insightWords.t('seasonalBudget.chooseExpenseAccount'));
      if (
        accountId &&
        (!ctx.accounts.some((account) => account.id === accountId) ||
          !eligible(String(accountId)))
      )
        throw new Error(
          insightWords.t('seasonalBudget.selectedAccountMustBeExpense'),
        );
      const weights = Array<bigint>(12).fill(0n),
        source = new Set<string>();
      for (const tx of ctx.transactions) {
        if (!isPostable(tx)) continue;
        const date = transactionDate(tx);
        if (!date.startsWith(`${year}-`)) continue;
        if (!validCustomReportPeriod({ startDate: date, endDate: date }))
          throw new Error(
            insightWords.t('seasonalBudget.priorYearHistoryContainsInvalid'),
          );
        for (const line of tx.lines || []) {
          if (
            !eligible(line.accountId) ||
            (accountId && line.accountId !== accountId)
          )
            continue;
          const amount = lineAmount(line, tx, ctx.reportingCurrency);
          if (!Number.isSafeInteger(amount))
            throw new Error(
              insightWords.t('seasonalBudget.priorYearCostNotSafe'),
            );
          weights[Number(date.slice(5, 7)) - 1] += BigInt(amount);
          source.add(tx.id);
        }
      }
      if (weights.some((value) => value < 0n))
        throw new Error(
          insightWords.t('seasonalBudget.priorYearMonthHasNegative'),
        );
      const pattern = weights.map(safeMinor),
        allocations = allocateMinor(annual, pattern),
        rows = allocations.map((amount, index) => ({
          month: `${year + 1}-${String(index + 1).padStart(2, "0")}`,
          priorCostCents: pattern[index],
          budgetCents: amount,
        }));
      return {
        metrics: [
          {
            label: insightWords.t('seasonalBudget.annualAllocatedBudget'),
            value: formatCurrency(annual, ctx.reportingCurrency),
          },
        ],
        rows,
        sourceTransactionIds: [...source],
        charts: [
          {
            data: rows,
            config: {
              xKey: "month",
              yKeys: [
                {
                  key: "budgetCents",
                  name: insightWords.t('seasonalBudget.budgetMinorUnits'),
                  color: "#2563eb",
                  type: "bar",
                },
              ],
            },
          },
        ],
        insights: [
          "Only supplied history is used; unloaded months are not proven to have zero costs. Net expense weights include reversals and shared FX conversion. This preview never saves a budget.",
        ],
      };
    }),
};
