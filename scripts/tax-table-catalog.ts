import type { TableSpec } from './tax-table-validation';
/** Explicit units and business identities; rows are imported, never copied or changed. */
export const TAX_TABLES: readonly TableSpec[] = [
  {
    "file": "caFilingCalendar.ts",
    "name": "CA_FILING_CALENDAR",
    "keys": [
      "tax",
      "province?",
      "frequency"
    ]
  },
  {
    "file": "caSalesTax.ts",
    "name": "CA_SALES_TAX",
    "keys": [
      "province",
      "kind"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "euVat.ts",
    "name": "EU_VAT_RATES",
    "keys": [
      "country",
      "kind",
      "appliesTo?"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "ilAdvanceTaxCalendar.ts",
    "name": "IL_ADVANCE_TAX_SCHEDULE",
    "keys": [
      "frequency"
    ]
  },
  {
    "file": "ilAllocation.ts",
    "name": "IL_ALLOCATION_THRESHOLD",
    "keys": [],
    "amounts": [
      "rate"
    ]
  },
  {
    "file": "ilVat.ts",
    "name": "IL_VAT_SPECIAL_AREAS",
    "keys": [
      "area"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "ilSelfEmploymentNationalInsurance.ts",
    "name": "IL_SELF_EMPLOYMENT_NI_ROWS",
    "keys": [],
    "amounts": [
      "minMonthlyIncomeCents",
      "reducedBandCeilingCents",
      "maxMonthlyIncomeCents",
      "publishedMinMonthlyAdvanceCents?",
      "publishedMaxMonthlyAdvanceCents?",
      "averageMonthlyWageCents?"
    ]
  },
  {
    "file": "ilOsekPaturThresholds.ts",
    "name": "IL_OSEK_PATUR_CEILINGS",
    "keys": [],
    "amounts": [
      "ceilingCents"
    ],
    "mode": "year"
  },
  {
    "file": "ilVatRates.ts",
    "name": "IL_VAT_STANDARD",
    "keys": [],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "ilVatFilingFrequency.ts",
    "name": "IL_VAT_REPORT_FREQUENCY",
    "keys": [
      "frequency"
    ]
  },
  {
    "file": "ilWithholdingDefaults.ts",
    "name": "IL_WITHHOLDING_DEFAULTS",
    "keys": [
      "paymentType",
      "residence",
      "payeeKind?"
    ],
    "percentages": [
      "ratePercent"
    ]
  },
  {
    "file": "registrationThresholds.ts",
    "name": "REGISTRATION_THRESHOLDS",
    "keys": [
      "scheme",
      "window"
    ],
    "amounts": [
      "thresholdCents"
    ]
  },
  {
    "file": "ukVat.ts",
    "name": "UK_VAT_RATES",
    "keys": [
      "kind",
      "appliesTo?"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "ukVatSchemes.ts",
    "name": "UK_FRS_CATEGORIES",
    "keys": [
      "category"
    ],
    "percentages": [
      "percent"
    ]
  },
  {
    "file": "ukVatSchemes.ts",
    "name": "UK_VAT_SCHEME_THRESHOLDS",
    "keys": [
      "id"
    ],
    "amounts": [
      "thresholdCents"
    ]
  },
  {
    "file": "us1099Thresholds.ts",
    "name": "US_1099_THRESHOLDS",
    "keys": [
      "kind",
      "form"
    ],
    "amounts": [
      "thresholdCents"
    ]
  },
  {
    "file": "us1099Preview.ts",
    "name": "US1099_THRESHOLDS",
    "keys": [],
    "amounts": [
      "necCents",
      "miscOrdinaryCents"
    ]
  },
  {
    "file": "usDigitalTaxability.ts",
    "name": "US_DIGITAL_TAXABILITY",
    "keys": [
      "state",
      "subtype"
    ],
    "fractions": [
      "rate?"
    ]
  },
  {
    "file": "usExemptionCertificates.ts",
    "name": "US_EXEMPTION_CERTIFICATE_TYPES",
    "keys": [
      "id"
    ]
  },
  {
    "file": "usExemptionCertificates.ts",
    "name": "SST_MEMBER_ROW",
    "keys": [],
    "mode": "metadata"
  },
  {
    "file": "usFilingCalendar.ts",
    "name": "US_FILING_CALENDAR",
    "keys": [
      "state"
    ]
  },
  {
    "file": "usMarketplaceFacilitator.ts",
    "name": "US_MARKETPLACE_FACILITATORS",
    "keys": [
      "state"
    ]
  },
  {
    "file": "usNexus.ts",
    "name": "US_NEXUS_THRESHOLDS",
    "keys": [
      "state"
    ]
  },
  {
    "file": "usProductTaxability.ts",
    "name": "US_PRODUCT_TAXABILITY",
    "keys": [
      "state",
      "category"
    ],
    "fractions": [
      "rate?"
    ]
  },
  {
    "file": "usProductTaxability.ts",
    "name": "US_PRODUCT_TAXABILITY_HISTORY",
    "keys": [
      "state",
      "category"
    ],
    "fractions": [
      "rate?"
    ]
  },
  {
    "file": "usSalesTaxHolidayCalendar.ts",
    "name": "US_SALES_TAX_HOLIDAY_CALENDAR",
    "keys": [
      "state",
      "name"
    ],
    "mode": "holiday"
  },
  {
    "file": "usSalesTaxHolidays.ts",
    "name": "US_SALES_TAX_HOLIDAYS",
    "keys": [
      "state",
      "name",
      "bandId"
    ],
    "amounts": [
      "capCents"
    ],
    "mode": "holiday"
  },
  {
    "file": "usStateSalesTax.ts",
    "name": "US_STATE_SALES_TAX",
    "keys": [
      "state"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "usStateSalesTax.ts",
    "name": "US_STATE_SALES_TAX_HISTORY",
    "keys": [
      "state"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "usStateSalesTax.ts",
    "name": "US_STATE_SALES_TAX_DATED",
    "keys": [
      "state"
    ],
    "fractions": [
      "rate"
    ]
  },
  {
    "file": "usW2Review.ts",
    "name": "US_W2_REVIEW_YEARS",
    "keys": [],
    "amounts": [
      "socialSecurityWageBaseCents"
    ],
    "mode": "year"
  },
  {
    "file": "vatNumberFormat.ts",
    "name": "VAT_COUNTRY_FORMATS",
    "keys": [
      "country"
    ],
    "mode": "reference"
  },
  {
    "file": "usMileageRates.ts",
    "name": "US_MILEAGE_RATES",
    "keys": [],
    "amounts": [
      "rateCentsPerMile"
    ]
  },
  {
    "file": "expenseRateTables.ts",
    "name": "MILEAGE_RATE_ROWS",
    "keys": [
      "country",
      "vehicle"
    ],
    "amounts": [
      "rateThousandths"
    ]
  },
  {
    "file": "expenseRateTables.ts",
    "name": "PER_DIEM_ROWS",
    "keys": [
      "country",
      "area"
    ],
    "amounts": [
      "dailyCents"
    ]
  },
  {
    "file": "usFederalPayroll.ts",
    "name": "US_FICA_FUTA_HISTORY",
    "keys": [],
    "amounts": [
      "socialSecurityWageBaseCents",
      "futaWageBaseCents"
    ],
    "percentages": [
      "socialSecurityEmployeeRate",
      "socialSecurityEmployerRate",
      "medicareEmployeeRate",
      "medicareEmployerRate",
      "additionalMedicareRate",
      "futaGrossRate",
      "futaMaxCredit",
      "futaEffectiveRate"
    ]
  },
  {
    "file": "usFederalPayroll.ts",
    "name": "US_FEDERAL_WITHHOLDING_ANNUAL",
    "keys": [
      "filingStatus",
      "rateTier"
    ],
    "amounts": [
      "standardDeductionAdjustmentCents"
    ]
  }
];
/** Non-table modules are classified so a newly added module cannot silently escape review. */
export const NON_TABLE_MODULES: Readonly<Record<string, string>> = {
  "purchaseTax.ts": "ANY-10: decides from the saved tax profile and the bill whether the tax on a purchase can be claimed back; no rates and no embedded dated source table.",
  "capability.ts": "C-55 / C-60: UI capability-status vocabulary and declared-vs-verified profile fact counter; no embedded dated source table.",
  "gsaPerDiemImport.ts": "A-107: parses the GSA fiscal-year per diem file the person imports and converts it to dated PerDiemRows at runtime (every produced row carries the GSA source and the import day); no embedded dated source table.",
  "taxTableLastDays.ts": "A-295: the last covered day of each dated tax table family (worked out from the tables themselves; src/tests/a295-stale-tax-tables.test.tsx pins each day to its rows), used to warn that a table needs updating; no embedded dated rate or source table.",
  "euTradeReports.ts": "T-10 / T-11: builds the EC Sales List and Intrastat from saved documents, parties and items; the EU member list comes from euVat.ts (already a table); no embedded dated source table.",
  "certificateReminder.ts": "C-83: drafts the reminder letter for a customer\u2019s saved tax certificate from the record itself; no embedded dated source table.",
  "entityFilings.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "filedReturns.ts": "Picks a saved filed tax return for a period; no embedded dated source table.",
  "form856.ts":"Calculation, review, profile or document helper; no embedded dated source table.",
  "form856AuthorityCsv.ts": "E-17: writes the Tax Authority record-60 field-order CSV from recorded payments; its constant is the published fixed-width layout (column positions, widths and labels), not a dated rate or source table.",
  "uniformStructure.ts": "E-54: research fixture transcribing the Tax Authority Uniform Structure (v1.31) fixed-width record layouts (field numbers, widths, kinds) plus a typed sample fixture; no embedded dated rate or source table.",
  "uniformStructureWriter.ts": "E-33: writes INI.TXT and BKMVDATA.TXT from a typed fixture — fixed-width formatters and record builders; its constants are the published layout widths, not a dated rate or source table.",
  "uniformBooksInput.ts": "E-33: assembles the writer's input from the recorded books (journal, chart, documents, payments); calculation helper, no embedded dated source table.",
  "form856ReviewExport.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "ilAllocationReport.ts": "C-62: builds the Israeli allocation-number working paper by calling ilAllocation.ts (which owns IL_ALLOCATION_THRESHOLD); no embedded dated source table.",
  "ilImportServices.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "ilForeignResidentServices.ts": "A-164: evaluates Israel VAT Law §30(a)(5)/§30(c)/Reg. §12A zero-rating on services to foreign residents using IL_VAT_STANDARD from ilVatRates.ts; no embedded dated source table.",
  "ilVatReturn.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "ilVatEquipment.ts": "Classifies saved purchases as equipment for the VAT report from their accounts; no embedded dated source table.",
  "israel102Review.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "israeliDocumentTypes.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "israeliIdentifiers.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "pcn874Draft.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "profile.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "returnsByRegistration.ts": "C-44 / C-59: read-only per-registration return status and box builder calling ilVatReturn and usSalesTaxReturn; no embedded dated source table.",
  "resolveLineTax.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "ruleRateTable.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "salesTaxByPlace.ts": "C-45: groups posted invoice and credit-note tax breakdowns by country/state/county/city; no embedded dated source table.",
  "stateLocalRateImporters.ts": "Import-time validation of supplied local-rate publications; no embedded legal rows.",
  "taxCategories.ts": "Application vocabulary, not a dated legal schedule.",
  "taxSuggestions.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "usInvoiceTax.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "usNexusWatch.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "usSalesTaxReturn.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "usTaxIdFormat.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "usUseTax.ts": "Calculation, review, profile or document helper; no embedded dated source table.",
  "withholding.ts": "Calculation, review, profile or document helper; no embedded dated source table."
};
