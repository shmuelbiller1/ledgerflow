import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import {
  allocateMinor,
  guardedPreview,
  integer,
  numberInput,
} from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const DEPRECIATION_CONVENTIONS: AlgorithmDefinition = {
  id: "depreciation-conventions-preview",
  get name() { return insightWords.t('depreciationConventions.depreciationConventions'); },
  domain: "finance",
  requires: [],
  tags: ["Depreciation", "Planning"],
  get description() { return insightWords.t('depreciationConventions.compareStraightLineCalendarYear'); },
  help: {
    get scope() { return insightWords.t('depreciationConventions.typedCostSalvageServiceYear'); },
    method:
      "Spread cost less salvage over useful-life months. Full month includes the service month; half month includes half of it; half year uses six first-year months; mid-quarter uses the midpoint of the service quarter. The final year takes the rounding remainder.",
    get example() { return insightWords.t('depreciationConventions.1200MinorUnitBasis'); },
    get limits() { return insightWords.t('depreciationConventions.calendarYearsStraightLineDepreciation'); },
  },
  inputs: [
    numberInput("costCents", "Asset cost (minor units)", 120000),
    numberInput("salvageCents", "Salvage value (minor units)", 0),
    numberInput("lifeYears", "Useful life (years)", 5, 100, 1),
    numberInput("serviceYear", "Service year", 2026, 2899, 1900),
    numberInput("serviceMonth", "Service month (1–12)", 4, 12, 1),
    {
      kind: "select",
      key: "convention",
      get label() { return insightWords.t('depreciationConventions.convention'); },
      defaultValue: "full-month",
      options: [
        { value: "full-month", get label() { return insightWords.t('depreciationConventions.fullMonth'); } },
        { value: "half-month", get label() { return insightWords.t('depreciationConventions.halfMonth'); } },
        { value: "half-year", get label() { return insightWords.t('depreciationConventions.halfYear'); } },
        { value: "mid-quarter", get label() { return insightWords.t('depreciationConventions.midQuarter'); } },
      ],
    },
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const cost = integer(inputs, "costCents", 120000),
        salvage = integer(inputs, "salvageCents", 0),
        life = integer(inputs, "lifeYears", 5, 1, 100),
        year = integer(inputs, "serviceYear", 2026, 1900, 2899),
        month = integer(inputs, "serviceMonth", 4, 1, 12);
      if (salvage > cost) throw new Error(insightWords.t('depreciationConventions.salvageCannotExceedAssetCost'));
      const convention = inputs.convention ?? "full-month";
      const first =
        convention === "full-month"
          ? (13 - month) * 2
          : convention === "half-month"
            ? (13 - month) * 2 - 1
            : convention === "half-year"
              ? 12
              : convention === "mid-quarter"
                ? 21 - Math.floor((month - 1) / 3) * 6
                : 0;
      if (!first)
        throw new Error(insightWords.t('depreciationConventions.chooseSupportedDepreciationConvention'));
      let remaining = life * 24;
      const weights: number[] = [];
      while (remaining > 0) {
        const weight = Math.min(remaining, weights.length ? 24 : first);
        weights.push(weight);
        remaining -= weight;
      }
      let book = cost;
      const amounts = allocateMinor(cost - salvage, weights),
        rows = amounts.map((amount, index) => {
          book -= amount;
          return {
            year: year + index,
            months: weights[index] / 2,
            depreciationCents: amount,
            closingBookValueCents: book,
          };
        });
      return {
        metrics: [
          {
            label: insightWords.t('depreciationConventions.totalDepreciation'),
            value: formatCurrency(cost - salvage, ctx.reportingCurrency),
          },
          {
            label: insightWords.t('depreciationConventions.finalBookValue'),
            value: formatCurrency(book, ctx.reportingCurrency),
          },
        ],
        rows,
        charts: [
          {
            data: rows,
            config: {
              xKey: "year",
              yKeys: [
                {
                  key: "depreciationCents",
                  color: "#2563eb",
                  name: insightWords.t('depreciationConventions.depreciationMinorUnits'),
                  type: "bar",
                },
              ],
            },
          },
        ],
        insights: [
          "Full useful-life basis is allocated exactly; the final calendar year receives rounding residue. Calendar-year straight-line preview only; nothing is posted.",
        ],
      };
    }),
};
