import type { AlgorithmDefinition } from "./types";
import { formatCurrency } from "../utils";
import { guardedPreview, integer, numberInput, safeMinor } from "./previewMath";
import { insightWords } from '../../locales/areas/insight-words';
export const PRICING_PREVIEW: AlgorithmDefinition = {
  id: "tiered-pricing-preview",
  get name() { return insightWords.t('pricingPreview.tieredVolumePricing'); },
  domain: "operations",
  requires: [],
  tags: ["Pricing", "Sales"],
  get description() { return insightWords.t('pricingPreview.compareGraduatedTierChargesVolume'); },
  help: {
    get scope() { return insightWords.t('pricingPreview.typedQuantityTwoCumulativeTier'); },
    get method() { return insightWords.t('pricingPreview.graduatedPricingChargesEachBand'); },
    get example() { return insightWords.t('pricingPreview.quantity15First10Units'); },
    get limits() { return insightWords.t('pricingPreview.wholeQuantitiesThreeBandsPre'); },
  },
  inputs: [
    numberInput("quantity", () => insightWords.t('pricingPreview.quantityWholeUnits'), 15, 1e9),
    numberInput("limit1", () => insightWords.t('pricingPreview.firstTierEndsAtQuantity'), 10, 1e9, 1),
    numberInput("limit2", () => insightWords.t('pricingPreview.secondTierEndsAtQuantity'), 100, 1e9, 2),
    numberInput("price1", () => insightWords.t('pricingPreview.firstTierUnitPriceMinorUnits'), 100),
    numberInput("price2", () => insightWords.t('pricingPreview.secondTierUnitPriceMinorUnits'), 80),
    numberInput("price3", () => insightWords.t('pricingPreview.thirdTierUnitPriceMinorUnits'), 60),
    {
      kind: "select",
      key: "method",
      get label() { return insightWords.t('pricingPreview.pricingMethod'); },
      defaultValue: "graduated",
      options: [
        { value: "graduated", get label() { return insightWords.t('pricingPreview.graduatedTiers'); } },
        { value: "volume", get label() { return insightWords.t('pricingPreview.volumePrice'); } },
      ],
    },
  ],
  compute: (ctx, inputs) =>
    guardedPreview(() => {
      const quantity = integer(inputs, "quantity", 15, 0, 1e9),
        limit1 = integer(inputs, "limit1", 10, 1, 1e9),
        limit2 = integer(inputs, "limit2", 100, 2, 1e9),
        prices = [
          integer(inputs, "price1", 100),
          integer(inputs, "price2", 80),
          integer(inputs, "price3", 60),
        ];
      if (limit2 <= limit1)
        throw new Error(insightWords.t('pricingPreview.secondTierLimitMustExceed'));
      const quantities = [
        Math.min(quantity, limit1),
        Math.min(Math.max(0, quantity - limit1), limit2 - limit1),
        Math.max(0, quantity - limit2),
      ];
      const graduated = safeMinor(
          quantities.reduce(
            (sum, units, index) => sum + BigInt(units) * BigInt(prices[index]),
            0n,
          ),
        ),
        selected = quantity <= limit1 ? 0 : quantity <= limit2 ? 1 : 2,
        volume = safeMinor(BigInt(quantity) * BigInt(prices[selected]));
      const method = inputs.method ?? "graduated";
      if (method !== "graduated" && method !== "volume")
        throw new Error(insightWords.t('pricingPreview.chooseGraduatedVolumePricing'));
      const rows = quantities.map((units, index) => ({
        tier: index + 1,
        units,
        unitPriceCents: prices[index],
        graduatedChargeCents: safeMinor(BigInt(units) * BigInt(prices[index])),
      }));
      return {
        metrics: [
          {
            label: insightWords.t('pricingPreview.selectedMethodTotal'),
            value: formatCurrency(
              method === "volume" ? volume : graduated,
              ctx.reportingCurrency,
            ),
          },
          {
            label: insightWords.t('pricingPreview.graduatedTotal'),
            value: formatCurrency(graduated, ctx.reportingCurrency),
          },
          {
            label: insightWords.t('pricingPreview.volumeTotal'),
            value: formatCurrency(volume, ctx.reportingCurrency),
          },
        ],
        charts: [],
        rows,
        insights: [
          insightWords.t('pricingPreview.volumePricingUsesTierAll', { selected: selected + 1, quantity }),
        ],
      };
    }),
};
