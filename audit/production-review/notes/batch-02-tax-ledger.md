# Batch 02: tax and ledger posting (33 files, 4,944 lines)

Status: **done**. Findings: PR-001, PR-002, PR-003, PR-007, PR-008, PR-009, PR-011, PR-012, PR-013, PR-014.

## Read in full

| File | Notes |
|---|---|
| `services/ledgerPost/postingKit.ts` | Browser posting host. Documents in `SERVER_POSTED` go to `/documents/:type/:id/post`; other entries go to `/transactions/bulk` with an idempotency key. |
| `services/ledgerPost/paymentPosting.ts` | Dead code (PR-011). The conversion path is correct. |
| `services/ledgerPost/deletePostings.ts` | Reverses live postings, skipping bad-debt entries. Checks the lock date. |
| `tax/ilVat.ts` | Areas. Eilat is modelled as a zero rate although the law makes it an exemption; the note says so. |
| `tax/israeliIdentifiers.ts` | Checksum is correct. Masks to the last 4 digits. |
| `tax/ilVatFilingFrequency.ts` | ₪1.5M band. Bimonthly due date is the 15th after the period ends. |
| `tax/ilAdvanceTaxCalendar.ts` | Due dates on a Friday or Saturday move to Sunday. `d+2` is safe because the day is always the 15th. |
| `tax/ilWithholdingDefaults.ts` | PR-009. |
| `tax/usNexus.ts` | PR-002, PR-003. NY uses "more than" for both tests and CT uses both tests; both correct. |
| `tax/usNexusWatch.ts` | Uses calendar-year windows for every state, which is an approximation (TX, NY and CT measure differently). Refuses books not kept in USD. |
| `tax/usFilingCalendar.ts` | The weekday arithmetic is correct. |
| `tax/certificateReminder.ts` | `mailto` is URI-encoded. |
| `tax/entityFilings.ts`, `tax/filedReturns.ts` | Thin wrappers. |
| `tax/usW2Review.ts` | Wage bases are correct. Exact cents are parsed with a regex. |
| `tax/israel102Review.ts` | Totals are kept within the safe-integer range. |
| `tax/usTaxIdFormat.ts` | SSN area, group and serial rules are correct. EIN prefixes are not checked, which is acceptable. |
| `tax/vatNumberFormat.ts` | PR-007, PR-008. |
| `tax/usExemptionCertificates.ts` | PR-001. |
| `tax/usSalesTaxHolidayCalendar.ts` | PR-012. |

## Read later in this batch (now complete)

| File | Notes |
|---|---|
| `tax/profile.ts` | PR-014. Validation is strict: two-letter country, at most 30 registrations, at most 500 label profiles. |
| `tax/taxSuggestions.ts` | Recency-weighted vote with a 180-day half-life. Ties are broken by tax code ID. Correct. |
| `tax/ruleRateTable.ts` | Wraps the rule packs. An `exclude` rule with no components returns `[]`, which means not taxed. Correct. |
| `tax/ilImportServices.ts` | The reference VAT is `round(amount × rate)` at the rate on the bill date. Bills in other currencies are skipped, not converted. |
| `tax/israeliDocumentTypes.ts` | Classification refuses to guess. |
| `tax/taxCategories.ts` | A blank category is treated as `general`. An unknown ID returns undefined, and the filter then excludes the item. |
| `tax/usDigitalTaxability.ts` | TX SaaS is `unclear` although its note gives the 80% data-processing rule. That is conservative but inconsistent; kept as a note, not a finding. |
| `tax/usMarketplaceFacilitator.ts` | Rows are asserted from 2026-01-01 only, and the note says so. |
| `tax/caFilingCalendar.ts` | PR-013. The GST/HST bands ($1.5M / $6M) are correct. |
| `tax/registrationThresholds.ts` (rest) | UK £90,000 from 2024-04-01, CA $30k quarter or four quarters, EU €10,000: all correct. |
| `tax/stateLocalRateImporters.ts` (rest) | TX and WA rates are decimals; NY, CA and CO are percentages. Identical rows are refused, conflicting rates are flagged, and overlapping WA ZIP+4 ranges are flagged. `readyForTaxCalculation: false` is always returned. |
| `tax/usSalesTaxHolidays.ts` (rest) | The cap is inclusive or exclusive per band. FL 2026 runs 20 Jul to 20 Aug; that date was not verified independently. |
| `tax/gsaPerDiemImport.ts` (L1-87) | Money is parsed with a strict regex and capped at $10,000. Season dates map to fiscal years by October. A month written as `"ma"` resolves to March. |

## Read in part

| File | Lines read |
|---|---|
| `tax/registrationThresholds.ts` | to L100 |
| `tax/stateLocalRateImporters.ts` | to L221. Rates are parsed with a strict regex and capped at 0-20%. The publication URL must be on the expected authority host. |
| `tax/usSalesTaxHolidays.ts` | to L183. TX and FL bands match the publications. |
| `tax/caFilingCalendar.ts` | the bands |
| `tax/gsaPerDiemImport.ts` | L88 onward. Rows that disagree are refused, and mixed fiscal years are refused. |

## Not yet read

None.
