/**
 * A-293: US State Payroll Income-Tax Withholding Tables (10 largest income-tax states + 9 no-income-tax states).
 * Pure integer-cent calculation matching `src/lib/tax/usFederalPayroll.ts`.
 */
import {
  PAY_PERIODS_PER_YEAR,
  type TaxBracket,
  type UsPayFrequency,
  type UsPayrollFilingStatus,
} from './usFederalPayroll';

export interface StateWithholdingSource {
  authority: string;
  url: string;
  title: string;
  retrieved: string;
}

export interface StateWithholdingTableEntry {
  state: string;
  stateName: string;
  validFrom: string;
  validTo?: string;
  hasIncomeTax: boolean;
  noTaxReason?: string;
  filingStatus: UsPayrollFilingStatus | 'all';
  standardDeductionCents: number;
  personalAllowanceCents: number;
  personalTaxCreditCents: number;
  lowIncomeExemptionCents: number;
  brackets: TaxBracket[];
  source: StateWithholdingSource;
}

export interface StateWithholdingResult {
  state: string;
  stateName: string;
  taxCents: number;
  hasIncomeTax: boolean;
  supported: boolean;
  reason?: string;
  source?: StateWithholdingSource;
}

type BT = [over: number, base: number, rate: number];
type TierSpec = [
  status: UsPayrollFilingStatus | 'all',
  stdDed: number,
  allowance: number,
  credit: number,
  lowEx: number,
  tuples: BT[],
];

const RETRIEVED = '2026-11-29';
const VF = '2025-01-01';
const VT = '2026-12-31';

const noTax = (s: string, n: string, auth: string, url: string, why: string): StateWithholdingTableEntry => ({
  state: s, stateName: n, validFrom: VF, validTo: VT, hasIncomeTax: false, noTaxReason: why,
  filingStatus: 'all', standardDeductionCents: 0, personalAllowanceCents: 0, personalTaxCreditCents: 0,
  lowIncomeExemptionCents: 0, brackets: [],
  source: { authority: auth, url, title: `${n} Employer Wage Withholding Guidance`, retrieved: RETRIEVED },
});

const taxed = (s: string, n: string, auth: string, url: string, title: string, tiers: TierSpec[]): StateWithholdingTableEntry[] => {
  const source = { authority: auth, url, title, retrieved: RETRIEVED };
  return tiers.map(([filingStatus, standardDeductionCents, personalAllowanceCents, personalTaxCreditCents, lowIncomeExemptionCents, tuples]) => ({
    state: s, stateName: n, validFrom: VF, validTo: VT, hasIncomeTax: true, filingStatus,
    standardDeductionCents, personalAllowanceCents, personalTaxCreditCents, lowIncomeExemptionCents,
    brackets: tuples.map(([overCents, baseTaxCents, rate]) => ({ overCents, baseTaxCents, rate })),
    source,
  }));
};

const CA_S: BT[] = [
  [0, 0, 1.1], [1_107_900, 12_187, 2.2], [2_626_400, 45_594, 4.4], [4_145_200, 112_421, 6.6],
  [5_754_200, 218_615, 8.8], [7_272_400, 352_217, 10.23], [37_147_900, 3_408_480, 11.33],
  [44_577_100, 4_250_208, 12.43], [74_295_300, 7_944_181, 13.53], [100_000_000, 11_422_027, 14.63],
];
const CA_M: BT[] = [
  [0, 0, 1.1], [2_215_800, 24_374, 2.2], [5_252_800, 91_188, 4.4], [8_290_400, 224_842, 6.6],
  [11_508_400, 437_230, 8.8], [14_544_800, 704_434, 10.23], [74_295_800, 6_816_961, 11.33],
  [89_154_200, 8_500_418, 12.43], [100_000_000, 9_848_551, 13.53], [148_590_600, 16_422_859, 14.63],
];
const NY_S: BT[] = [
  [0, 0, 4], [850_000, 34_000, 4.5], [1_170_000, 48_400, 5.25], [1_390_000, 59_950, 5.5],
  [8_065_000, 427_075, 6], [21_540_000, 1_235_575, 6.85], [107_755_000, 7_141_303, 9.65],
];
const NY_M: BT[] = [
  [0, 0, 4], [1_715_000, 68_600, 4.5], [2_360_000, 97_625, 5.25], [2_790_000, 120_200, 5.5],
  [16_155_000, 855_275, 6], [32_320_000, 1_825_175, 6.85], [215_535_000, 14_375_403, 9.65],
];
const NY_H: BT[] = [
  [0, 0, 4], [1_280_000, 51_200, 4.5], [1_765_000, 73_025, 5.25], [2_090_000, 90_088, 5.5],
  [10_765_000, 567_213, 6], [26_930_000, 1_537_113, 6.85], [161_645_000, 10_765_090, 9.65],
];
const NJ_A: BT[] = [
  [0, 0, 1.5], [2_000_000, 30_000, 2], [3_500_000, 60_000, 3.9], [4_000_000, 79_500, 6.1],
  [7_500_000, 293_000, 7], [50_000_000, 3_268_000, 9.9], [100_000_000, 8_218_000, 11.8],
];
const NJ_B: BT[] = [
  [0, 0, 1.5], [2_000_000, 30_000, 2], [5_000_000, 90_000, 2.7], [7_000_000, 144_000, 3.9],
  [8_000_000, 183_000, 6.1], [15_000_000, 610_000, 7], [50_000_000, 3_060_000, 9.9], [100_000_000, 8_010_000, 11.8],
];
const OH_B: BT[] = [
  [0, 0, 0.5], [500_000, 2_500, 1], [1_000_000, 7_500, 2], [1_500_000, 17_500, 2.5],
  [2_605_000, 45_125, 2.75], [10_000_000, 248_488, 3.125],
];
const VA_B: BT[] = [[0, 0, 2], [300_000, 6_000, 3], [500_000, 12_000, 5], [1_700_000, 72_000, 5.75]];

export const US_STATE_WITHHOLDING_TABLES: StateWithholdingTableEntry[] = [
  noTax('AK', 'Alaska', 'Alaska Department of Revenue', 'https://tax.alaska.gov/', 'Alaska imposes no state individual wage income tax.'),
  noTax('FL', 'Florida', 'Florida Department of Revenue', 'https://floridarevenue.com/', 'Florida imposes no state personal income tax (Fla. Const. art. VII, § 5).'),
  noTax('NV', 'Nevada', 'Nevada Department of Taxation', 'https://tax.nv.gov/', 'Nevada imposes no state individual wage income tax (Nev. Const. art. 10, § 1).'),
  noTax('NH', 'New Hampshire', 'New Hampshire Department of Revenue Administration', 'https://www.revenue.nh.gov/', 'New Hampshire imposes no tax on earned wages and salaries.'),
  noTax('SD', 'South Dakota', 'South Dakota Department of Revenue', 'https://dor.sd.gov/', 'South Dakota imposes no state individual income tax.'),
  noTax('TN', 'Tennessee', 'Tennessee Department of Revenue', 'https://www.tn.gov/revenue.html', 'Tennessee imposes no state tax on earned wages and salaries.'),
  noTax('TX', 'Texas', 'Texas Comptroller of Public Accounts', 'https://comptroller.texas.gov/', 'Texas imposes no state individual income tax (Tex. Const. art. VIII, § 24-a).'),
  noTax('WA', 'Washington', 'Washington Department of Revenue', 'https://dor.wa.gov/', 'Washington imposes no state personal wage income tax.'),
  noTax('WY', 'Wyoming', 'Wyoming Department of Revenue', 'https://revenue.wyo.gov/', 'Wyoming imposes no state individual income tax.'),
  ...taxed('CA', 'California', 'California EDD', 'https://edd.ca.gov/en/payroll_taxes/rates_and_withholding/', 'California Employer’s Guide (DE 44) Method B', [
    ['single', 570_600, 0, 16_830, 1_841_600, CA_S],
    ['married_filing_jointly', 1_141_200, 0, 33_660, 3_683_300, CA_M],
    ['head_of_household', 1_141_200, 0, 16_830, 3_683_300, CA_M],
  ]),
  ...taxed('NY', 'New York', 'NY State DTF', 'https://www.tax.ny.gov/bus/wt/wtidx.htm', 'Publication NYS-50-T-NYS Withholding Tables', [
    ['single', 745_000, 0, 0, 0, NY_S],
    ['married_filing_jointly', 1_545_000, 0, 0, 0, NY_M],
    ['head_of_household', 1_065_000, 0, 0, 0, NY_H],
  ]),
  ...taxed('IL', 'Illinois', 'Illinois DOR', 'https://tax.illinois.gov/forms/withholding.html', 'Booklet IL-700-T Withholding Tables', [
    ['all', 0, 285_000, 0, 0, [[0, 0, 4.95]]],
  ]),
  ...taxed('PA', 'Pennsylvania', 'PA DOR', 'https://www.revenue.pa.gov/TaxTypes/EmployerWithholding/Pages/default.aspx', 'REV-415 Employer Withholding Guide', [
    ['all', 0, 0, 0, 0, [[0, 0, 3.07]]],
  ]),
  ...taxed('NJ', 'New Jersey', 'NJ Division of Taxation', 'https://www.nj.gov/treasury/taxation/employer.shtml', 'NJ-WT Gross Income Tax Instruction Booklet', [
    ['single', 0, 100_000, 0, 0, NJ_A],
    ['married_filing_jointly', 0, 100_000, 0, 0, NJ_B],
    ['head_of_household', 0, 100_000, 0, 0, NJ_B],
  ]),
  ...taxed('GA', 'Georgia', 'Georgia DOR', 'https://dor.georgia.gov/employers-tax-guide', 'Georgia Employer’s Tax Guide', [
    ['single', 1_200_000, 0, 0, 0, [[0, 0, 5.19]]],
    ['married_filing_jointly', 2_400_000, 0, 0, 0, [[0, 0, 5.19]]],
    ['head_of_household', 1_200_000, 0, 0, 0, [[0, 0, 5.19]]],
  ]),
  ...taxed('OH', 'Ohio', 'Ohio Dept. of Taxation', 'https://tax.ohio.gov/business/resources/employer-withholding', 'Ohio Employer Withholding Percentage Method', [
    ['all', 0, 65_000, 0, 0, OH_B],
  ]),
  ...taxed('MI', 'Michigan', 'Michigan Treasury', 'https://www.michigan.gov/taxes/business-taxes/withholding', 'Form 446-I Michigan Withholding Guide', [
    ['all', 0, 580_000, 0, 0, [[0, 0, 4.25]]],
  ]),
  ...taxed('NC', 'North Carolina', 'NCDOR', 'https://www.ncdor.gov/taxes-forms/withholding-tax', 'Publication NC-30 Withholding Tables', [
    ['single', 1_275_000, 0, 0, 0, [[0, 0, 4.09]]],
    ['married_filing_jointly', 2_550_000, 0, 0, 0, [[0, 0, 4.09]]],
    ['head_of_household', 1_912_500, 0, 0, 0, [[0, 0, 4.09]]],
  ]),
  ...taxed('VA', 'Virginia', 'Virginia Tax', 'https://www.tax.virginia.gov/withholding-calculator-and-formula', 'Virginia Income Tax Withholding Formula', [
    ['single', 850_000, 93_000, 0, 0, VA_B],
    ['married_filing_jointly', 1_700_000, 93_000, 0, 0, VA_B],
    ['head_of_household', 850_000, 93_000, 0, 0, VA_B],
  ]),
];

export const US_WITHHOLDING_NO_TAX_STATES: readonly string[] =
  US_STATE_WITHHOLDING_TABLES.filter(r => !r.hasIncomeTax).map(r => r.state);

export const US_WITHHOLDING_SUPPORTED_STATES: readonly string[] = [
  ...new Set(US_STATE_WITHHOLDING_TABLES.map(r => r.state)),
];

export function getStateWithholdingTableOn(
  stateCode: string,
  filingStatus: UsPayrollFilingStatus,
  date: string,
): StateWithholdingTableEntry | undefined {
  const code = stateCode.trim().toUpperCase();
  return US_STATE_WITHHOLDING_TABLES.find(
    r =>
      r.state === code &&
      (r.filingStatus === filingStatus || r.filingStatus === 'all') &&
      r.validFrom <= date &&
      (!r.validTo || date <= r.validTo),
  );
}

export function calculateUsStateWithholding(
  periodTaxableWagesCents: number,
  stateCode: string,
  filingStatus: UsPayrollFilingStatus = 'single',
  payFrequency: UsPayFrequency = 'monthly',
  date: string = '2026-07-01',
  allowances: number = 1,
): StateWithholdingResult {
  const code = (stateCode || '').trim().toUpperCase();
  const entry = getStateWithholdingTableOn(code, filingStatus, date);
  if (!entry) return { state: code, stateName: code, taxCents: 0, hasIncomeTax: true, supported: false };
  if (!entry.hasIncomeTax) {
    return { state: entry.state, stateName: entry.stateName, taxCents: 0, hasIncomeTax: false, supported: true, reason: entry.noTaxReason, source: entry.source };
  }
  if (periodTaxableWagesCents <= 0) {
    return { state: entry.state, stateName: entry.stateName, taxCents: 0, hasIncomeTax: true, supported: true, source: entry.source };
  }
  const periods = PAY_PERIODS_PER_YEAR[payFrequency];
  const annualGross = periodTaxableWagesCents * periods;
  if (entry.lowIncomeExemptionCents > 0 && annualGross <= entry.lowIncomeExemptionCents) {
    return {
      state: entry.state, stateName: entry.stateName, taxCents: 0, hasIncomeTax: true, supported: true,
      reason: `Annualized wages are at or below ${entry.stateName}’s low-income withholding exemption.`,
      source: entry.source,
    };
  }
  const count = Math.max(0, Math.trunc(allowances));
  const taxable = Math.max(0, annualGross - entry.standardDeductionCents - entry.personalAllowanceCents * count);
  if (taxable <= 0) {
    return { state: entry.state, stateName: entry.stateName, taxCents: 0, hasIncomeTax: true, supported: true, source: entry.source };
  }
  let br = entry.brackets[0];
  for (const cand of entry.brackets) {
    if (taxable >= cand.overCents) br = cand;
    else break;
  }
  const grossTax = br.baseTaxCents + ((taxable - br.overCents) * br.rate) / 100;
  const netTax = Math.max(0, grossTax - entry.personalTaxCreditCents * Math.max(1, count));
  return { state: entry.state, stateName: entry.stateName, taxCents: Math.round(netTax / periods), hasIncomeTax: true, supported: true, source: entry.source };
}
