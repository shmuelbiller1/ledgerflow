import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import { guardedPreview, integer, numberInput, safeMinor } from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const STANDARD_COST_VARIANCE: AlgorithmDefinition = {
  id: "standard-cost-variance-preview",
  get name() { return insightWords.t('standardCostVariance.standardCostVariance'); },
  domain: "operations",
  requires: [],
  tags: ["Costs", "Variance"],
  get description() { return insightWords.t('standardCostVariance.splitActualVersusAllowedStandard'); },
  help: {
    get scope() { return insightWords.t('standardCostVariance.typedActualQuantityAllowedStandard'); },
    method:
      "Price variance = actual quantity × (actual price − standard price). Quantity variance = standard price × (actual quantity − allowed standard quantity). Their sum equals actual cost less allowed standard cost.",
    get example() { return insightWords.t('standardCostVariance.actual12Units110Allowed'); },
    get limits() { return insightWords.t('standardCostVariance.wholeMaterialQuantitiesOnlyStandard'); },
  },
  inputs: [
    numberInput("actualUnits", "Actual quantity (whole units)", 12, 1e9),
    numberInput(
      "standardUnits",
      "Allowed standard quantity (whole units)",
      10,
      1e9,
    ),
    numberInput("actualPriceCents", "Actual unit price (minor units)", 110),
    numberInput("standardPriceCents", "Standard unit price (minor units)", 100),
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const aq = BigInt(integer(inputs, "actualUnits", 12, 0, 1e9)),
        sq = BigInt(integer(inputs, "standardUnits", 10, 0, 1e9)),
        ap = BigInt(integer(inputs, "actualPriceCents", 110)),
        sp = BigInt(integer(inputs, "standardPriceCents", 100));
      const actual = safeMinor(aq * ap),
        standard = safeMinor(sq * sp),
        price = safeMinor(aq * (ap - sp)),
        quantity = safeMinor(sp * (aq - sq)),
        total = safeMinor(aq * ap - sq * sp);
      const rows = [
        { component: "Price", varianceCents: price },
        { component: "Quantity", varianceCents: quantity },
        { component: "Total", varianceCents: total },
      ].map((row) => ({
        ...row,
        interpretation:
          row.varianceCents > 0
            ? "Unfavorable"
            : row.varianceCents < 0
              ? "Favorable"
              : insightWords.t('standardCostVariance.standard'),
      }));
      return {
        metrics: [
          {
            label: insightWords.t('standardCostVariance.actualCost'),
            value: formatCurrency(actual, ctx.reportingCurrency),
          },
          {
            label: insightWords.t('standardCostVariance.allowedStandardCost'),
            value: formatCurrency(standard, ctx.reportingCurrency),
          },
          {
            label: insightWords.t('standardCostVariance.totalVariance'),
            value: formatCurrency(total, ctx.reportingCurrency),
          },
        ],
        charts: [],
        rows,
        insights: [
          "Price plus quantity variance equals total variance exactly. Standards and actual costs are scenario inputs, not saved stock valuations.",
        ],
      };
    }),
};
