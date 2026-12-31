/**
 * D-36 (us-a): the GSA per diem import read to the letter — every refusal in its own words, the columns found by
 * name (spaces and case aside), season days in all the shapes the file uses, the fiscal year from the rate columns,
 * a fiscal-year column or the person's choice, and the A-76 rows and CSV it writes. Amounts are worked by hand:
 * Houston's M&IE $80 a day is 8,000 cents, and the first and last day of travel at 75% are $60.00.
 *
 * Mutants left on purpose in this group's Stryker run: the two size limits' `>` → `>=`. No mutation run covers them.
 * gsa-per-diem-limits.test.ts checks the unmutated source at both limits in the ordinary unit run, so it would fail if
 * either mutation were applied. It reads a file of exactly 12,000,000 characters and one of 50,001 parsed rows
 * (1 header and 50,000 data rows), which takes about 2 s. Stryker's runner runs every test of the group for every mutant,
 * so here it doubled the job to past its hour.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GSA_PER_DIEM_FILES_URL, findGsaLocality, gsaLocalitiesCsvRows, gsaLocalitiesToPerDiemRows, readGsaPerDiemCsv,
} from '../areas/tax/domain/tax/gsaPerDiemImport';

const csv = (rows: string[][]) => rows.map(r => r.map(c => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
const HEADER = [' State ', 'Destination ', 'County / Location Defined', 'Season Begin', 'Season End', 'FY26 Lodging Rate', 'FY26 M&IE Rate'];
const NYC = 'Bronx, Kings, New York, Queens, Richmond';
/** The refusal of a file, word for word. */
const refusal = (content: string, options?: { fiscalYear?: number }) => {
  try {
    readGsaPerDiemCsv(content, options);
  } catch (err) {
    return (err as Error).message;
  }
  assert.fail('the file was read');
};
/** The refusal of one bad locality row under the FY26 header (row 2 of the file). */
const rowRefusal = (row: string[], header = HEADER) => refusal(csv([header, row]));

test('D-36 us-a GSA: a file is read by column name; seasons join one locality, the standard row is kept apart', () => {
  const read = readGsaPerDiemCsv(csv([
    ['note line above the header'],
    HEADER,
    ['', 'Standard CONUS rate', '', '', '', '$110', '$68'],
    ['tx', ' Houston ', ' Harris ', '', '', ' $150 ', ' $80 '],
    ['NY', 'New York City', NYC, 'Oct 1', 'December 31', '$1,050.25', '92'],
    ['NY', 'new york city', NYC.toUpperCase(), 'jan  1', '3/31', '219', '92.00'],
    ['NY', 'New York City', NYC, '4/1/2026', '9/30/26', '$1,050.25', '92'],
    ['AL', 'Birmingham', 'Jefferson', '', '', '', '$74.5'],
    ['AL', 'Auburn', 'Lee', 'Apr 1', 'Jul 4', '', '$74'],
    ['AL', 'Auburn', 'Lee', 'Aug 31', 'Nov 30', '', '$74'],
  ]));
  assert.deepEqual(read, {
    fiscalYear: 2026,
    standardMieCents: 6_800,
    standardLodgingCents: 11_000,
    localities: [
      { fiscalYear: 2026, state: 'AL', destination: 'Auburn', county: 'Lee', mieCents: 7_400, seasons: [
        { lodgingCents: null, begin: '2026-04-01', end: '2026-07-04' },
        // August is in the fiscal year's own calendar year, November in the one before
        { lodgingCents: null, begin: '2026-08-31', end: '2025-11-30' },
      ] },
      { fiscalYear: 2026, state: 'AL', destination: 'Birmingham', county: 'Jefferson', mieCents: 7_450, seasons: [{ lodgingCents: null }] },
      { fiscalYear: 2026, state: 'NY', destination: 'New York City', county: NYC, mieCents: 9_200, seasons: [
        { lodgingCents: 105_025, begin: '2025-10-01', end: '2025-12-31' },
        { lodgingCents: 21_900, begin: '2026-01-01', end: '2026-03-31' },
        { lodgingCents: 105_025, begin: '2026-04-01', end: '2026-09-30' },
      ] },
      { fiscalYear: 2026, state: 'TX', destination: 'Houston', county: 'Harris', mieCents: 8_000, seasons: [{ lodgingCents: 15_000 }] },
    ],
  });
  assert.equal(findGsaLocality(read.localities, '  houston, tx '), read.localities[3]);
  assert.equal(findGsaLocality(read.localities, '   '), null);
  assert.equal(findGsaLocality([{ ...read.localities[3], destination: '', state: '' }], ''), null);

  assert.deepEqual(gsaLocalitiesToPerDiemRows(read.localities, '2026-11-01').map(r => r.note), [
    'FY2026 locality (Lee) read from the GSA per diem rates file. Lodging is separate. The first and last day of travel are 75% ($55.50).',
    'FY2026 locality (Jefferson) read from the GSA per diem rates file. Lodging is separate. The first and last day of travel are 75% ($55.88).',
    `FY2026 locality (${NYC}) read from the GSA per diem rates file. Lodging is separate (cap $219–$1050 by season a night). The first and last day of travel are 75% ($69.00).`,
    'FY2026 locality (Harris) read from the GSA per diem rates file. Lodging is separate (cap $150 a night). The first and last day of travel are 75% ($60.00).',
  ]);
  assert.deepEqual(gsaLocalitiesToPerDiemRows([read.localities[3]], '2026-11-01')[0], {
    country: 'US',
    area: 'Houston, TX locality, meals and incidental expenses (M&IE)',
    currency: 'USD',
    dailyCents: 8_000,
    validFrom: '2025-10-01',
    validTo: '2026-09-30',
    source: { authority: 'U.S. General Services Administration', url: GSA_PER_DIEM_FILES_URL, retrieved: '2026-11-01', status: 'calculation' },
    note: 'FY2026 locality (Harris) read from the GSA per diem rates file. Lodging is separate (cap $150 a night). The first and last day of travel are 75% ($60.00).',
  });
  assert.deepEqual(gsaLocalitiesCsvRows(read.localities, '2026-11-01'), [
    ['2026', 'AL', 'Auburn', 'Lee', '74.00', '', `U.S. General Services Administration, ${GSA_PER_DIEM_FILES_URL}`, '2026-11-01'],
    ['2026', 'AL', 'Birmingham', 'Jefferson', '74.50', '', `U.S. General Services Administration, ${GSA_PER_DIEM_FILES_URL}`, '2026-11-01'],
    ['2026', 'NY', 'New York City', NYC, '92.00', '1050.25 / 219.00', `U.S. General Services Administration, ${GSA_PER_DIEM_FILES_URL}`, '2026-11-01'],
    ['2026', 'TX', 'Houston', 'Harris', '80.00', '150.00', `U.S. General Services Administration, ${GSA_PER_DIEM_FILES_URL}`, '2026-11-01'],
  ]);
});

test('D-36 us-a GSA: the fiscal year comes from the rate columns, a fiscal-year column or the person, never the amounts', () => {
  const plain = ['State', 'City', 'County', 'Lodging', 'Meals'];
  const houston = ['TX', 'Houston', 'Harris', '150', '80'];
  const year = (header: string[], rows: string[][], options?: { fiscalYear?: number }) => readGsaPerDiemCsv(csv([header, ...rows]), options).fiscalYear;
  assert.equal(year(['State', 'City', 'County', 'FY 2025 Lodging', 'FY 2025 MIE'], [houston]), 2025);
  assert.equal(year(['State', 'City', 'County', 'Lodging', 'fy2027 meals'], [houston]), 2027);
  assert.equal(year(['State', 'City', 'County', 'Lodging', 'FY00 meals'], [houston]), 2000);
  assert.equal(year(['State', 'City', 'County', 'Lodging', 'FY2100 meals'], [houston]), 2100);
  // a year outside 2000–2100 in a column name is not a fiscal year, so the person's choice stands
  assert.equal(year(['State', 'City', 'County', 'Lodging', 'FY1999 meals'], [houston], { fiscalYear: 2026 }), 2026);
  assert.equal(year(['State', 'City', 'County', 'Lodging', 'FY2101 meals'], [houston], { fiscalYear: 2026 }), 2026);
  assert.equal(year(plain, [houston], { fiscalYear: 2024 }), 2024);
  assert.equal(year([...plain, 'Fiscal  Year'], [[...houston, ' 2025 ']]), 2025);
  assert.equal(year([...plain, 'FY'], [[...houston, '2025'], [...houston, '']]), 2025);
  assert.equal(refusal(csv([['State', 'City', 'County', 'FY25 Lodging', 'FY25 Meals'], houston]), { fiscalYear: 2026 }),
    'The file\'s rate columns say fiscal year 2025, not 2026. Import it as FY2025 or choose the matching GSA file.');
  const noYear = 'The file does not say which fiscal year its rates are for (its rate columns carry no FY year and there is no fiscal-year column). Choose the fiscal year on the import screen — the year is never guessed from the amounts.';
  assert.equal(refusal(csv([plain, houston])), noYear);
  assert.equal(refusal(csv([plain, houston]), { fiscalYear: 0 }), noYear);
  assert.equal(refusal(csv([plain, houston]), { fiscalYear: 2024.5 }), noYear);
  assert.equal(refusal(csv([[...plain, 'FY'], [...houston, '2026'], [...houston, '2025']])), 'The file mixes fiscal years (2025, 2026). Import one fiscal year\'s GSA file at a time.');
  assert.equal(refusal(csv([[...plain, 'FY'], [...houston, '2026'], [...houston, '2100'], [...houston, '2024']])), 'The file mixes fiscal years (2024, 2026, 2100). Import one fiscal year\'s GSA file at a time.');
  // a fiscal year stated in the column names wins over a fiscal-year column's own
  assert.equal(year(['State', 'City', 'County', 'FY26 Lodging', 'FY26 Meals', 'FY'], [[...houston, '2026']]), 2026);
  // a season read before the year is known is placed in the year the file states
  assert.deepEqual(readGsaPerDiemCsv(csv([[...plain, 'Season Start', 'FY'], [...houston, 'Oct 1', '2026']])).localities[0].seasons, [{ lodgingCents: 15_000, begin: '2025-10-01' }]);
});

test('D-36 us-a GSA: a fiscal-year cell that is not a year from 2000 to 2100 is refused', () => {
  const header = ['State', 'City', 'County', 'Meals', 'FY'];
  // the rate columns state FY26, so the file gets as far as its rows
  const bad = (cell: string) => rowRefusal(['TX', 'Houston', 'Harris', '80', cell], ['State', 'City', 'County', 'FY26 Meals', 'FY']);
  for (const cell of ['1999', '2101', '2026.5', 'next']) {
    assert.equal(bad(cell), `Nothing was imported. Row 2: the fiscal year "${cell}" is not a year like 2026`);
  }
  assert.equal(bad(' 1999 '), 'Nothing was imported. Row 2: the fiscal year "1999" is not a year like 2026');
  for (const cell of ['2000', '2100']) assert.equal(readGsaPerDiemCsv(csv([header, ['TX', 'Houston', 'Harris', '80', cell]])).fiscalYear, Number(cell));
});

test('D-36 us-a GSA: the header must name State, Destination (or City), County and M&IE, within the first six rows', () => {
  const noHeader = `No header row with State and Destination columns was found in the first rows. Download the "FY Per Diem Rates" workbook from the GSA per diem files page (${GSA_PER_DIEM_FILES_URL}) and save its rates sheet as CSV.`;
  assert.equal(refusal(csv([['Statement', 'Destination', 'County', 'FY26 MIE'], ['TX', 'Houston', 'Harris', '80']])), noHeader);
  assert.equal(refusal(csv([['State', 'Place', 'County', 'FY26 MIE'], ['TX', 'Houston', 'Harris', '80']])), noHeader);
  assert.equal(refusal(csv([['Destination', 'County', 'FY26 MIE'], ['Houston', 'Harris', '80']])), noHeader);
  assert.equal(refusal(csv([...Array.from({ length: 6 }, (_, i) => [`line ${i}`]), ['State', 'City', 'County', 'FY26 MIE'], ['TX', 'Houston', 'Harris', '80']])), noHeader);
  // the sixth row is still looked at; a City column counts as the destination
  const sixth = readGsaPerDiemCsv(csv([...Array.from({ length: 5 }, (_, i) => [`line ${i}`]), ['State', 'City', 'County', 'FY26 MIE'], ['TX', 'Houston', 'Harris', '80']]));
  assert.equal(sixth.localities[0].destination, 'Houston');
  assert.equal(refusal(csv([['State', 'Destination', 'County', 'FY26 Lodging'], ['TX', 'Houston', 'Harris', '150']])),
    'No meals-and-incidental (M&IE) rate column was found. The GSA rates file names it like "FY26 MIE Rate" — check the rates sheet was the one saved as CSV.');
  assert.equal(refusal(csv([['State', 'Destination', 'Location', 'FY26 MIE'], ['TX', 'Houston', 'Harris', '80']])),
    'No County / Location Defined column was found — the county is what makes a locality unambiguous, so the file is not read without it.');
  // first columns are found too (column 0 is a column)
  const first = readGsaPerDiemCsv(csv([['County', 'FY26 Meals', 'Lodging', 'Season Begin', 'Season End', 'State', 'Destination'], ['Harris', '80', '150', 'Oct 1', 'Sep 30', 'TX', 'Houston']]));
  assert.deepEqual(first.localities[0].seasons, [{ lodgingCents: 15_000, begin: '2025-10-01', end: '2026-09-30' }]);
  const meals = readGsaPerDiemCsv(csv([['FY26 MIE', 'State', 'Destination', 'County'], ['80', 'TX', 'Houston', 'Harris']]));
  assert.equal(meals.localities[0].mieCents, 8_000);
  // the season columns are told apart by their own words; a lodging column is not a season
  const seasons = readGsaPerDiemCsv(csv([['State', 'City', 'County', 'Begin', 'Season End', 'Season Start', 'FY26 MIE', 'Lodging'], ['TX', 'Houston', 'Harris', 'Jan 1', 'Sep 30', 'Oct 1', '80', '']]));
  assert.deepEqual(seasons.localities[0].seasons, [{ lodgingCents: null, begin: '2025-10-01', end: '2026-09-30' }]);
  assert.deepEqual(readGsaPerDiemCsv(csv([['State', 'City', 'County', 'End', 'FY26 MIE'], ['TX', 'Houston', 'Harris', 'Jan 1', '80']])).localities[0].seasons, [{ lodgingCents: null }]);
  assert.equal(refusal(csv([['State', 'City', 'County', 'FY26 MIE']])), 'The file has no locality rows below its header.');
  assert.equal(refusal(csv([['State', 'City', 'County', 'FY26 MIE'], ['', 'Standard rate', '', '68']])), 'The file has no locality rows below its header.');
});

test('D-36 us-a GSA: an amount must be dollars and cents from $0.01 to $10,000', () => {
  const mie = (cell: string) => rowRefusal(['TX', 'Houston', 'Harris', '', '', '', cell]);
  for (const cell of ['80$', 'x80', '80x', '80.123', '$', '8 0', '80.']) {
    assert.equal(mie(cell), `Nothing was imported. Row 2: the M&IE rate "${cell}" is not a dollar amount`);
  }
  assert.equal(mie(' 80$ '), 'Nothing was imported. Row 2: the M&IE rate "80$" is not a dollar amount');
  assert.equal(mie(' 0 '), 'Nothing was imported. Row 2: the M&IE rate "0" is outside $0.01–$10,000 — check the file is the GSA per diem rates file');
  assert.equal(mie('$10,000.01'), 'Nothing was imported. Row 2: the M&IE rate "$10,000.01" is outside $0.01–$10,000 — check the file is the GSA per diem rates file');
  assert.equal(rowRefusal(['TX', 'Houston', 'Harris', '', '', 'abc', '80']), 'Nothing was imported. Row 2: the lodging rate "abc" is not a dollar amount');
  const read = (cell: string) => readGsaPerDiemCsv(csv([HEADER, ['TX', 'Houston', 'Harris', '', '', '', cell]])).localities[0].mieCents;
  assert.equal(read('$0.01'), 1);
  assert.equal(read('$10,000'), 1_000_000);
  assert.equal(read('1,234.5'), 123_450);
  assert.equal(read('$9,999.99'), 999_999);
});

test('D-36 us-a GSA: a season day is a month and day (named, abbreviated or numeric) that exists in the fiscal year', () => {
  const day = (cell: string, header = HEADER) => readGsaPerDiemCsv(csv([header, ['TX', 'Houston', 'Harris', cell, '', '', '80']])).localities[0].seasons[0].begin;
  assert.equal(day('October 1'), '2025-10-01');
  assert.equal(day('oct  15'), '2025-10-15');
  assert.equal(day('Sept 30'), '2026-09-30');
  assert.equal(day('10/1'), '2025-10-01');
  assert.equal(day('3/15'), '2026-03-15');
  assert.equal(day('12/31/2025'), '2025-12-31');
  assert.equal(day('2/9/26'), '2026-02-09');
  assert.equal(day('Feb 29', [...HEADER.slice(0, 5), 'FY24 Lodging', 'FY24 MIE']), '2024-02-29');
  const notADay = (cell: string) => `Nothing was imported. Row 2: the season date "${cell}" is not a month and day like "October 1"`;
  const bad = (cell: string) => rowRefusal(['TX', 'Houston', 'Harris', cell, '', '', '80']);
  for (const cell of ['13/1', '0/5', '2/0', '1/32', 'x3/1', '3/1x', '3/1/2', '3/1/20266', '123/1', '1/123', '1 oct 1', 'oct 1 x', 'soon', 'oct', 'ctober 1', 'Oct 123']) {
    assert.equal(bad(cell), notADay(cell), cell);
  }
  assert.equal(bad(' 13/1 '), notADay('13/1'));
  assert.equal(bad('Feb 29'), 'Nothing was imported. Row 2: the season date "Feb 29" is not a real day in fiscal year 2026');
  assert.equal(bad(' 2/30 '), 'Nothing was imported. Row 2: the season date "2/30" is not a real day in fiscal year 2026');
  assert.equal(rowRefusal(['TX', 'Houston', 'Harris', '', ' June 31 ', '', '80']), 'Nothing was imported. Row 2: the season date "June 31" is not a real day in fiscal year 2026');
});

test('D-36 us-a GSA: a bad locality row is named; every problem is listed, the first 20 at most', () => {
  assert.equal(rowRefusal([' t ', 'Houston', 'Harris', '', '', '', '80']), 'Nothing was imported. Row 2: the state "t" is not a two-letter state code');
  assert.equal(rowRefusal(['TXS', 'Houston', 'Harris', '', '', '', '80']), 'Nothing was imported. Row 2: the state "TXS" is not a two-letter state code');
  assert.equal(rowRefusal(['', 'Houston', 'Harris', '', '', '', '80']), 'Nothing was imported. Row 2: the state "" is not a two-letter state code');
  assert.equal(rowRefusal(['TX', '  ', 'Harris', '', '', '', '80']), 'Nothing was imported. Row 2: the destination is empty');
  assert.equal(rowRefusal(['TX', 'Houston', '  ', '', '', '', '80']), 'Nothing was imported. Row 2: Houston, TX has no county / location defined');
  assert.equal(refusal(csv([HEADER, ['TX', 'Houston', 'Harris', '', '', '', '80'], ['TX', 'HOUSTON', 'harris', '', '', '', '$80.50']])),
    'Nothing was imported. Row 3: HOUSTON, TX has two different M&IE rates ($80.00 and $80.50) — the GSA file sets one M&IE per locality, so the file is not read');
  // two standard rows must agree; a standard row has no state
  assert.equal(refusal(csv([HEADER, ['', 'Standard rate', '', '', '', '', '68'], ['', 'standard', '', '', '', '', '69'], ['TX', 'Houston', 'Harris', '', '', '', '80']])),
    'Nothing was imported. Row 3: a second standard-rate row gives a different M&IE — the file is not read');
  const twice = readGsaPerDiemCsv(csv([HEADER, ['', 'Standard rate', '', '', '', '110', '68'], ['', 'Standard rate', '', '', '', '', '68'], ['TX', 'Houston', 'Harris', '', '', '', '80']]));
  assert.deepEqual([twice.standardMieCents, twice.standardLodgingCents], [6_800, null]);
  const noStateNotStandard = readGsaPerDiemCsv(csv([HEADER, ['TX', 'Standard City', 'Harris', '', '', '', '80']]));
  assert.equal(noStateNotStandard.standardMieCents, null);
  assert.equal(noStateNotStandard.localities[0].destination, 'Standard City');

  const bad = (n: number) => csv([HEADER, ...Array.from({ length: n }, (_, i) => ['TX', `Place ${i}`, 'Harris', '', '', '', 'x'])]);
  const parts = (n: number) => Array.from({ length: n }, (_, i) => `Row ${i + 2}: the M&IE rate "x" is not a dollar amount`).join('; ');
  assert.equal(refusal(bad(19)), `Nothing was imported. ${parts(19)}`);
  assert.equal(refusal(bad(20)), `Nothing was imported. The first 20 problems: ${parts(20)}`);
  assert.equal(refusal(bad(25)), `Nothing was imported. The first 20 problems: ${parts(20)}`);
});

test('D-36 us-a GSA: the size limits are stated before anything is read', () => {
  assert.equal(refusal('x'.repeat(12_000_001)), 'The file is over the 12 MB import limit. The GSA per diem rates workbook is well under 1 MB — the ZIP code file for developers is not read here.');
  const rows = (n: number) => `State,City,County,FY26 MIE\n${'TX,Houston,Harris,80\n'.repeat(n)}`;
  assert.equal(refusal(rows(50_001)), 'The file has over 50,000 rows — the GSA per diem rates file lists a few hundred localities. The ZIP code file for developers is not read here.');
  // a file exactly at either limit is read: gsa-per-diem-limits.test.ts, kept out of the Stryker run (see the header)
  assert.equal(refusal(undefined as unknown as string), `No header row with State and Destination columns was found in the first rows. Download the "FY Per Diem Rates" workbook from the GSA per diem files page (${GSA_PER_DIEM_FILES_URL}) and save its rates sheet as CSV.`);
});
