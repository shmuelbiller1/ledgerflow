
export type Form1099ThresholdKind = '1099-NEC' | '1099-MISC-ordinary' | '1099-MISC-royalties' | '1099-MISC-attorney';

export interface Form1099ThresholdRow {
  kind: Form1099ThresholdKind;
  form: string;
  thresholdCents: number;
  validFrom: string;
  validTo?: string;
  source: { authority: string; url: string; retrieved: string };
  note?: string;
}

const CHECKED = '2026-10-19';
const IRS_1099 = 'https://www.irs.gov/instructions/i1099mec';
const IRS_ABOUT = 'https://www.irs.gov/businesses/small-businesses-self-employed/am-i-required-to-file-a-form-1099-or-other-information-return';

const ROW_600_2025 = (kind: Form1099ThresholdKind, form: string, note?: string): Form1099ThresholdRow => ({
  kind, form, thresholdCents: 60_000, validFrom: '2020-01-01', validTo: '2025-12-31',
  source: { authority: 'Internal Revenue Service', url: IRS_1099, retrieved: CHECKED },
  ...(note ? { note } : {}),
});

const ROW_2000_2026 = (kind: Form1099ThresholdKind, form: string, note?: string): Form1099ThresholdRow => ({
  kind, form, thresholdCents: 200_000, validFrom: '2026-01-01', validTo: '2026-12-31',
  source: { authority: 'Internal Revenue Service', url: IRS_1099, retrieved: CHECKED },
  note: note || 'the 2025 tax act raised the ordinary 1099 threshold to $2,000 for payments made after 31 Dec 2025; confirm the form instructions in force for the year before filing',
});

const ROW_2100_2027 = (kind: Form1099ThresholdKind, form: string): Form1099ThresholdRow => ({
  kind, form, thresholdCents: 210_000, validFrom: '2027-01-01', validTo: '2027-12-31',
  source: { authority: 'Internal Revenue Service', url: 'https://www.irs.gov/pub/irs-drop/rp-26-35.pdf', retrieved: '2026-12-04' },
  note: 'Rev. Proc. 2026-35 section 3.52 sets $2,100 for payments made in calendar year 2027 under section 6041(a); section 6041A(a)(2) applies that calendar-year amount to nonemployee compensation. Do not carry this indexed amount into later years.',
});

export const US_1099_THRESHOLDS: Form1099ThresholdRow[] = [
  ROW_600_2025('1099-NEC', '1099-NEC box 1 (nonemployee compensation)'),
  ROW_600_2025('1099-MISC-ordinary', '1099-MISC boxes 1 and 3 (rents, other income)'),
  ROW_2000_2026('1099-NEC', '1099-NEC box 1 (nonemployee compensation)'),
  ROW_2000_2026('1099-MISC-ordinary', '1099-MISC boxes 1 and 3 (rents, other income)'),
  ROW_2100_2027('1099-NEC', '1099-NEC box 1 (nonemployee compensation)'),
  ROW_2100_2027('1099-MISC-ordinary', '1099-MISC boxes 1 and 3 (rents, other income)'),

  {
    kind: '1099-MISC-royalties', form: '1099-MISC box 2 (royalties)',
    thresholdCents: 1_000, validFrom: '2020-01-01',
    source: { authority: 'Internal Revenue Service', url: IRS_1099, retrieved: CHECKED },
    note: '$10 — royalties have their own floor and did not change with the 2026 increase',
  },
  {
    kind: '1099-MISC-attorney', form: '1099-MISC box 10 (gross proceeds paid to an attorney)',
    thresholdCents: 60_000, validFrom: '2020-01-01',
    source: { authority: 'Internal Revenue Service', url: IRS_ABOUT, retrieved: CHECKED },
    note: '$600 — gross proceeds to an attorney are reported regardless of the ordinary threshold; the payment is often reportable even when the payee is a corporation, which the instructions govern',
  },
];

export function threshold1099Row(kind: Form1099ThresholdKind, year: number): Form1099ThresholdRow | undefined {
  return rowIn(US_1099_THRESHOLDS, kind, year);
}

function rowIn(rows: readonly Form1099ThresholdRow[], kind: Form1099ThresholdKind, year: number): Form1099ThresholdRow | undefined {
  const from = `${year}-01-01`;
  return rows.find(r => r.kind === kind && r.validFrom <= from && (!r.validTo || from <= r.validTo));
}

export function threshold1099CentsFor(kind: Form1099ThresholdKind, year: number): number {
  if (!Number.isInteger(year) || year < 2020 || year > 2099) throw new Error('Unsupported 1099 tax year.');
  const row = threshold1099Row(kind, year);
  if (!row) throw new Error(`No IRS 1099 threshold is recorded for ${year} yet; the ordinary floor is inflation-adjusted after 2026.`);
  return row.thresholdCents;
}

export function is1099Reportable(kind: Form1099ThresholdKind, year: number, paidCents: number): boolean {
  if (!Number.isSafeInteger(paidCents) || paidCents < 0) throw new Error('The 1099 total must be whole cents.');
  return paidCents >= threshold1099CentsFor(kind, year);
}

export function us1099ThresholdProblems(rows: readonly Form1099ThresholdRow[] = US_1099_THRESHOLDS): string[] {
  const problems: string[] = [];
  const cents = (kind: Form1099ThresholdKind, year: number) => rowIn(rows, kind, year)?.thresholdCents;
  for (const row of rows) {
    if (!/^https:\/\//.test(row.source.url)) problems.push(`${row.kind} ${row.validFrom}: the source must be an https URL`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.validFrom)) problems.push(`${row.kind} ${row.validFrom}: validFrom is not a date`);
    if (row.validTo && !/^\d{4}-\d{2}-\d{2}$/.test(row.validTo)) problems.push(`${row.kind} ${row.validFrom}: validTo is not a date`);
    if (row.validTo && row.validFrom > row.validTo) problems.push(`${row.kind} ${row.validFrom}: the row ends before it starts`);
    if (!Number.isSafeInteger(row.thresholdCents) || row.thresholdCents <= 0) problems.push(`${row.kind} ${row.validFrom}: the threshold is not whole positive cents`);
  }
  for (const year of [2020, 2021, 2022, 2023, 2024, 2025, 2026, 2027]) {
    for (const kind of ['1099-NEC', '1099-MISC-ordinary'] as const) {
      if (!rowIn(rows, kind, year)) problems.push(`${kind}: no row covers ${year}`);
    }
  }
  if (cents('1099-NEC', 2025) !== 60_000) problems.push('2025 1099-NEC should be $600');
  if (cents('1099-NEC', 2026) !== 200_000) problems.push('2026 1099-NEC should be $2,000');
  if (cents('1099-NEC', 2027) !== 210_000) problems.push('2027 1099-NEC should be $2,100');
  if (cents('1099-MISC-ordinary', 2027) !== 210_000) problems.push('2027 1099-MISC should be $2,100');
  if (cents('1099-MISC-royalties', 2026) !== 1_000) problems.push('royalties should stay at $10');
  if (cents('1099-MISC-attorney', 2026) !== 60_000) problems.push('attorney proceeds should stay at $600');
  return problems;
}
