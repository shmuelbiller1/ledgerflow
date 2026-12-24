import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import {
  guardedPreview,
  integer,
  numberInput,
  roundRatio,
} from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const PRODUCTION_DEPRECIATION: AlgorithmDefinition = {
  id: "units-production-preview",
  get name() { return insightWords.t('productionDepreciation.unitsProductionDepreciation'); },
  domain: "finance",
  requires: [],
  tags: ["Depreciation", "Preview"],
  get description() { return insightWords.t('productionDepreciation.previewDepreciationFromAssetCost'); },
  help: {
    get scope() { return insightWords.t('productionDepreciation.onlyTypedScenarioInputsWorkspace'); },
    get method() { return insightWords.t('productionDepreciation.depreciableBasisCostMinusSalvage'); },
    get example() { return insightWords.t('productionDepreciation.cost1001MinorUnits'); },
    get limits() { return insightWords.t('productionDepreciation.expectedLifetimeUnitsMustBe'); },
  },
  inputs: [
    numberInput("costCents", () => insightWords.t('depreciationConventions.assetCostMinorUnits'), 100001),
    numberInput("salvageCents", () => insightWords.t('depreciationConventions.salvageValueMinorUnits'), 1),
    numberInput("capacity", () => insightWords.t('productionDepreciation.expectedLifetimeUnits'), 10000, 1e9, 1),
    numberInput("priorUnits", () => insightWords.t('productionDepreciation.unitsProducedBeforeThisPeriod'), 0, 1e9),
    numberInput("units", () => insightWords.t('productionDepreciation.unitsProducedThisPeriod'), 1000, 1e9),
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const cost = integer(inputs, "costCents", 100001),
        salvage = integer(inputs, "salvageCents", 1);
      const capacity = integer(inputs, "capacity", 10000, 1, 1e9),
        before = integer(inputs, "priorUnits", 0, 0, 1e9),
        units = integer(inputs, "units", 1000, 0, 1e9);
      if (salvage > cost) throw new Error(insightWords.t('depreciationConventions.salvageCannotExceedAssetCost'));
      if (before + units > capacity)
        throw new Error(
          insightWords.t('productionDepreciation.priorCurrentUnitsExceedExpected'),
        );
      const basis = BigInt(cost - salvage),
        opening = roundRatio(basis * BigInt(before), BigInt(capacity)),
        closing = roundRatio(basis * BigInt(before + units), BigInt(capacity));
      return {
        metrics: [
          {
            label: insightWords.t('productionDepreciation.periodDepreciation'),
            value: formatCurrency(closing - opening, ctx.reportingCurrency),
          },
          {
            label: insightWords.t('productionDepreciation.closingBookValue'),
            value: formatCurrency(cost - closing, ctx.reportingCurrency),
          },
        ],
        charts: [],
        rows: [
          {
            units,
            openingDepreciationCents: opening,
            periodDepreciationCents: closing - opening,
            closingDepreciationCents: closing,
            closingBookValueCents: cost - closing,
          },
        ],
        insights: [
          insightWords.t('productionDepreciation.cumulativeRoundingKeepsCompleteProduction'),
        ],
      };
    }),
};
