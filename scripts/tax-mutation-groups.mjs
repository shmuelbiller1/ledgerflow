/**
 * D-36 (rest): the other 82 files of src/lib/tax and src/lib/rules, in eight groups so each weekly Stryker job
 * (stryker.tax-d36.config.mjs, LF_TAX_MUTATION_SET=<group>) stays well inside its hour. `mutate` is the group's files;
 * `tests` are the suites that import them directly, plus the hand-worked tax-mutation-gold-d36-<group> suite. A
 * group's `break` may only go up. The mutants a group leaves on purpose (they change nothing that can be seen) are
 * named, with the reason, at the top of the gold suite that covers the file: for intl, see intl-tables,
 * intl-returns-edges and intl-eu.
 */

/** One path per line (a list, not a sentence). */
const files = text => text.trim().split(/\s+/);
/** A group: its gate (`break`, which may only go up), the files it mutates and the suites that run against them. */
const group = (breakAt, mutate, tests) => ({ break: breakAt, mutate: files(mutate), tests: files(tests) });

const IL_BOOKS_TESTS = `
  src/tests/con4-il-vat-frequency.test.ts
  src/tests/form-856.test.ts
  src/tests/form856-authority-csv.test.ts
  src/tests/form856-review-export.test.ts
  src/tests/israel102-review.test.ts
  src/tests/israeli-document-types.test.ts
  src/tests/israeli-identifiers.test.ts
  src/tests/pcn874-draft.test.ts
  src/tests/uniform-books-input.test.ts
  src/tests/uniform-structure-fixture.test.ts
  src/tests/uniform-structure-writer.test.ts
  src/tests/tax-mutation-gold-d36-il-books-docs.test.ts
  src/tests/tax-mutation-gold-d36-il-books-form856.test.ts
  src/tests/tax-mutation-gold-d36-il-books-input.test.ts
  src/tests/tax-mutation-gold-d36-il-books-reviews.test.ts
  src/tests/tax-mutation-gold-d36-il-books-uniform.test.ts
  src/tests/tax-mutation-gold-d36-il-books-uniform-edges.test.ts
  src/tests/tax-mutation-gold-d36-il-books-uniform-blanks.test.ts
`;

export const taxMutationGroups = {
  // the Israeli books exports run as two jobs over the same suites: together they took 41 minutes in one job
  'il-books-uniform': group(90, `
      src/lib/tax/uniformStructureWriter.ts
      src/lib/tax/uniformStructure.ts
      src/lib/tax/uniformBooksInput.ts
    `, IL_BOOKS_TESTS),
  'il-books-forms': group(90, `
      src/lib/tax/form856AuthorityCsv.ts
      src/lib/tax/form856ReviewExport.ts
      src/lib/tax/form856.ts
      src/lib/tax/israeliDocumentTypes.ts
      src/lib/tax/israel102Review.ts
      src/lib/tax/pcn874Draft.ts
      src/lib/tax/israeliIdentifiers.ts
    `, IL_BOOKS_TESTS),
  'rules-tools': group(90, `
      src/lib/rules/outcomeViewer.ts
      src/lib/rules/outcomeRuleSelection.ts
      src/lib/rules/coverage.ts
      src/lib/rules/sourceCheck.ts
      src/lib/rules/lint.ts
      src/lib/rules/packDiff.ts
      src/lib/rules/factSourcesSave.ts
      src/lib/rules/fromTaxProfiles.ts
    `, `
      src/tests/rules-untested-paths-d36.test.ts
      src/tests/rule-coverage.test.ts
      src/tests/rule-source-check.test.ts
      src/tests/rule-pack-lint.test.ts
      src/tests/rule-pack-diff.test.ts
      src/tests/rule-graph.test.ts
      src/tests/tax-mutation-gold-d36-rules-tools.test.ts
      src/tests/tax-mutation-gold-d36-rules-viewer.test.ts
      src/tests/tax-mutation-gold-d36-rules-viewer-edges.test.ts
      src/tests/tax-mutation-gold-d36-rules-audit.test.ts
    `),
  'rules-packs': group(90, `
      src/lib/rules/packs/shared.ts
      src/lib/rules/packs/usLocalRatePack.ts
      src/lib/rules/packs/index.ts
      src/lib/rules/packs/euReverseChargePack.ts
      src/lib/rules/packs/marketplacePack.ts
      src/lib/rules/packs/usSalesTaxHolidayPack.ts
      src/lib/rules/packs/ilWithholdingPack.ts
      src/lib/rules/packs/ukSchemesPack.ts
      src/lib/rules/packs/euVatPack.ts
      src/lib/rules/packs/productTaxabilityPack.ts
      src/lib/rules/packs/caFilingPack.ts
      src/lib/rules/packs/ilVatPack.ts
      src/lib/rules/packs/filingPack.ts
      src/lib/rules/packs/canadaVatPack.ts
      src/lib/rules/packs/ukVatPack.ts
      src/lib/rules/packs/registrationThresholdPack.ts
      src/lib/rules/packs/usNexusPack.ts
      src/lib/rules/packs/usSalesTaxPack.ts
    `, `
      src/tests/arch1-eu-membership-one-source.test.ts
      src/tests/ca-filing-calendar.test.ts
      src/tests/eu-reverse-charge.test.ts
      src/tests/il-eilat-area-facts.test.ts
      src/tests/il-import-services.test.ts
      src/tests/il-ny-tax-fixes.test.ts
      src/tests/il-osek-patur-ceilings.test.ts
      src/tests/il-vat-frequency.test.ts
      src/tests/il-withholding-defaults.test.ts
      src/tests/registration-thresholds.test.ts
      src/tests/rule-coverage.test.ts
      src/tests/rule-graph.test.ts
      src/tests/rule-pack-lint.test.ts
      src/tests/rules-untested-paths-d36.test.ts
      src/tests/tax-rule-packs.test.ts
      src/tests/uk-vat-schemes.test.ts
      src/tests/us-digital-taxability.test.ts
      src/tests/us-local-rate-pack.test.ts
      src/tests/us-marketplace-facilitator.test.ts
      src/tests/us-sales-tax-holiday-calendar.test.ts
      src/tests/us-sales-tax-holidays.test.ts
      src/tests/us-use-tax.test.ts
      src/tests/tax-mutation-gold-d36-rules-packs.test.ts
      src/tests/tax-mutation-gold-d36-rules-packs-sets.test.ts
      src/tests/tax-table-prints.test.ts
    `),
  'us-a': group(90, `
      src/lib/tax/usFederalPayroll.ts
      src/lib/tax/usSalesTaxHolidayCalendar.ts
      src/lib/tax/usSalesTaxHolidays.ts
      src/lib/tax/stateLocalRateImporters.ts
      src/lib/tax/salesTaxByPlace.ts
      src/lib/tax/gsaPerDiemImport.ts
      src/lib/tax/expenseRateTables.ts
      src/lib/tax/usProductTaxability.ts
    `, `
      src/tests/audit-py02-pub15t-2026.test.ts
      src/tests/audit-ut01-ut02-dated-use-tax.test.ts
      src/tests/expense-rate-tables.test.ts
      src/tests/gsa-per-diem-import.test.ts
      src/tests/il-ny-tax-fixes.test.ts
      src/tests/rules-untested-paths-d36.test.ts
      src/tests/state-local-rate-importers.test.ts
      src/tests/tax-rule-packs.test.ts
      src/tests/us-digital-taxability.test.ts
      src/tests/us-federal-payroll-golden.test.ts
      src/tests/us-local-rate-pack.test.ts
      src/tests/us-nexus-and-taxability.test.ts
      src/tests/us-sales-tax-holiday-calendar.test.ts
      src/tests/us-sales-tax-holidays.test.ts
      src/tests/tax-mutation-gold-d36-us-a.test.ts
      src/tests/tax-mutation-gold-d36-us-a-gsa.test.ts
      src/tests/tax-mutation-gold-d36-us-a-local-rates.test.ts
      src/tests/tax-mutation-gold-d36-us-a-rates.test.ts
      src/tests/tax-table-prints.test.ts
    `),
  'us-b': group(90, `
      src/lib/tax/usNexusWatch.ts
      src/lib/tax/usDigitalTaxability.ts
      src/lib/tax/usStateSalesTax.ts
      src/lib/tax/usNexus.ts
      src/lib/tax/usExemptionCertificates.ts
      src/lib/tax/usFilingCalendar.ts
      src/lib/tax/usInvoiceTax.ts
      src/lib/tax/usMileageRates.ts
      src/lib/tax/us1099Thresholds.ts
      src/lib/tax/usW2Review.ts
      src/lib/tax/us1099Preview.ts
      src/lib/tax/usTaxIdFormat.ts
      src/lib/tax/usMarketplaceFacilitator.ts
      src/lib/tax/certificateReminder.ts
    `, `
      src/tests/audit-ut01-ut02-dated-use-tax.test.ts
      src/tests/certificate-reminder.test.ts
      src/tests/expense-rate-tables.test.ts
      src/tests/golden-year-fixtures.test.ts
      src/tests/il-ny-tax-fixes.test.ts
      src/tests/tax-rule-packs.test.ts
      src/tests/us-digital-taxability.test.ts
      src/tests/us-exemption-certificates.test.ts
      src/tests/us-filing-calendar.test.ts
      src/tests/us-marketplace-facilitator.test.ts
      src/tests/us-mileage-rates.test.ts
      src/tests/us-nexus-and-taxability.test.ts
      src/tests/us-quarter-journey.test.ts
      src/tests/us-state-sales-tax.test.ts
      src/tests/us-tax-id-format.test.ts
      src/tests/us-use-tax.test.ts
      src/tests/us-w2-review.test.ts
      src/tests/us1099-preview.test.ts
      src/tests/tax-mutation-gold-d36-us-b.test.ts
      src/tests/tax-mutation-gold-d36-us-b-forms.test.ts
      src/tests/tax-table-prints.test.ts
    `),
  'il-tax': group(90, `
      src/lib/tax/ilForeignResidentServices.ts
      src/lib/tax/ilAdvanceTaxCalendar.ts
      src/lib/tax/ilSelfEmploymentNationalInsurance.ts
      src/lib/tax/ilAllocationReport.ts
      src/lib/tax/ilWithholdingDefaults.ts
      src/lib/tax/ilImportServices.ts
      src/lib/tax/ilVatFilingFrequency.ts
      src/lib/tax/ilOsekPaturThresholds.ts
      src/lib/tax/ilVatEquipment.ts
      src/lib/tax/ilVatRates.ts
    `, `
      src/tests/con4-il-vat-frequency.test.ts
      src/tests/il-advance-tax-calendar.test.ts
      src/tests/il-import-services.test.ts
      src/tests/il-osek-patur-ceilings.test.ts
      src/tests/il-self-employment-ni.test.ts
      src/tests/il-vat-areas.test.ts
      src/tests/il-vat-frequency.test.ts
      src/tests/il-withholding-defaults.test.ts
      src/tests/tax-rule-packs.test.ts
      src/tests/tax-mutation-gold-d36-il-tax.test.ts
      src/tests/tax-table-prints.test.ts
      src/tests/tax-mutation-gold-d36-il-foreign-resident.test.ts
      src/tests/tax-mutation-gold-d36-il-ni.test.ts
      src/tests/tax-mutation-gold-d36-il-advance.test.ts
      src/tests/tax-mutation-gold-d36-il-imports.test.ts
      src/tests/tax-mutation-gold-d36-il-osek.test.ts
      src/tests/tax-mutation-gold-d36-il-vat-frequency.test.ts
    `),
  'intl': group(90, `
      src/lib/tax/euTradeReports.ts
      src/lib/tax/returnsByRegistration.ts
      src/lib/tax/profile.ts
      src/lib/tax/ukVatSchemes.ts
      src/lib/tax/vatNumberFormat.ts
      src/lib/tax/caFilingCalendar.ts
      src/lib/tax/registrationThresholds.ts
      src/lib/tax/capability.ts
      src/lib/tax/entityFilings.ts
      src/lib/tax/taxCategories.ts
      src/lib/tax/taxSuggestions.ts
      src/lib/tax/ruleRateTable.ts
      src/lib/tax/filedReturns.ts
      src/lib/tax/taxTableLastDays.ts
    `, `
      src/tests/arch3-entity-filings-periods.test.ts
      src/tests/audit-ut01-ut02-dated-use-tax.test.ts
      src/tests/ca-filing-calendar.test.ts
      src/tests/con4-il-vat-frequency.test.ts
      src/tests/eg12-line-tax-record.test.ts
      src/tests/entity-filings.test.ts
      src/tests/il-ny-tax-fixes.test.ts
      src/tests/il-osek-patur-ceilings.test.ts
      src/tests/il-vat-foreign-currency-928.test.ts
      src/tests/il-vat-return-golden.test.ts
      src/tests/il-vat-return.test.ts
      src/tests/israel-month-journey.test.ts
      src/tests/registration-thresholds.test.ts
      src/tests/resolve-line-tax-properties.test.ts
      src/tests/resolve-line-tax.test.ts
      src/tests/retention-review.test.ts
      src/tests/rule-rate-table.test.ts
      src/tests/t08-late-changes.test.ts
      src/tests/t10-t11-eu-trade-reports.test.ts
      src/tests/tax-f01-f08-seam.test.ts
      src/tests/tax-mutation-gold.test.ts
      src/tests/tax-suggestions.test.ts
      src/tests/uk-vat-schemes.test.ts
      src/tests/us-nexus-and-taxability.test.ts
      src/tests/us-quarter-journey.test.ts
      src/tests/us-sales-tax-filing-dollars.test.ts
      src/tests/us-sales-tax-return.test.ts
      src/tests/vat-number-format.test.ts
      src/tests/tax-mutation-gold-d36-intl-returns.test.ts
      src/tests/tax-table-prints.test.ts
      src/tests/tax-mutation-gold-d36-intl-capability.test.ts
      src/tests/tax-mutation-gold-d36-intl-profile.test.ts
      src/tests/tax-mutation-gold-d36-intl-tables.test.ts
      src/tests/tax-mutation-gold-d36-intl-eu.test.ts
      src/tests/tax-mutation-gold-d36-intl-returns-edges.test.ts
    `),
};
