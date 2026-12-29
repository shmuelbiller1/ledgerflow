import { taxWords } from '../../../../locales/areas/tax-words';
/**
 * A-108: US standard mileage rates for business use, as dated rows with the IRS source.
 *
 * The IRS publishes the rate each year in a Notice / news release on https://www.irs.gov/tax-professionals/standard-mileage-rates.
 * This table is a dated reference table: the rate that was in force on a date, not a promise that a rate will stay.
 * Mileage and per diem (A-75/A-76) use this table to suggest the business rate; the expense claim still records
 * the rate the person typed, and the screen says what the table suggests.
 *
 * What this is: a reference table of the business standard mileage rate. What it is not: a filing, a tax calculation,
 * a medical/moving/charitable rate, or a decision that a particular trip is deductible — business purpose, substantiation
 * and the rest of the rules are the taxpayer's and the accountant's call.
 *
 * Every row is `status: 'calculation'` and names the IRS page where it was read. 2026 is 72.5¢ until 30 June
 * (Notice 2026-10) and 76¢ from 1 July (IR-2026-29); a later year has no row until the IRS publishes it, and `mileageRateOn` returns undefined.
 */

export interface UsMileageRateRow {
  /** first day this rate was in force */
  validFrom: string;
  validTo?: string;
  /** hundredths of a cent per mile (or per km where noted), e.g. 6550 = $0.655 = 65.5¢ */
  rateCentsPerMile: number;
  /** rate in thousandths of a dollar for the existing expenseClaims helpers (655 = $0.655) */
  rateThousandths: number;
  source: { authority: string; url: string; retrieved: string };
  note?: string;
}

const CHECKED = '2026-10-19';
const IRS_MILEAGE = 'https://www.irs.gov/tax-professionals/standard-mileage-rates';

export const US_MILEAGE_RATES: UsMileageRateRow[] = [
  {
    validFrom: '2020-01-01', validTo: '2020-12-31',
    rateCentsPerMile: 5750, rateThousandths: 575,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.5752020Notice2020'); },
  },
  {
    validFrom: '2021-01-01', validTo: '2021-12-31',
    rateCentsPerMile: 5600, rateThousandths: 560,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.562021Notice202102'); },
  },
  {
    validFrom: '2022-01-01', validTo: '2022-06-30',
    rateCentsPerMile: 5850, rateThousandths: 585,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.585Jan1Jun'); },
  },
  {
    validFrom: '2022-07-01', validTo: '2022-12-31',
    rateCentsPerMile: 6250, rateThousandths: 625,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.625Jul1Dec'); },
  },
  {
    validFrom: '2023-01-01', validTo: '2023-12-31',
    rateCentsPerMile: 6550, rateThousandths: 655,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.6552023Notice2023'); },
  },
  {
    validFrom: '2024-01-01', validTo: '2024-12-31',
    rateCentsPerMile: 6700, rateThousandths: 670,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.672024Notice202408'); },
  },
  {
    validFrom: '2025-01-01', validTo: '2025-12-31',
    rateCentsPerMile: 7000, rateThousandths: 700,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: CHECKED },
    get note() { return taxWords.t('usMileageRates.702025Notice202505'); },
  },
  {
    // AR-01 (audit #1002): the published 2026 rate, ending with the year — a later year has no rate until
    // the IRS publishes it, never the last one carried forward
    validFrom: '2026-01-01', validTo: '2026-06-30',
    rateCentsPerMile: 7250, rateThousandths: 725,
    source: { authority: 'Internal Revenue Service', url: 'https://www.irs.gov/newsroom/irs-sets-2026-business-standard-mileage-rate-at-725-cents-per-mile-up-25-cents', retrieved: '2026-11-22' },
    get note() { return taxWords.t('usMileageRates.7252026Notice2026'); },
  },
  {
    // the IRS raised the rate in the middle of the year (IR-2026-29), as in 2022
    validFrom: '2026-07-01', validTo: '2026-12-31',
    rateCentsPerMile: 7600, rateThousandths: 760,
    source: { authority: 'Internal Revenue Service', url: IRS_MILEAGE, retrieved: '2026-12-24' },
    get note() { return taxWords.t('usMileageRates.76Jul1Dec2026'); },
  },
];

export function mileageRateOn(date: string): UsMileageRateRow | undefined {
  return rateIn(US_MILEAGE_RATES, date);
}

function rateIn(rows: readonly UsMileageRateRow[], date: string): UsMileageRateRow | undefined {
  return rows.find(r => r.validFrom <= date && (!r.validTo || date <= r.validTo));
}

export function mileageRateForYear(year: number): UsMileageRateRow | undefined {
  return mileageRateOn(`${year}-07-01`);
}

/** Exact integer millidollar formatter (e.g. 575 -> "$0.575/mi", 700 -> "$0.70/mi") avoiding 100x hand-division bugs. */
export function formatMileageRateUsd(row: Pick<UsMileageRateRow, 'rateThousandths'>): string {
  const millidollars = row.rateThousandths;
  const wholeDollars = Math.floor(millidollars / 1000);
  const remainder = millidollars % 1000;
  const fraction = remainder % 10 === 0
    ? String(remainder / 10).padStart(2, '0')
    : String(remainder).padStart(3, '0');
  return `$${wholeDollars}.${fraction}/mi`;
}

/** Structural problems in this table (a bug in this file, not a tax opinion). `rows` is only ever another table in a test. */
export function usMileageRateProblems(rows: readonly UsMileageRateRow[] = US_MILEAGE_RATES): string[] {
  const problems: string[] = [];
  const cents = (date: string) => rateIn(rows, date)?.rateCentsPerMile;
  for (const row of rows) {
    if (!/^https:\/\//.test(row.source.url)) problems.push(`${row.validFrom}: source must be https`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.validFrom)) problems.push(`${row.validFrom}: validFrom is not a date`);
    if (row.validTo && !/^\d{4}-\d{2}-\d{2}$/.test(row.validTo)) problems.push(`${row.validFrom}: validTo is not a date`);
    if (row.validTo && row.validFrom > row.validTo) problems.push(`${row.validFrom}: ends before it starts`);
    if (!Number.isSafeInteger(row.rateCentsPerMile) || row.rateCentsPerMile <= 0) problems.push(`${row.validFrom}: rate is not positive integer cents`);
    if (row.rateThousandths !== Math.round(row.rateCentsPerMile / 10)) problems.push(`${row.validFrom}: rateThousandths must be rateCentsPerMile/10`);
  }
  if (cents('2023-06-15') !== 6550) problems.push('2023 must be 65.5¢');
  if (cents('2024-06-15') !== 6700) problems.push('2024 must be 67¢');
  if (cents('2025-06-15') !== 7000) problems.push('2025 must be 70¢');
  if (cents('2022-03-01') !== 5850) problems.push('2022 H1 must be 58.5¢');
  if (cents('2022-09-01') !== 6250) problems.push('2022 H2 must be 62.5¢');
  return problems;
}
