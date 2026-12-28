/**
 * D-36: a print of every table and pack the five table-heavy mutation groups own (rules-packs, us-a, us-b, il-tax,
 * intl). Each exported table row, each rule of each pack and each zero-argument export's answer is reduced to a short
 * SHA-256 print and compared with src/tests/fixtures/tax-table-prints.json, so a changed rate, date, form name, note
 * or condition anywhere in them fails here and names the module, the export and the row (or rule id) that changed.
 *
 * A print is not a reviewed value: it only says the table is the one that was last read. When a table is changed on
 * purpose (a new year's rate, a corrected note), check the new row against its source, then refresh the prints with
 *   LF_REFRESH_TAX_TABLE_PRINTS=1 npx tsx --test src/tests/tax-table-prints.test.ts
 * and let the fixture's diff in the pull request show exactly which rows moved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import * as rules_packs_shared from '../lib/rules/packs/shared';
import * as rules_packs_usLocalRatePack from '../lib/rules/packs/usLocalRatePack';
import * as rules_packs_index from '../lib/rules/packs/index';
import * as rules_packs_euReverseChargePack from '../lib/rules/packs/euReverseChargePack';
import * as rules_packs_marketplacePack from '../lib/rules/packs/marketplacePack';
import * as rules_packs_usSalesTaxHolidayPack from '../lib/rules/packs/usSalesTaxHolidayPack';
import * as rules_packs_ilWithholdingPack from '../lib/rules/packs/ilWithholdingPack';
import * as rules_packs_ukSchemesPack from '../lib/rules/packs/ukSchemesPack';
import * as rules_packs_euVatPack from '../lib/rules/packs/euVatPack';
import * as rules_packs_productTaxabilityPack from '../lib/rules/packs/productTaxabilityPack';
import * as rules_packs_caFilingPack from '../lib/rules/packs/caFilingPack';
import * as rules_packs_ilVatPack from '../lib/rules/packs/ilVatPack';
import * as rules_packs_filingPack from '../lib/rules/packs/filingPack';
import * as rules_packs_canadaVatPack from '../lib/rules/packs/canadaVatPack';
import * as rules_packs_ukVatPack from '../lib/rules/packs/ukVatPack';
import * as rules_packs_registrationThresholdPack from '../lib/rules/packs/registrationThresholdPack';
import * as rules_packs_usNexusPack from '../lib/rules/packs/usNexusPack';
import * as rules_packs_usSalesTaxPack from '../lib/rules/packs/usSalesTaxPack';
import * as tax_usFederalPayroll from '../areas/tax/domain/tax/usFederalPayroll';
import * as tax_usSalesTaxHolidayCalendar from '../areas/tax/domain/tax/usSalesTaxHolidayCalendar';
import * as tax_usSalesTaxHolidays from '../areas/tax/domain/tax/usSalesTaxHolidays';
import * as tax_stateLocalRateImporters from '../areas/tax/domain/tax/stateLocalRateImporters';
import * as tax_salesTaxByPlace from '../areas/tax/domain/tax/salesTaxByPlace';
import * as tax_gsaPerDiemImport from '../areas/tax/domain/tax/gsaPerDiemImport';
import * as tax_expenseRateTables from '../areas/tax/domain/tax/expenseRateTables';
import * as tax_usProductTaxability from '../areas/tax/domain/tax/usProductTaxability';
import * as tax_usNexusWatch from '../areas/tax/domain/tax/usNexusWatch';
import * as tax_usDigitalTaxability from '../areas/tax/domain/tax/usDigitalTaxability';
import * as tax_usStateSalesTax from '../areas/tax/domain/tax/usStateSalesTax';
import * as tax_usNexus from '../areas/tax/domain/tax/usNexus';
import * as tax_usExemptionCertificates from '../areas/tax/domain/tax/usExemptionCertificates';
import * as tax_usFilingCalendar from '../areas/tax/domain/tax/usFilingCalendar';
import * as tax_usInvoiceTax from '../areas/tax/domain/tax/usInvoiceTax';
import * as tax_usMileageRates from '../areas/tax/domain/tax/usMileageRates';
import * as tax_us1099Thresholds from '../areas/tax/domain/tax/us1099Thresholds';
import * as tax_usW2Review from '../areas/tax/domain/tax/usW2Review';
import * as tax_us1099Preview from '../areas/tax/domain/tax/us1099Preview';
import * as tax_usTaxIdFormat from '../areas/tax/domain/tax/usTaxIdFormat';
import * as tax_usMarketplaceFacilitator from '../areas/tax/domain/tax/usMarketplaceFacilitator';
import * as tax_certificateReminder from '../areas/tax/domain/tax/certificateReminder';
import * as tax_ilForeignResidentServices from '../areas/tax/domain/tax/ilForeignResidentServices';
import * as tax_ilAdvanceTaxCalendar from '../areas/tax/domain/tax/ilAdvanceTaxCalendar';
import * as tax_ilSelfEmploymentNationalInsurance from '../areas/tax/domain/tax/ilSelfEmploymentNationalInsurance';
import * as tax_ilAllocationReport from '../areas/tax/domain/tax/ilAllocationReport';
import * as tax_ilWithholdingDefaults from '../areas/tax/domain/tax/ilWithholdingDefaults';
import * as tax_ilImportServices from '../areas/tax/domain/tax/ilImportServices';
import * as tax_ilVatFilingFrequency from '../areas/tax/domain/tax/ilVatFilingFrequency';
import * as tax_ilOsekPaturThresholds from '../areas/tax/domain/tax/ilOsekPaturThresholds';
import * as tax_ilVatEquipment from '../areas/tax/domain/tax/ilVatEquipment';
import * as tax_ilVatRates from '../areas/tax/domain/tax/ilVatRates';
import * as tax_euTradeReports from '../areas/tax/domain/tax/euTradeReports';
import * as tax_returnsByRegistration from '../areas/tax/domain/tax/returnsByRegistration';
import * as tax_profile from '../areas/tax/domain/tax/profile';
import * as tax_ukVatSchemes from '../areas/tax/domain/tax/ukVatSchemes';
import * as tax_vatNumberFormat from '../areas/tax/domain/tax/vatNumberFormat';
import * as tax_caFilingCalendar from '../areas/tax/domain/tax/caFilingCalendar';
import * as tax_registrationThresholds from '../areas/tax/domain/tax/registrationThresholds';
import * as tax_capability from '../lib/tax/capability';
import * as tax_entityFilings from '../areas/tax/domain/tax/entityFilings';
import * as tax_taxCategories from '../areas/tax/domain/tax/taxCategories';
import * as tax_taxSuggestions from '../areas/tax/domain/tax/taxSuggestions';
import * as tax_ruleRateTable from '../areas/tax/domain/tax/ruleRateTable';
import * as tax_filedReturns from '../areas/tax/domain/tax/filedReturns';
import * as tax_taxTableLastDays from '../areas/tax/domain/tax/taxTableLastDays';

const MODULES: Record<string, Record<string, unknown>> = {
  'src/lib/rules/packs/shared.ts': rules_packs_shared,
  'src/lib/rules/packs/usLocalRatePack.ts': rules_packs_usLocalRatePack,
  'src/lib/rules/packs/euReverseChargePack.ts': rules_packs_euReverseChargePack,
  'src/lib/rules/packs/marketplacePack.ts': rules_packs_marketplacePack,
  'src/lib/rules/packs/usSalesTaxHolidayPack.ts': rules_packs_usSalesTaxHolidayPack,
  'src/lib/rules/packs/ilWithholdingPack.ts': rules_packs_ilWithholdingPack,
  'src/lib/rules/packs/ukSchemesPack.ts': rules_packs_ukSchemesPack,
  'src/lib/rules/packs/euVatPack.ts': rules_packs_euVatPack,
  'src/lib/rules/packs/productTaxabilityPack.ts': rules_packs_productTaxabilityPack,
  'src/lib/rules/packs/caFilingPack.ts': rules_packs_caFilingPack,
  'src/lib/rules/packs/ilVatPack.ts': rules_packs_ilVatPack,
  'src/lib/rules/packs/filingPack.ts': rules_packs_filingPack,
  'src/lib/rules/packs/canadaVatPack.ts': rules_packs_canadaVatPack,
  'src/lib/rules/packs/ukVatPack.ts': rules_packs_ukVatPack,
  'src/lib/rules/packs/registrationThresholdPack.ts': rules_packs_registrationThresholdPack,
  'src/lib/rules/packs/usNexusPack.ts': rules_packs_usNexusPack,
  'src/lib/rules/packs/usSalesTaxPack.ts': rules_packs_usSalesTaxPack,
  'src/areas/tax/domain/tax/usFederalPayroll.ts': tax_usFederalPayroll,
  'src/areas/tax/domain/tax/usSalesTaxHolidayCalendar.ts': tax_usSalesTaxHolidayCalendar,
  'src/areas/tax/domain/tax/usSalesTaxHolidays.ts': tax_usSalesTaxHolidays,
  'src/areas/tax/domain/tax/stateLocalRateImporters.ts': tax_stateLocalRateImporters,
  'src/areas/tax/domain/tax/salesTaxByPlace.ts': tax_salesTaxByPlace,
  'src/areas/tax/domain/tax/gsaPerDiemImport.ts': tax_gsaPerDiemImport,
  'src/areas/tax/domain/tax/expenseRateTables.ts': tax_expenseRateTables,
  'src/areas/tax/domain/tax/usProductTaxability.ts': tax_usProductTaxability,
  'src/areas/tax/domain/tax/usNexusWatch.ts': tax_usNexusWatch,
  'src/areas/tax/domain/tax/usDigitalTaxability.ts': tax_usDigitalTaxability,
  'src/areas/tax/domain/tax/usStateSalesTax.ts': tax_usStateSalesTax,
  'src/areas/tax/domain/tax/usNexus.ts': tax_usNexus,
  'src/areas/tax/domain/tax/usExemptionCertificates.ts': tax_usExemptionCertificates,
  'src/areas/tax/domain/tax/usFilingCalendar.ts': tax_usFilingCalendar,
  'src/areas/tax/domain/tax/usInvoiceTax.ts': tax_usInvoiceTax,
  'src/areas/tax/domain/tax/usMileageRates.ts': tax_usMileageRates,
  'src/areas/tax/domain/tax/us1099Thresholds.ts': tax_us1099Thresholds,
  'src/areas/tax/domain/tax/usW2Review.ts': tax_usW2Review,
  'src/areas/tax/domain/tax/us1099Preview.ts': tax_us1099Preview,
  'src/areas/tax/domain/tax/usTaxIdFormat.ts': tax_usTaxIdFormat,
  'src/areas/tax/domain/tax/usMarketplaceFacilitator.ts': tax_usMarketplaceFacilitator,
  'src/areas/tax/domain/tax/certificateReminder.ts': tax_certificateReminder,
  'src/areas/tax/domain/tax/ilForeignResidentServices.ts': tax_ilForeignResidentServices,
  'src/areas/tax/domain/tax/ilAdvanceTaxCalendar.ts': tax_ilAdvanceTaxCalendar,
  'src/areas/tax/domain/tax/ilSelfEmploymentNationalInsurance.ts': tax_ilSelfEmploymentNationalInsurance,
  'src/areas/tax/domain/tax/ilAllocationReport.ts': tax_ilAllocationReport,
  'src/areas/tax/domain/tax/ilWithholdingDefaults.ts': tax_ilWithholdingDefaults,
  'src/areas/tax/domain/tax/ilImportServices.ts': tax_ilImportServices,
  'src/areas/tax/domain/tax/ilVatFilingFrequency.ts': tax_ilVatFilingFrequency,
  'src/areas/tax/domain/tax/ilOsekPaturThresholds.ts': tax_ilOsekPaturThresholds,
  'src/areas/tax/domain/tax/ilVatEquipment.ts': tax_ilVatEquipment,
  'src/areas/tax/domain/tax/ilVatRates.ts': tax_ilVatRates,
  'src/areas/tax/domain/tax/euTradeReports.ts': tax_euTradeReports,
  'src/areas/tax/domain/tax/returnsByRegistration.ts': tax_returnsByRegistration,
  'src/areas/tax/domain/tax/profile.ts': tax_profile,
  'src/areas/tax/domain/tax/ukVatSchemes.ts': tax_ukVatSchemes,
  'src/areas/tax/domain/tax/vatNumberFormat.ts': tax_vatNumberFormat,
  'src/areas/tax/domain/tax/caFilingCalendar.ts': tax_caFilingCalendar,
  'src/areas/tax/domain/tax/registrationThresholds.ts': tax_registrationThresholds,
  'src/lib/tax/capability.ts': tax_capability,
  'src/areas/tax/domain/tax/entityFilings.ts': tax_entityFilings,
  'src/areas/tax/domain/tax/taxCategories.ts': tax_taxCategories,
  'src/areas/tax/domain/tax/taxSuggestions.ts': tax_taxSuggestions,
  'src/areas/tax/domain/tax/ruleRateTable.ts': tax_ruleRateTable,
  'src/areas/tax/domain/tax/filedReturns.ts': tax_filedReturns,
  'src/areas/tax/domain/tax/taxTableLastDays.ts': tax_taxTableLastDays,
  'src/lib/rules/packs/index.ts': rules_packs_index,
};
const FIXTURE = 'src/tests/fixtures/tax-table-prints.json';
const WHOLE = new Set(['allTaxRules', 'unmappedTaxRows']);

/** RegExps, sets and maps print by their content (plain JSON would make them all `{}`). */
const canonical = (value: unknown) => JSON.stringify(value, (_key, v: unknown) =>
  v instanceof RegExp ? `/${v.source}/${v.flags}` : v instanceof Set ? [...v] : v instanceof Map ? [...v] : typeof v === 'function' ? `function ${(v as { name: string }).name}` : v) ?? 'undefined';
const print = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 10);

interface Pack { id: string; name: string; rules: Array<{ id: string }>; unmapped: unknown[] }
const isPack = (v: unknown): v is Pack => Boolean(v) && typeof v === 'object' && Array.isArray((v as Pack).rules) && Array.isArray((v as Pack).unmapped) && typeof (v as Pack).id === 'string';
const packPrints = (p: Pack) => ({ id: p.id, name: p.name, rules: Object.fromEntries(p.rules.map(r => [r.id, print(r)])), unmapped: p.unmapped.map(print) });

/** One export: a pack by rule id, a list row by row, a record key by key, anything else whole. */
function exportPrints(value: unknown): unknown {
  if (isPack(value)) return packPrints(value);
  // a list of packs (taxRulePacks) prints one print per pack: each pack is printed rule by rule under its own module
  if (Array.isArray(value)) return value.map(print);
  if (value && typeof value === 'object' && !(value instanceof RegExp) && !(value instanceof Set) && !(value instanceof Map)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, print(v)]));
  }
  return print(value);
}

/** An export re-exported by another module (packs/index.ts, listed last, re-exports every pack) is printed once, where it is first met. */
function modulePrints(module: Record<string, unknown>, seen: Set<unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(module).sort()) {
    const value = module[name];
    if (seen.has(value)) continue;
    seen.add(value);
    if (typeof value !== 'function') out[name] = exportPrints(value);
    // a function that needs no argument answers from the tables alone (a pack, a list of years, the table's own check)
    else if (value.length === 0) {
      const answer = (value as () => unknown)();
      // every rule and every unmapped row of every pack, gathered: their rows are printed with their packs
      out[`${name}()`] = WHOLE.has(name) ? print(answer) : exportPrints(answer);
    }
  }
  return out;
}

test('D-36: every table, pack and table answer of the five table groups is the one last read', () => {
  const seen = new Set<unknown>();
  const now = Object.fromEntries(Object.entries(MODULES).map(([file, module]) => [file, modulePrints(module, seen)]));
  if (process.env.LF_REFRESH_TAX_TABLE_PRINTS === '1') writeFileSync(FIXTURE, `${JSON.stringify(now, null, 1)}\n`);
  const stored = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored), Object.keys(now), 'the fixture lists exactly these modules');
  for (const file of Object.keys(now)) {
    assert.deepEqual(now[file], stored[file], `${file} changed: check each changed row against its source, then refresh the prints (see the top of this file)`);
  }
});
