import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import {
  allocateMinor,
  guardedPreview,
  integer,
  numberInput,
} from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const ALLOCATION_PREVIEW: AlgorithmDefinition = {
  id: "cost-allocation-preview",
  get name() { return insightWords.t('allocationPreview.costAllocationPercentageDriver'); },
  domain: "operations",
  requires: [],
  tags: ["Allocation", "Cost centres"],
  get description() { return insightWords.t('allocationPreview.allocateOneCostAcrossThree'); },
  help: {
    get scope() { return insightWords.t('allocationPreview.typedTotalWeightsOptionalAccount'); },
    method:
      "Each share is total × weight / sum of weights, floored to whole minor units. The last recipient with a positive weight receives the remaining units; zero-weight recipients receive zero.",
    get example() { return insightWords.t('allocationPreview.101MinorUnitCost50'); },
    get limits() { return insightWords.t('allocationPreview.threeRecipientsNonnegativeCostsTwo'); },
  },
  inputs: [
    numberInput("totalCents", "Total cost (minor units)", 101),
    {
      kind: "select",
      key: "method",
      get label() { return insightWords.t('allocationPreview.allocationMethod'); },
      defaultValue: "percentage",
      options: [
        { value: "percentage", get label() { return insightWords.t('allocationPreview.percentages'); } },
        { value: "driver", get label() { return insightWords.t('allocationPreview.driverCounts'); } },
      ],
    },
    ...["A", "B", "C"].flatMap((label, index) => [
      {
        kind: "number" as const,
        key: `weight${index + 1}`,
        get label() { return insightWords.t('allocationPreview.percentageDriverCount', { label }); },
        min: 0,
        max: 1e9,
        step: 0.01,
        defaultValue: [50, 30, 20][index],
      },
      {
        kind: "account" as const,
        key: `recipient${index + 1}`,
        get label() { return insightWords.t('allocationPreview.optionalAccountLabel', { label }); },
      },
    ]),
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const total = integer(inputs, "totalCents", 101),
        method = inputs.method ?? "percentage";
      if (method !== "percentage" && method !== "driver")
        throw new Error(insightWords.t('allocationPreview.choosePercentagesDriverCounts'));
      const weights = [50, 30, 20].map((fallback, index) => {
        const value = inputs[`weight${index + 1}`] ?? fallback;
        if (method === "driver")
          return integer(inputs, `weight${index + 1}`, fallback, 0, 1e9);
        if (
          typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > 100 ||
          // currency-fixed: ratio (a percentage with at most two decimals, not money)
          Math.abs(value * 100 - Math.round(value * 100)) > 1e-7 // currency-fixed: ratio (percent check)
        )
          throw new Error(
            insightWords.t('allocationPreview.eachPercentageMustBeBetween'),
          );
        return Math.round(value * 100); // currency-fixed: ratio (percent → hundredths of a percent)
      });
      if (
        method === "percentage" &&
        weights.reduce((sum, weight) => sum + weight, 0) !== 10000
      )
        throw new Error(insightWords.t('allocationPreview.allocationPercentagesMustTotalExactly'));
      const amounts = allocateMinor(total, weights),
        rows = amounts.map((amount, index) => {
          const accountId = inputs[`recipient${index + 1}`];
          if (accountId !== undefined && typeof accountId !== "string")
            throw new Error(insightWords.t('allocationPreview.chooseValidOptionalAccountLabel'));
          const account = accountId
            ? ctx.accounts.find((item) => item.id === accountId)
            : undefined;
          if (accountId && !account)
            throw new Error(
              insightWords.t('allocationPreview.selectedAccountLabelNotSupplied'),
            );
          return {
            recipient: account?.name || `Recipient ${["A", "B", "C"][index]}`,
            accountId: account?.id || "",
            weight:
              method === "percentage" ? weights[index] / 100 : weights[index],
            allocationCents: amount,
          };
        });
      return {
        metrics: [
          {
            label: insightWords.t('allocationPreview.allocatedTotal'),
            value: formatCurrency(total, ctx.reportingCurrency),
          },
        ],
        charts: [],
        rows,
        insights: [
          "The allocation adds up exactly to the entered total. Recipient labels, balances and saved rules are unchanged.",
        ],
      };
    }),
};
