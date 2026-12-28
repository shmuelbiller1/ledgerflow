/**
 * A-58: US state sales tax holidays as dated rules (PLAN §10). One rule per published window:
 * `validFrom`/`validTo` are the window itself, so a rule is in force exactly while the holiday
 * runs, and the effect carries the state's own bands with their per-item caps.
 *
 * The override replaces the state's rate rules only for a line that passes one band's cap — the
 * caps live in the effect because an item's price is not a fact the `when` conditions can see
 * (`SalesTaxHolidayEffect`, and `holidayItemAnswer()` as the reference application). Nothing here
 * posts, files or changes a rate outside the window; the qualifying-item lists in each source
 * govern which items a band covers, item by item.
 *
 * Windows this pack deliberately does not state are listed under `unmapped` (Texas' water-efficient
 * products holiday, Florida's disaster-preparedness and hunting/fishing/camping windows, and every
 * other state's holidays) so a person adds them from the state's own publication — never guessed.
 */
import { US_SALES_TAX_HOLIDAYS, type SalesTaxHolidayRow } from '../../../areas/tax/domain/tax/usSalesTaxHolidays';
import { rateRule, where, slug, type SalesTaxHolidayEffect, type TaxRulePack, type UnmappedRow } from './shared';
import { stateSalesRuleIds } from './productTaxabilityPack';
import { taxWords } from '../../../locales/areas/tax-words';

function holidayRule(row: SalesTaxHolidayRow) {
  return rateRule<SalesTaxHolidayEffect>({
    id: `us-holiday-${slug(row.id)}`,
    name: `${row.stateName} ${row.name} ${row.from.slice(0, 4)} (${row.from} to ${row.to})`,
    when: [where('country', ['US']), where('state', [row.state])],
    effect: {
      kind: 'sales-tax-holiday',
      holiday: row.id,
      bands: row.bands.map(band => ({
        id: band.id,
        label: band.label,
        capCents: band.capCents,
        capInclusive: band.capInclusive,
      })),
      note: taxWords.t('usSalesTaxHolidayPack.exemptOnlyLineInsideOne'),
    },
    // the holiday replaces the state's own rate for a qualifying line, during the window only
    combine: 'override',
    targets: stateSalesRuleIds(row.state, row.from),
    validFrom: row.from,
    validTo: row.to,
    source: row.source,
    status: 'calculation',
  });
}

export function usSalesTaxHolidayPack(): TaxRulePack {
  const unmapped: UnmappedRow[] = [
    {
      row: taxWords.t('usSalesTaxHolidayPack.txWaterEfficientProductsEnergy'),
      reason: taxWords.t('usSalesTaxHolidayPack.2026DatesMay2325'),
    },
    {
      row: taxWords.t('usSalesTaxHolidayPack.flDisasterPreparednessHolidaysTwo'),
      reason: taxWords.t('usSalesTaxHolidayPack.legislatureSetsBothWindowsEach'),
    },
    {
      row: taxWords.t('usSalesTaxHolidayPack.flHuntingFishingCampingSales'),
      reason: taxWords.t('usSalesTaxHolidayPack.newerFloridaWindow2025September'),
    },
    {
      row: taxWords.t('usSalesTaxHolidayPack.everyOtherStatesSalesTax'),
      reason: taxWords.t('usSalesTaxHolidayPack.109SrcLibTaxUssalestaxholidaycalendar'),
    },
  ];
  return {
    id: 'us-sales-tax-holidays',
    name: taxWords.t('usSalesTaxHolidayPack.usStateSalesTaxHolidays'),
    rules: US_SALES_TAX_HOLIDAYS.map(holidayRule),
    unmapped,
  };
}
