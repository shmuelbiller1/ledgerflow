/**
 * D-36 (us-a): the five state local-rate importers read to the letter — each state's own publication page, every
 * heading the layout check accepts, every refusal in its own words, and rates in every unit the publications use.
 * Rates are worked by hand: Texas publishes fractions (.0825 is 8.25%), the others percentage points (7.975 is
 * 7.975%, a fraction of 0.07975); 8¼ is 8.25%, 8-3/4 is 8.75%.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseColoradoLocalRates, parseRateFraction, parseStateLocalRateRows, type LocalRateState,
} from '../lib/tax/stateLocalRateImporters';

const FROM = '2026-10-01';
const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  assert.fail('no error');
};

test('D-36 us-a local rates: each state is read from its own publication page, whole rows as published', () => {
  const tx = parseStateLocalRateRows('TX', [['Name', 'Local Code', 'Local Rate', 'Total Rate'], [' Dallas ', ' 2057000 ', '.020000', '.082500'], ['Austin', '2227000', '.02', '']], FROM);
  assert.deepEqual(tx, {
    rows: [
      { state: 'TX', jurisdiction: 'Dallas', rate: 0.0825, validFrom: FROM, validTo: null, source: 'https://comptroller.texas.gov/taxes/sales/city.php', basis: 'combined', sourceRow: 2, code: '2057000' },
      { state: 'TX', jurisdiction: 'Austin', rate: 0.02, validFrom: FROM, validTo: null, source: 'https://comptroller.texas.gov/taxes/sales/city.php', basis: 'component', sourceRow: 3, code: '2227000' },
    ],
    issues: [],
    readyForTaxCalculation: false,
  });
  assert.deepEqual(parseStateLocalRateRows('CA', [['Location', 'Rate'], ['', ''], ['Fresno', '7.975']], FROM, { validTo: '2026-12-31', edition: 'Q4 2026' }).rows, [
    { state: 'CA', jurisdiction: 'Fresno', rate: 0.07975, validFrom: FROM, validTo: '2026-12-31', source: 'https://cdtfa.ca.gov/taxes-and-fees/sales-use-tax-rates.htm', basis: 'combined', sourceRow: 3, edition: 'Q4 2026' },
  ]);
  assert.deepEqual(parseStateLocalRateRows('NY', [['County or other locality', 'Tax rate %', 'Reporting code'], ['Albany', '8', '0181']], FROM).rows, [
    { state: 'NY', jurisdiction: 'Albany', rate: 0.08, validFrom: FROM, validTo: null, source: 'https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/sales_tax_rate_publications.htm', basis: 'combined', sourceRow: 2, code: '0181' },
  ]);
  assert.deepEqual(parseStateLocalRateRows('WA', [['ZIP', 'ZIP+4 Low', 'ZIP+4 High', 'Location Code', 'Rate'], ['98101', '0000', '9999', '1726', '.1035']], FROM).rows, [
    { state: 'WA', jurisdiction: 'ZIP region', rate: 0.1035, validFrom: FROM, validTo: null, source: 'https://dor.wa.gov/taxes-rates/sales-use-tax-rates/downloadable-database', basis: 'combined', sourceRow: 2, code: '1726', zip: '98101', zip4Low: '0000', zip4High: '9999' },
  ]);
  assert.deepEqual(parseColoradoLocalRates([['Location', 'Sales Tax Rate', 'Location Code'], ['Denver', '4.81', '0101']], FROM).rows, [
    { state: 'CO', jurisdiction: 'Denver', rate: 0.0481, validFrom: FROM, validTo: null, source: 'https://tax.colorado.gov/DR1002', basis: 'component', sourceRow: 2, code: '0101' },
  ]);
});

/** One heading of each required group (the given one for `group`, the first for the rest) and a valid row. */
const LAYOUTS: Record<LocalRateState, { groups: string[][]; row: (heading: string[]) => string[] }> = {
  TX: { groups: [['Name', 'City County Name'], ['Local Code'], ['Local Rate', 'Total Rate']], row: () => ['Austin', '2227000', '.02'] },
  CA: { groups: [['Location', 'City', 'City County'], ['Rate', 'Tax Rate', 'Total Rate']], row: () => ['Fresno', '7.975'] },
  NY: { groups: [['County or other locality', 'Jurisdiction', 'Taxing Jurisdiction'], ['Tax rate %', 'Tax Rate', 'Rate'], ['Reporting code', 'Code']], row: () => ['Albany', '8', '0181'] },
  WA: { groups: [['ZIP', 'ZIP Code', 'ZIP5'], ['ZIP+4 Low', 'Zip4Low', 'Low', 'Plus4 Low'], ['ZIP+4 High', 'Zip4High', 'High', 'Plus4 High'], ['Location Code', 'Location ID'], ['Rate', 'Combined Rate', 'Total Rate']], row: () => ['98101', '0000', '9999', '1726', '.1035'] },
  CO: { groups: [['Location', 'Taxing Jurisdiction', 'City County', 'Jurisdiction'], ['Sales Tax Rate', 'Sales Rate', 'Tax Rate', 'Rate']], row: () => ['Denver', '4.81'] },
};

test('D-36 us-a local rates: every heading a publication uses is accepted, and read', () => {
  for (const [state, layout] of Object.entries(LAYOUTS) as Array<[LocalRateState, (typeof LAYOUTS)[LocalRateState]]>) {
    layout.groups.forEach((group, g) => {
      for (const name of group) {
        const headers = layout.groups.map((other, o) => (o === g ? name : other[0]));
        // spaces, case and punctuation in a heading do not matter
        const result = parseStateLocalRateRows(state, [headers.map(h => ` ${h.toUpperCase().replace(/ /g, '_')} `), layout.row(headers)], FROM);
        assert.deepEqual(result.issues, [], `${state} ${name}`);
        assert.equal(result.rows.length, 1, `${state} ${name}`);
      }
    });
  }
  // Washington names the place in any of four headings, Texas reads the total over the local rate
  for (const name of ['Location', 'Jurisdiction', 'City', 'Location Name']) {
    const r = parseStateLocalRateRows('WA', [['ZIP', 'Low', 'High', 'Location ID', 'Rate', name], ['98101', '0000', '9999', '1726', '.1035', 'Seattle']], FROM);
    assert.equal(r.rows[0].jurisdiction, 'Seattle', name);
  }
  assert.equal(parseStateLocalRateRows('TX', [['City County Name', 'Local Code', 'Total Rate'], ['Dallas', '2057000', '.0825']], FROM).rows[0].basis, 'combined');
  assert.equal(parseStateLocalRateRows('CA', [['City', 'Tax Rate', 'Type'], ['Fresno', '7.975', 'City']], FROM).rows[0].code, 'City');
  assert.equal(parseStateLocalRateRows('CO', [['Jurisdiction', 'Rate', 'Code'], ['Denver', '4.81', '0101']], FROM).rows[0].code, '0101');
  assert.equal(parseStateLocalRateRows('NY', [['Taxing Jurisdiction', 'Rate', 'Code'], ['Albany', '8', '0181']], FROM).rows[0].code, '0181');
});

test('D-36 us-a local rates: a layout that is missing, duplicated, unknown or ambiguous stops the import', () => {
  assert.equal(error(() => parseStateLocalRateRows('TX', [], FROM)), 'Missing column headings.');
  assert.equal(error(() => parseStateLocalRateRows('TX', [[]], FROM)), 'Missing column headings.');
  assert.equal(error(() => parseStateLocalRateRows('TX', [['', '  ']], FROM)), 'Missing column headings.');
  assert.equal(error(() => parseStateLocalRateRows('TX', [['Name', 'Local Code', 'Local Rate', ' name ']], FROM)), 'Duplicate column heading:  name ');
  assert.equal(error(() => parseStateLocalRateRows('TX', [['Name', 'Local-Rate', 'Local Code', 'local rate']], FROM)), 'Duplicate column heading: local rate');
  // blank headings are not duplicates of each other
  assert.equal(parseStateLocalRateRows('TX', [['Name', '', 'Local Code', '', 'Local Rate'], ['Austin', 'x', '2227000', 'y', '.02']], FROM).rows.length, 1);
  assert.equal(error(() => parseStateLocalRateRows('TX', [['Name', 'Code', 'Local Rate']], FROM)), 'Unrecognized source headings: expected Local Code. Review the publication layout.');
  assert.equal(error(() => parseStateLocalRateRows('CO', [['Location', 'Percent']], FROM)), 'Unrecognized source headings: expected Sales Tax Rate / Sales Rate / Tax Rate / Rate. Review the publication layout.');
  assert.equal(error(() => parseStateLocalRateRows('CA', [['Location', 'City', 'Rate']], FROM)), 'Ambiguous source headings for Location / City / City County; review column mapping.');
  assert.equal(error(() => parseStateLocalRateRows('TX', [['Name', 'City County Name', 'Local Code', 'Local Rate']], FROM)), 'Ambiguous source headings for Name / City County Name; review column mapping.');
  assert.equal(error(() => parseStateLocalRateRows('WA', [['ZIP', 'Low', 'High', 'Location ID', 'Rate', 'Total Rate']], FROM)), 'Ambiguous source headings for Rate / Combined Rate / Total Rate; review column mapping.');
  assert.equal(error(() => parseStateLocalRateRows('ZZ' as LocalRateState, [['Name']], FROM)), 'Unsupported state source.');
  assert.equal(error(() => parseStateLocalRateRows('toString' as LocalRateState, [['Name']], FROM)), 'Unsupported state source.');
});

test('D-36 us-a local rates: the dates, the publication link and the edition are checked before any row', () => {
  const ca = (validFrom: string, options = {}) => parseStateLocalRateRows('CA', [['Location', 'Rate'], ['Fresno', '7.975']], validFrom, options);
  assert.equal(error(() => ca('2026-02-30')), 'Supply a valid effective date from the source publication.');
  const end = 'Invalid publication end date: it must be a real date on or after validFrom.';
  assert.equal(error(() => ca(FROM, { validTo: '2026-09-30' })), end);
  assert.equal(error(() => ca(FROM, { validTo: '2026-13-01' })), end);
  assert.equal(error(() => ca(FROM, { validTo: '' })), end);
  assert.equal(ca(FROM, { validTo: FROM }).rows[0].validTo, FROM);
  const https = 'The source publication must have an HTTPS URL.';
  for (const publicationUrl of ['not a url', 'http://cdtfa.ca.gov/x', 'https://example.com/x', 'https://user@cdtfa.ca.gov/x', 'https://:secret@cdtfa.ca.gov/x', 'https://www.cdtfa.ca.gov/x']) {
    assert.equal(error(() => ca(FROM, { publicationUrl })), https, publicationUrl);
  }
  assert.equal(ca(FROM, { publicationUrl: 'https://CDTFA.ca.gov/taxes-and-fees/Q4 2026.pdf' }).rows[0].source, 'https://cdtfa.ca.gov/taxes-and-fees/Q4%202026.pdf');
  const edition = 'Edition identifier must be 1–160 nonblank characters.';
  assert.equal(error(() => ca(FROM, { edition: '' })), edition);
  assert.equal(error(() => ca(FROM, { edition: '   ' })), edition);
  assert.equal(error(() => ca(FROM, { edition: 'x'.repeat(161) })), edition);
  assert.equal(ca(FROM, { edition: 'x'.repeat(160) }).rows[0].edition, 'x'.repeat(160));
});

test('D-36 us-a local rates: a row that cannot be read is an issue with its row number; no valid row rejects the import', () => {
  const none = { row: 1, reason: 'No valid source rows; reject this import.' };
  assert.deepEqual(parseStateLocalRateRows('TX', [['Name', 'Local Code', 'Local Rate'], ['Austin', ' ', '.02']], FROM).issues, [{ row: 2, reason: 'Missing Texas local code.' }, none]);
  assert.deepEqual(parseStateLocalRateRows('NY', [['Jurisdiction', 'Rate', 'Code'], ['Albany', '8', '']], FROM).issues, [{ row: 2, reason: 'Missing New York reporting code.' }, none]);
  assert.deepEqual(parseStateLocalRateRows('CA', [['Location', 'Rate'], ['Fresno', ''], ['', '7.975'], ['Fresno', '7.9.75']], FROM).issues, [
    { row: 2, reason: 'Missing jurisdiction or rate.' },
    { row: 3, reason: 'Missing jurisdiction or rate.' },
    { row: 4, reason: 'Rate is not numeric or has an unsupported format.' },
    none,
  ]);
  const wa = (cells: string[]) => parseStateLocalRateRows('WA', [['ZIP', 'Low', 'High', 'Location ID', 'Rate'], cells], FROM).issues[0]?.reason;
  const zip = 'Washington entry must include a five-digit ZIP (preserve leading zeroes).';
  const interval = 'Washington staging requires a complete, ordered ZIP+4 interval.';
  assert.equal(wa(['9810', '0000', '9999', '1726', '.1']), zip);
  assert.equal(wa(['981011', '0000', '9999', '1726', '.1']), zip);
  assert.equal(wa(['x98101', '0000', '9999', '1726', '.1']), zip);
  assert.equal(wa(['98101', '000', '9999', '1726', '.1']), interval);
  assert.equal(wa(['98101', '00000', '9999', '1726', '.1']), interval);
  assert.equal(wa(['98101', 'x0000', '9999', '1726', '.1']), interval);
  assert.equal(wa(['98101', '0000', '999', '1726', '.1']), interval);
  assert.equal(wa(['98101', '0000', '99999', '1726', '.1']), interval);
  assert.equal(wa(['98101', '0000', '9999x', '1726', '.1']), interval);
  assert.equal(wa(['98101', '5000', '4999', '1726', '.1']), interval);
  assert.equal(wa(['98101', '5000', '5000', '1726', '.1']), undefined);
  assert.equal(wa(['98101', '0000', '9999', '', '.1']), 'Missing Washington location code.');
  assert.equal(wa(['98101', '0000', '9999', '1726', '.21']), 'Rate exceeds the 0–20% staging validation range or has the wrong units.');
});

test('D-36 us-a local rates: a repeated row is refused; two rates for one place are both kept and flagged', () => {
  const tx = parseStateLocalRateRows('TX', [
    ['Name', 'Local Code', 'Local Rate'],
    ['Austin', '1', '.02'],
    ['AUSTIN', '1', '.01'],
    ['austin', '1', '.03'],
    ['Austin', '1', '.02'],
    ['Austin', '2', '.01'],
  ], FROM);
  assert.deepEqual(tx.rows.map(r => [r.jurisdiction, r.rate, r.sourceRow]), [['Austin', 0.02, 2], ['AUSTIN', 0.01, 3], ['austin', 0.03, 4], ['Austin', 0.01, 6]]);
  assert.deepEqual(tx.issues, [
    { row: 3, reason: 'Conflicting rates for the same location key (source rows 2, 3); location must be adjudicated.' },
    { row: 4, reason: 'Conflicting rates for the same location key (source rows 2, 4); location must be adjudicated.' },
    { row: 5, reason: 'Duplicate row in this publication edition.' },
  ]);
  // the same place and rate twice, once as a component and once combined, is two rows
  const both = parseStateLocalRateRows('TX', [['Name', 'Local Code', 'Local Rate', 'Total Rate'], ['Austin', '1', '.02', ''], ['Austin', '1', '', '.02']], FROM);
  assert.deepEqual([both.rows.length, both.issues], [2, []]);
});

test('D-36 us-a local rates: Washington ZIP+4 ranges that overlap (sharing an end counts) are flagged for each pair met', () => {
  const r = parseStateLocalRateRows('WA', [
    ['ZIP', 'Low', 'High', 'Location ID', 'Rate'],
    ['98101', '5000', '9999', '1', '.1'],
    ['98101', '0000', '4999', '2', '.1'],
    ['98101', '4999', '6000', '3', '.1'],
    ['98102', '0000', '4999', '4', '.1'],
    ['98102', '5000', '9999', '5', '.1'],
    ['98103', '0000', '9999', '6', '.1'],
    ['98103', '1000', '2000', '7', '.1'],
    ['98103', '3000', '4000', '8', '.1'],
  ], FROM);
  assert.deepEqual(r.issues, [
    { row: 4, reason: 'Overlapping WA ZIP+4 coverage for 98101 (source rows 3, 4); requires manual adjudication.' },
    { row: 2, reason: 'Overlapping WA ZIP+4 coverage for 98101 (source rows 4, 2); requires manual adjudication.' },
    { row: 8, reason: 'Overlapping WA ZIP+4 coverage for 98103 (source rows 7, 8); requires manual adjudication.' },
    { row: 9, reason: 'Overlapping WA ZIP+4 coverage for 98103 (source rows 7, 9); requires manual adjudication.' },
  ]);
});

test('D-36 us-a local rates: a rate is read in the unit the publication states, never a guessed one', () => {
  assert.equal(parseRateFraction(' .0825 ', 'decimal'), 0.0825);
  assert.equal(parseRateFraction('8.25%', 'decimal'), 0.0825);
  assert.equal(parseRateFraction(' 8.25 % ', 'percentage'), 0.0825);
  assert.equal(parseRateFraction('8.25', 'percentage'), 0.0825);
  assert.equal(parseRateFraction('5%', 'auto'), 0.05);
  assert.equal(parseRateFraction('8¼', 'percentage'), 0.0825);
  assert.equal(parseRateFraction('8 ½', 'percentage'), 0.085);
  assert.equal(parseRateFraction('8  ¾%', 'decimal'), 0.0875);
  assert.equal(parseRateFraction('8-1/4', 'percentage'), 0.0825);
  assert.equal(parseRateFraction('8 3/4', 'percentage'), 0.0875);
  assert.equal(parseRateFraction('8 - 1/8', 'percentage'), 0.08125);
  assert.equal(parseRateFraction('12 1/2', 'percentage'), 0.125);
  assert.equal(parseRateFraction('.5', 'percentage'), 0.005);
  assert.equal(parseRateFraction('0', 'decimal'), 0);
  assert.equal(parseRateFraction('20%', 'decimal'), 0.2);
  assert.equal(parseRateFraction('7.9751234567', 'percentage'), 0.07975123);
  assert.equal(parseRateFraction('1,5', 'percentage'), 0.15);
  const notNumeric = 'Rate is not numeric or has an unsupported format.';
  for (const raw of ['abc', '1.', '-1', '8¼¼', 'x8', '8x', '8 1/4x', '½', '8 1/4/2', '']) assert.equal(error(() => parseRateFraction(raw, 'percentage')), notNumeric, raw);
  assert.equal(error(() => parseRateFraction('8 4/4', 'percentage')), 'Invalid fractional rate.');
  assert.equal(error(() => parseRateFraction('8 5/4', 'percentage')), 'Invalid fractional rate.');
  assert.equal(error(() => parseRateFraction('8 1/0', 'percentage')), 'Invalid fractional rate.');
  assert.equal(error(() => parseRateFraction('0.05', 'auto')), 'Ambiguous rate units: provide a fraction or explicit percent mode.');
  const range = 'Rate exceeds the 0–20% staging validation range or has the wrong units.';
  assert.equal(error(() => parseRateFraction('20.0001%', 'decimal')), range);
  assert.equal(error(() => parseRateFraction('0.21', 'decimal')), range);
  assert.equal(error(() => parseRateFraction('8.25', 'decimal')), range);
  assert.equal(error(() => parseRateFraction('9'.repeat(400), 'decimal')), range);
});
