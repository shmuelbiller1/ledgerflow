/**
 * E-19: W-2 boxes 1-6 from independently reviewed, typed annual figures.
 * This is a private human-review worksheet, NOT an SSA EFW2 or IRS W-2 upload.
 * Payroll run gross is not necessarily federal, SS or Medicare taxable wages.
 * No tax rates, withholding, wage bases or payroll liabilities are calculated.
 * Source: https://www.irs.gov/instructions/iw2w3 (2025 and 2026 instructions).
 */
import { csvMoneyForCurrency } from '../../../../lib/csvExport';
import { taxWords } from '../../../../locales/areas/tax-words';

const usd = csvMoneyForCurrency('USD'); // currency-fixed: USD (a US form)

export interface W2ReviewEmployee {
  employeeId: string;
  name: string;
  currency: string;
  sourceReviewed: boolean;
  /** The six amounts must come from separately verified annual wage records. */
  box1Cents?: number; // Wages, tips, other compensation
  box2Cents?: number; // Federal income tax withheld
  box3Cents?: number; // Social Security wages (not Social Security tips in box 7)
  box4Cents?: number; // Employee Social Security tax withheld
  box5Cents?: number; // Medicare wages and tips
  box6Cents?: number; // Employee Medicare tax withheld, including Additional Medicare
  contractor?: boolean;
}

export const US_W2_REVIEW_YEARS = [
  { year: 2025, socialSecurityWageBaseCents: 17610000, source: 'https://www.irs.gov/instructions/iw2w3' },
  { year: 2026, socialSecurityWageBaseCents: 18450000, source: 'https://www.irs.gov/instructions/iw2w3' },
] as const;

/** Strict decimal to cents, without floating-point multiplication of user input. */
export function exactW2Cents(input: string | undefined): number | undefined {
  if (input === undefined || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(input.trim())) return undefined;
  const [whole, fractional = ''] = input.trim().split('.');
  // currency-fixed: USD (IRS form W-2)
  const cents = Number(whole) * 100 + Number(fractional.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export const US_W2_REVIEW_HEADERS = [
  'Tax year', 'Employee reference', 'Employee name',
  'Box 1 wages (USD)', 'Box 2 federal tax withheld (USD)',
  'Box 3 Social Security wages (USD)', 'Box 4 Social Security tax withheld (USD)',
  'Box 5 Medicare wages and tips (USD)', 'Box 6 Medicare tax withheld (USD)',
  'Worksheet status',
] as const;

const AMOUNTS = ['box1Cents','box2Cents','box3Cents','box4Cents','box5Cents','box6Cents'] as const;

export interface W2ReviewResult {
  readyForFiling: false;
  canDownloadForReview: boolean;
  year: number;
  blockers: string[];
  notices: string[];
  headers: readonly string[];
  rows: string[][];
}
const safeCents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Validates review-only boxes already provided by an accountant.
 * There is deliberately NO gross-to-box-1, gross-to-box-3/5 or withholding inference.
 * The CSV has no full government identifier and cannot be uploaded to SSA/IRS.
 */
export function usW2Review(rows: readonly W2ReviewEmployee[], year: number): W2ReviewResult {
  const blockers: string[] = [];
  const notices = [
    'Review worksheet only; NOT an IRS Form W-2 or SSA EFW2 submission file.',
    'Verify the full calendar-year payroll history and reconcile with Forms 941 and W-3.',
    'Boxes 7-20, employer and employee official identifiers, addresses, correction rules and special wage treatments are not included.',
    'No social security numbers are included. Share the downloaded file only with authorised payroll reviewers.',
  ];
  const wageBase = US_W2_REVIEW_YEARS.find(item => item.year === year);
  if (!wageBase) blockers.push(taxWords.t('usW2Review.onlyIndependentlyReviewed20252026'));
  if (!rows.length) blockers.push(taxWords.t('usW2Review.thereNoEmployeeWageFigures'));
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row.employeeId;
    if (!id || !id.trim() || !row.name.trim()) blockers.push(taxWords.t('usW2Review.employeeReferenceNameMissing'));
    if (seen.has(id)) blockers.push(taxWords.t('usW2Review.employeeAppearsMoreThanOnce'));
    seen.add(id);
    if (row.contractor) blockers.push(taxWords.t('usW2Review.contractorPaymentsDoNotBelong'));
    if (row.currency.trim().toUpperCase() !== 'USD') blockers.push(taxWords.t('usW2Review.onlyReviewedUsdWageFigures'));
    if (!row.sourceReviewed) blockers.push(taxWords.t('usW2Review.eachEmployeeNeedsIndependentSource'));
    if (!AMOUNTS.every(k => safeCents(row[k]))) {
      blockers.push(taxWords.t('usW2Review.allSixBoxesMustHave'));
      continue;
    }
    // Validation after the narrowing guard, without assuming any tax rates for an employee.
    const one = row.box1Cents!, two = row.box2Cents!, three = row.box3Cents!;
    const four = row.box4Cents!, five = row.box5Cents!, six = row.box6Cents!;
    if (!Number.isSafeInteger(one + two + three + four + five + six)) {
      blockers.push(taxWords.t('usW2Review.employeeHasAmountsOutsideSafe'));
    }
    if (wageBase && three > wageBase.socialSecurityWageBaseCents) {
      blockers.push(taxWords.t('usW2Review.box3ExceedsSelectedYears'));
    }
    if (five < three) blockers.push(taxWords.t('usW2Review.medicareWagesBox5Cannot'));
    if (four > 0 && three === 0) notices.push(taxWords.t('usW2Review.nonzeroBox4ZeroBox'));
    if (six > 0 && five === 0) blockers.push(taxWords.t('usW2Review.medicareTaxWithheldBox6'));
  }
  return {
    readyForFiling: false,
    canDownloadForReview: blockers.length === 0,
    year,
    blockers: [...new Set(blockers)],
    notices: [...new Set(notices)],
    headers: US_W2_REVIEW_HEADERS,
    rows: blockers.length ? [] : [...rows]
      .sort((a, b) => a.name.localeCompare(b.name) || a.employeeId.localeCompare(b.employeeId))
      .map(row => [
        String(year), row.employeeId, row.name,
        ...AMOUNTS.map(k => usd(row[k] ?? 0)),
        'REVIEW ONLY — NOT SSA/IRS',
      ]),
  };
}
