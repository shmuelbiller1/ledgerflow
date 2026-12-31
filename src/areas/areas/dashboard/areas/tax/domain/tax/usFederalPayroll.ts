/**
 * US Federal Payroll Tax Tables and Calculation Helpers (docs/PLAN.md US-5, Task D-15 / D-18).
 *
 * Implements IRS Publication 15-T (Federal Income Tax Withholding Methods) percentage-method
 * tables for Form W-4 (2020 or later), Social Security (OASDI) wage base and rates, Medicare
 * hospital insurance (HI) including Additional Medicare Tax, and Federal Unemployment Tax (FUTA).
 *
 * All rate tables carry `validFrom`, `validTo`, and authoritative IRS / SSA sources.
 * Pure math and lookup data; calculations produce integer cents.
 */

export type UsPayrollFilingStatus =
  | 'single' // Single or Married Filing Separately
  | 'married_filing_jointly'
  | 'head_of_household';

export type UsPayFrequency =
  | 'weekly'
  | 'biweekly'
  | 'semimonthly'
  | 'monthly'
  | 'annually';

export interface TaxBracket {
  overCents: number;
  baseTaxCents: number;
  rate: number; // percentage, e.g. 10, 12, 22, 24, 32, 35, 37
}

export interface FederalWithholdingTableEntry {
  validFrom: string;
  validTo?: string;
  filingStatus: UsPayrollFilingStatus;
  rateTier: 'standard' | 'higher';
  step2Checked: boolean;
  standardDeductionAdjustmentCents: number; // Worksheet 1A standard deduction adjustment
  brackets: TaxBracket[];
  source: { authority: string; url: string; title: string; retrieved: string };
}

export interface FicaRates {
  validFrom: string;
  validTo?: string;
  socialSecurityWageBaseCents: number;
  socialSecurityEmployeeRate: number; // 6.2%
  socialSecurityEmployerRate: number; // 6.2%
  medicareEmployeeRate: number; // 1.45%
  medicareEmployerRate: number; // 1.45%
  additionalMedicareThresholdCents: {
    single: number; // $200,000 (IRC § 3102(f)(1) / IRS Pub 15: employer withholding threshold for all employees)
    married_filing_jointly: number; // $250,000 (Individual 1040 reconciliation threshold)
    married_filing_separately: number; // $125,000 (Individual 1040 reconciliation threshold)
    head_of_household: number; // $200,000 (Individual 1040 reconciliation threshold)
  };
  additionalMedicareRate: number; // 0.9%
  futaWageBaseCents: number; // $7,000 (IRC § 3306(b)(1))
  futaGrossRate: number; // 6.0% (IRC § 3301)
  futaMaxCredit: number; // 5.4% (IRC § 3302)
  futaEffectiveRate: number; // 0.6% (6.0% - 5.4%)
  source: { authority: string; url: string; title: string; retrieved: string };
}

export const PAY_PERIODS_PER_YEAR: Record<UsPayFrequency, number> = {
  weekly: 52,
  biweekly: 26,
  semimonthly: 24,
  monthly: 12,
  annually: 1,
};

const DEFAULT_ADDITIONAL_MEDICARE = {
  single: 20000000, // $200,000 (Statutory employer withholding threshold IRC § 3102(f)(1))
  married_filing_jointly: 25000000, // $250,000 (1040 reconciliation IRC § 3101(b)(2))
  married_filing_separately: 12500000, // $125,000 (1040 reconciliation)
  head_of_household: 20000000, // $200,000 (1040 reconciliation)
};

/**
 * FICA & FUTA Parameters (2025, 2026 and 2027).
 * Sources:
 * - 2027 Social Security Wage Base ($192,300) and rates: IRS Publication 15 (2027), sections 9 and 14
 *   https://www.irs.gov/pub/irs-pdf/p15.pdf
 * - 2026 Social Security Wage Base ($184,500): SSA Press Release & Fact Sheet (October 2025)
 *   https://www.ssa.gov/oact/cola/cbb.html
 * - 2025 Social Security Wage Base ($176,100): SSA Fact Sheet / IRS Pub 15 (2025)
 * - FICA Rates: IRC § 3101(a), § 3111(a) (6.2% OASDI), IRC § 3101(b), § 3111(b) (1.45% Medicare)
 * - FUTA Rates: IRC § 3301 (6.0% gross), § 3302 (5.4% credit), § 3306(b)(1) ($7,000 limit)
 */
export const US_FICA_FUTA_HISTORY: FicaRates[] = [
  {
    validFrom: '2027-01-01',
    validTo: '2027-12-31',
    socialSecurityWageBaseCents: 19230000, // $192,300 (2027 SSA Contribution and Benefit Base)
    socialSecurityEmployeeRate: 6.2,
    socialSecurityEmployerRate: 6.2,
    medicareEmployeeRate: 1.45,
    medicareEmployerRate: 1.45,
    additionalMedicareThresholdCents: DEFAULT_ADDITIONAL_MEDICARE,
    additionalMedicareRate: 0.9,
    futaWageBaseCents: 700000, // $7,000
    futaGrossRate: 6.0,
    futaMaxCredit: 5.4,
    futaEffectiveRate: 0.6,
    source: {
      authority: 'IRS / SSA',
      url: 'https://www.irs.gov/pub/irs-pdf/p15.pdf',
      title: 'IRS Publication 15 (2027) Employer Tax Guide',
      retrieved: '2026-12-24',
    },
  },
  {
    validFrom: '2026-01-01',
    validTo: '2026-12-31',
    socialSecurityWageBaseCents: 18450000, // $184,500 (2026 SSA Contribution and Benefit Base)
    socialSecurityEmployeeRate: 6.2,
    socialSecurityEmployerRate: 6.2,
    medicareEmployeeRate: 1.45,
    medicareEmployerRate: 1.45,
    additionalMedicareThresholdCents: DEFAULT_ADDITIONAL_MEDICARE,
    additionalMedicareRate: 0.9,
    futaWageBaseCents: 700000, // $7,000
    futaGrossRate: 6.0,
    futaMaxCredit: 5.4,
    futaEffectiveRate: 0.6,
    source: {
      authority: 'IRS / SSA',
      url: 'https://www.ssa.gov/oact/cola/cbb.html',
      title: 'Social Security Administration 2026 Contribution and Benefit Base',
      retrieved: '2026-11-08',
    },
  },
  {
    validFrom: '2025-01-01',
    validTo: '2025-12-31',
    socialSecurityWageBaseCents: 17610000, // $176,100 (2025 SSA Contribution Base)
    socialSecurityEmployeeRate: 6.2,
    socialSecurityEmployerRate: 6.2,
    medicareEmployeeRate: 1.45,
    medicareEmployerRate: 1.45,
    additionalMedicareThresholdCents: DEFAULT_ADDITIONAL_MEDICARE,
    additionalMedicareRate: 0.9,
    futaWageBaseCents: 700000, // $7,000
    futaGrossRate: 6.0,
    futaMaxCredit: 5.4,
    futaEffectiveRate: 0.6,
    source: {
      authority: 'IRS / SSA',
      url: 'https://www.irs.gov/publications/p15',
      title: 'IRS Publication 15 (2025) Employer Tax Guide',
      retrieved: '2026-11-08',
    },
  },
];

// Static columns: overCents | baseTaxCents | rate. No tax figures or arithmetic are changed.
function makeBrackets(text: string): TaxBracket[] {
  return text.split('\n').map(row => {
    const [overCents, baseTaxCents, rate] = row.split('|').map(Number);
    return { overCents, baseTaxCents, rate };
  });
}

// PY-02 (audit #1002): every row below is transcribed from the IRS "Percentage Method Tables for Automated
// Payroll Systems" (Pub 15-T, section 1) for its year — the STANDARD schedules and the separately published
// "Form W-4, Step 2, Checkbox" schedules — never derived from one another. Columns: at least (A), the
// tentative amount (C) and the percentage (D), in cents; rows are matched on the Worksheet 1A adjusted
// annual wage (line 1g: $12,900 MFJ / $8,600 otherwise when Step 2 is unchecked, $0 when it is checked).
// 2027: https://www.irs.gov/publications/p15t  —  2026: https://www.irs.gov/pub/irs-prior/p15t--2026.pdf  —  2025: https://www.irs.gov/pub/irs-prior/p15t--2025.pdf

// 2027 STANDARD Withholding Rate Schedules (Pub 15-T for 2027, page 12)
const B2027_SINGLE_STD = makeBrackets(`0|0|0
800000|0|10
2080000|128000|12
6002500|598700|22
11712500|1854900|24
21632500|4235700|32
27255000|6034900|35
66937500|19923775|37`);

const B2027_MFJ_STD = makeBrackets(`0|0|0
2030000|0|10
4590000|256000|12
12435000|1197400|22
23855000|3709800|24
43695000|8471400|32
54940000|12069800|35
81395000|21329050|37`);

const B2027_HOH_STD = makeBrackets(`0|0|0
1632500|0|10
3457500|182500|12
8597500|799300|22
12542500|1667200|24
22462500|4048000|32
28087500|5848000|35
67767500|19736000|37`);

// 2027 Form W-4, Step 2, Checkbox Withholding Rate Schedules (same page)
const B2027_SINGLE_STEP2 = makeBrackets(`0|0|0
830000|0|10
1470000|64000|12
3431300|299350|22
6286300|927450|24
11246300|2117850|32
14057500|3017450|35
33898800|9961888|37`);

const B2027_MFJ_STEP2 = makeBrackets(`0|0|0
1660000|0|10
2940000|128000|12
6862500|598700|22
12572500|1854900|24
22492500|4235700|32
28115000|6034900|35
41342500|10664525|37`);

const B2027_HOH_STEP2 = makeBrackets(`0|0|0
1246300|0|10
2158800|91250|12
4728800|399650|22
6701300|833600|24
11661300|2024000|32
14473800|2924000|35
34313800|9868000|37`);

// 2026 STANDARD Withholding Rate Schedules
const B2026_SINGLE_STD = makeBrackets(`0|0|0
750000|0|10
1990000|124000|12
5790000|580000|22
11320000|1796600|24
20927500|4102400|32
26372500|5844800|35
64810000|19297925|37`);

const B2026_MFJ_STD = makeBrackets(`0|0|0
1930000|0|10
4410000|248000|12
12010000|1160000|22
23070000|3593200|24
42285000|8204800|32
53175000|11689600|35
78800000|20658350|37`);

const B2026_HOH_STD = makeBrackets(`0|0|0
1555000|0|10
3325000|177000|12
8300000|774000|22
12125000|1615500|24
21730000|3920700|32
27175000|5663100|35
65615000|19117100|37`);

// 2026 Form W-4, Step 2, Checkbox Withholding Rate Schedules
const B2026_SINGLE_STEP2 = makeBrackets(`0|0|0
805000|0|10
1425000|62000|12
3325000|290000|22
6090000|898300|24
10893800|2051200|32
13616300|2922400|35
32835000|9648963|37`);

const B2026_MFJ_STEP2 = makeBrackets(`0|0|0
1610000|0|10
2850000|124000|12
6650000|580000|22
12180000|1796600|24
21787500|4102400|32
27232500|5844800|35
40045000|10329175|37`);

const B2026_HOH_STEP2 = makeBrackets(`0|0|0
1207500|0|10
2092500|88500|12
4580000|387000|22
6492500|807750|24
11295000|1960350|32
14017500|2831550|35
33237500|9558550|37`);

// 2025 STANDARD Withholding Rate Schedules
const B2025_SINGLE_STD = makeBrackets(`0|0|0
640000|0|10
1832500|119250|12
5487500|557850|22
10975000|1765100|24
20370000|4019900|32
25692500|5723100|35
63275000|18876975|37`);

const B2025_MFJ_STD = makeBrackets(`0|0|0
1710000|0|10
4095000|238500|12
11405000|1115700|22
22380000|3530200|24
41170000|8039800|32
51815000|11446200|35
76870000|20215450|37`);

const B2025_HOH_STD = makeBrackets(`0|0|0
1390000|0|10
3090000|170000|12
7875000|744200|22
11725000|1591200|24
21120000|3846000|32
26440000|5548400|35
64025000|18703150|37`);

// 2025 Form W-4, Step 2, Checkbox Withholding Rate Schedules
const B2025_SINGLE_STEP2 = makeBrackets(`0|0|0
750000|0|10
1346300|59625|12
3173800|278925|22
5917500|882550|24
10615000|2009950|32
13276300|2861550|35
32067500|9438488|37`);

const B2025_MFJ_STEP2 = makeBrackets(`0|0|0
1500000|0|10
2692500|119250|12
6347500|557850|22
11835000|1765100|24
21230000|4019900|32
26552500|5723100|35
39080000|10107725|37`);

const B2025_HOH_STEP2 = makeBrackets(`0|0|0
1125000|0|10
1975000|85000|12
4367500|372100|22
6292500|795600|24
10990000|1923000|32
13650000|2774200|35
32442500|9351575|37`);

function buildYearTables(
  year: number,
  stdBrackets: Record<UsPayrollFilingStatus, TaxBracket[]>,
  step2Brackets: Record<UsPayrollFilingStatus, TaxBracket[]>,
): FederalWithholdingTableEntry[] {
  const validFrom = `${year}-01-01`;
  const validTo = `${year}-12-31`;
  // the IRS page always shows the newest year; an older year moves to its archive
  const url = year === 2027 ? 'https://www.irs.gov/publications/p15t' : `https://www.irs.gov/pub/irs-prior/p15t--${year}.pdf`;
  const retrieved = year === 2027 ? '2026-12-24' : '2026-11-22';
  const title = `IRS Publication 15-T (${year}) Percentage Method Tables for Automated Payroll Systems`;

  const statuses: UsPayrollFilingStatus[] = ['single', 'married_filing_jointly', 'head_of_household'];

  return statuses.flatMap(status => [
    {
      validFrom,
      validTo,
      filingStatus: status,
      rateTier: 'standard',
      step2Checked: false,
      standardDeductionAdjustmentCents: status === 'married_filing_jointly' ? 1290000 : 860000,
      brackets: stdBrackets[status],
      source: { authority: 'IRS', url, title: `${title}, STANDARD Withholding Rate Schedules`, retrieved },
    },
    {
      validFrom,
      validTo,
      filingStatus: status,
      rateTier: 'higher',
      step2Checked: true,
      standardDeductionAdjustmentCents: 0,
      brackets: step2Brackets[status],
      source: { authority: 'IRS', url, title: `${title}, Form W-4 Step 2 Checkbox Withholding Rate Schedules`, retrieved },
    },
  ]);
}

/**
 * Annual Percentage-Method Withholding Brackets for Form W-4 (2020 or later).
 * Values in cents per year.
 * Source: IRS Publication 15-T (Section 1: Percentage Method Tables for Automated Payroll Systems).
 */
export const US_FEDERAL_WITHHOLDING_ANNUAL: FederalWithholdingTableEntry[] = [
  ...buildYearTables(
    2027,
    { single: B2027_SINGLE_STD, married_filing_jointly: B2027_MFJ_STD, head_of_household: B2027_HOH_STD },
    { single: B2027_SINGLE_STEP2, married_filing_jointly: B2027_MFJ_STEP2, head_of_household: B2027_HOH_STEP2 },
  ),
  ...buildYearTables(
    2026,
    { single: B2026_SINGLE_STD, married_filing_jointly: B2026_MFJ_STD, head_of_household: B2026_HOH_STD },
    { single: B2026_SINGLE_STEP2, married_filing_jointly: B2026_MFJ_STEP2, head_of_household: B2026_HOH_STEP2 },
  ),
  ...buildYearTables(
    2025,
    { single: B2025_SINGLE_STD, married_filing_jointly: B2025_MFJ_STD, head_of_household: B2025_HOH_STD },
    { single: B2025_SINGLE_STEP2, married_filing_jointly: B2025_MFJ_STEP2, head_of_household: B2025_HOH_STEP2 },
  ),
];

/**
 * Returns the active FICA/FUTA rates for a given date.
 */
export function getFicaRatesOn(date: string): FicaRates {
  const match = US_FICA_FUTA_HISTORY.find(
    r => r.validFrom <= date && (!r.validTo || date <= r.validTo),
  );
  if (!match) {
    throw new Error(
      `No FICA/FUTA rates available for date "${date}". Supported range: 2025-01-01 to 2027-12-31.`,
    );
  }
  return match;
}

/**
 * Finds the applicable annual federal withholding bracket table for the status, step 2, and date.
 */
export function getFederalWithholdingTable(
  filingStatus: UsPayrollFilingStatus,
  step2Checked: boolean,
  date: string,
): FederalWithholdingTableEntry | undefined {
  return US_FEDERAL_WITHHOLDING_ANNUAL.find(
    entry =>
      entry.filingStatus === filingStatus &&
      entry.step2Checked === step2Checked &&
      entry.validFrom <= date &&
      (!entry.validTo || date <= entry.validTo),
  );
}

/**
 * Calculates Federal Income Tax (FIT) withholding for a single pay period using the percentage method.
 *
 * Implements IRS Publication 15-T (2020 or later Form W-4) Worksheet 1A and Tables 1(a) / 1(b).
 *
 * @param periodWageCents - Taxable wages for the pay period in integer cents
 * @param filingStatus - Single / Married Filing Jointly / Head of Household
 * @param step2Checked - Whether Form W-4 Step 2 checkbox is ticked
 * @param frequency - Pay frequency (weekly, biweekly, monthly, etc.)
 * @param date - Payroll date (YYYY-MM-DD)
 * @returns Withholding amount in integer cents
 */
export function calculateFederalIncomeTaxWithholding(
  periodWageCents: number,
  filingStatus: UsPayrollFilingStatus,
  step2Checked: boolean,
  frequency: UsPayFrequency,
  date = '2026-01-01',
): number {
  if (periodWageCents <= 0) return 0;

  const table = getFederalWithholdingTable(filingStatus, step2Checked, date);
  if (!table) {
    throw new Error(
      `No federal withholding table available for date "${date}" and status "${filingStatus}". Supported date range: 2025-01-01 to 2027-12-31.`,
    );
  }

  const periods = PAY_PERIODS_PER_YEAR[frequency] || 1;
  const annualWageCents = periodWageCents * periods;

  // Apply Worksheet 1A annual wage adjustment (subtract standard deduction allowance when Step 2 is unchecked)
  const adjustedAnnualWageCents = Math.max(
    0,
    annualWageCents - table.standardDeductionAdjustmentCents,
  );

  if (adjustedAnnualWageCents <= 0) return 0;

  // Find the highest bracket where adjustedAnnualWageCents > bracket.overCents
  let matchedBracket = table.brackets[0];
  for (const bracket of table.brackets) {
    if (adjustedAnnualWageCents > bracket.overCents) {
      matchedBracket = bracket;
    } else {
      break;
    }
  }

  const excessCents = adjustedAnnualWageCents - matchedBracket.overCents;
  const annualTaxCents =
    matchedBracket.baseTaxCents +
    Math.round((excessCents * matchedBracket.rate) / 100);

  // Divide back to period and round to nearest cent
  return Math.max(0, Math.round(annualTaxCents / periods));
}

export interface FicaBreakdown {
  socialSecurityEmployeeCents: number;
  socialSecurityEmployerCents: number;
  medicareEmployeeCents: number;
  medicareEmployerCents: number;
  additionalMedicareEmployeeCents: number;
  totalEmployeeFicaCents: number;
  totalEmployerFicaCents: number;
}

/**
 * Calculates FICA (Social Security, Medicare, Additional Medicare) taxes.
 *
 * @param currentPeriodWageCents - Taxable gross wages for this pay period in integer cents
 * @param priorYtdSubjectWageCents - Employee's prior YTD wages subject to FICA in integer cents
 * @param filingStatus - Employee's tax filing status
 * @param date - Payroll date (YYYY-MM-DD)
 */
export function calculateFicaTax(
  currentPeriodWageCents: number,
  priorYtdSubjectWageCents = 0,
  _filingStatus: UsPayrollFilingStatus = 'single',
  date = '2026-01-01',
): FicaBreakdown {
  if (currentPeriodWageCents <= 0) {
    return {
      socialSecurityEmployeeCents: 0,
      socialSecurityEmployerCents: 0,
      medicareEmployeeCents: 0,
      medicareEmployerCents: 0,
      additionalMedicareEmployeeCents: 0,
      totalEmployeeFicaCents: 0,
      totalEmployerFicaCents: 0,
    };
  }

  const rates = getFicaRatesOn(date);
  const newYtdWageCents = priorYtdSubjectWageCents + currentPeriodWageCents;

  // Social Security (capped at wage base)
  const ssCap = rates.socialSecurityWageBaseCents;
  let ssSubjectWageCents = 0;
  if (priorYtdSubjectWageCents < ssCap) {
    ssSubjectWageCents = Math.min(
      currentPeriodWageCents,
      ssCap - priorYtdSubjectWageCents,
    );
  }

  const ssEmployee = Math.round(
    (ssSubjectWageCents * rates.socialSecurityEmployeeRate) / 100,
  );
  const ssEmployer = Math.round(
    (ssSubjectWageCents * rates.socialSecurityEmployerRate) / 100,
  );

  // Regular Medicare (no wage base cap)
  const medEmployee = Math.round(
    (currentPeriodWageCents * rates.medicareEmployeeRate) / 100,
  );
  const medEmployer = Math.round(
    (currentPeriodWageCents * rates.medicareEmployerRate) / 100,
  );

  // Additional Medicare (employee only, on wages exceeding threshold)
  // Under IRC § 3102(f)(1) and IRS Pub 15 Section 9, employers MUST withhold Additional Medicare Tax
  // at the $200,000 threshold regardless of the employee's filing status.
  const addlThreshold = rates.additionalMedicareThresholdCents.single; // $200,000
  let addlSubjectWageCents = 0;

  if (newYtdWageCents > addlThreshold) {
    if (priorYtdSubjectWageCents >= addlThreshold) {
      addlSubjectWageCents = currentPeriodWageCents;
    } else {
      addlSubjectWageCents = newYtdWageCents - addlThreshold;
    }
  }

  const addlMedicareEmployee = Math.round(
    (addlSubjectWageCents * rates.additionalMedicareRate) / 100,
  );

  return {
    socialSecurityEmployeeCents: ssEmployee,
    socialSecurityEmployerCents: ssEmployer,
    medicareEmployeeCents: medEmployee,
    medicareEmployerCents: medEmployer,
    additionalMedicareEmployeeCents: addlMedicareEmployee,
    totalEmployeeFicaCents: ssEmployee + medEmployee + addlMedicareEmployee,
    totalEmployerFicaCents: ssEmployer + medEmployer,
  };
}

export interface FutaBreakdown {
  futaSubjectWageCents: number;
  futaTaxCents: number; // Effective rate after max state credit (0.6%)
}

/**
 * Calculates FUTA (Federal Unemployment) tax. Employer-only; taxable on first $7,000 per employee per year.
 */
export function calculateFutaTax(
  currentPeriodWageCents: number,
  priorYtdSubjectWageCents = 0,
  date = '2026-01-01',
): FutaBreakdown {
  if (currentPeriodWageCents <= 0) {
    return { futaSubjectWageCents: 0, futaTaxCents: 0 };
  }

  const rates = getFicaRatesOn(date);
  const futaCap = rates.futaWageBaseCents;

  let futaSubjectWageCents = 0;
  if (priorYtdSubjectWageCents < futaCap) {
    futaSubjectWageCents = Math.min(
      currentPeriodWageCents,
      futaCap - priorYtdSubjectWageCents,
    );
  }

  const futaTaxCents = Math.round(
    (futaSubjectWageCents * rates.futaEffectiveRate) / 100,
  );

  return {
    futaSubjectWageCents,
    futaTaxCents,
  };
}
