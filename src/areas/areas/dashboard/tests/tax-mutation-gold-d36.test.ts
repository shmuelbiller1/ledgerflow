/**
 * D-36 step 2: hand-worked cases that kill the mutants Stryker left alive in the UK VAT table and Israel's
 * VAT areas (now in stryker.tax.config.mjs). The rates are the published ones, written out here by hand
 * (HMRC: 17.5% to 30 Nov 2008, 15% to 31 Dec 2009, 17.5% to 3 Jan 2011, 20% since 4 Jan 2011; Israel:
 * 18% since 1 Jan 2025, 0% in Eilat from 1 Nov 1985). Never computed by calling the code under test.
 * Tests only — no tax code changed.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { UK_VAT_RATES, ukVatRateTable, ukVatReducedFor, type UkVatRow } from '../areas/tax/domain/tax/ukVat';
import { IL_VAT_SPECIAL_AREAS, ilVatAreaKeyFor, ilVatAreaNames, ilVatAreaRow, ilVatRateTable, isIlZeroArea } from '../areas/tax/domain/tax/ilVat';

const gb = { country: 'GB' };
const ukRate = (date: string, rows?: UkVatRow[]) => ukVatRateTable(rows)(gb, date);

describe('D-36 UK VAT', () => {
  test('the rate table answers with the standard rate on each side of every change, and nothing before 1991', () => {
    // a day before the first row (1 Apr 1991): no rate, and no crash looking one up
    assert.equal(ukRate('1991-03-31'), undefined);
    assert.deepEqual(ukRate('1991-04-01'), [{ level: 'country', name: 'UK VAT', rate: 0.175 }]);
    // the last day of a row still answers with that row; the next day with the next one
    assert.deepEqual(ukRate('2008-11-30'), [{ level: 'country', name: 'UK VAT', rate: 0.175 }]);
    assert.deepEqual(ukRate('2008-12-01'), [{ level: 'country', name: 'UK VAT', rate: 0.15 }]);
    assert.deepEqual(ukRate('2009-06-01'), [{ level: 'country', name: 'UK VAT', rate: 0.15 }]);
    assert.deepEqual(ukRate('2011-01-03'), [{ level: 'country', name: 'UK VAT', rate: 0.175 }]);
    assert.deepEqual(ukRate('2011-01-04'), [{ level: 'country', name: 'UK VAT', rate: 0.2 }]);
  });

  test('the rate table reads only standard rows, whatever order it is given them in', () => {
    const zero = UK_VAT_RATES.find(row => row.kind === 'zero')!;
    const fuel = UK_VAT_RATES.find(row => row.kind === 'reduced' && !row.validTo)!;
    const standard = UK_VAT_RATES.find(row => row.kind === 'standard' && !row.validTo)!;
    // on 1 Jun 2026 the zero row (0) and the fuel row (5%) are in force too, and come first here
    assert.deepEqual(ukRate('2026-06-01', [zero, fuel, standard]), [{ level: 'country', name: 'UK VAT', rate: 0.2 }]);
    // with no standard row in force there is no answer: not 0 and not 5%
    assert.equal(ukRate('2026-06-01', [zero, fuel]), undefined);
  });

  test('a reduced rate is found only among reduced rows, for the category with spaces around it trimmed', () => {
    // food is zero-rated, which is not a reduced rate
    assert.equal(ukVatReducedFor('food', '2026-06-01'), undefined);
    // "  domestic fuel  " is "domestic fuel" → domestic fuel and power at 5% since 1 Sep 1997
    assert.equal(ukVatReducedFor('  domestic fuel  ', '2026-06-01')?.rate, 0.05);
    // hospitality: 5% (COVID support) on 1 Aug 2021, 12.5% on 1 Jan 2022, none on 1 Jun 2022
    assert.equal(ukVatReducedFor('hospitality', '2021-08-01')?.rate, 0.05);
    assert.equal(ukVatReducedFor('hospitality', '2022-01-01')?.rate, 0.125);
    assert.equal(ukVatReducedFor('hospitality', '2022-06-01'), undefined);
  });

  test('the dated rows a screen shows say why they exist', () => {
    const note = (kind: UkVatRow['kind'], rate: number, validFrom: string) =>
      UK_VAT_RATES.find(row => row.kind === kind && row.rate === rate && row.validFrom === validFrom)?.note ?? '';
    assert.match(note('standard', 0.15, '2008-12-01'), /2008.2009 temporary reduction/);
    assert.match(note('standard', 0.2, '2011-01-04'), /20% since 4 Jan 2011/);
    assert.match(note('reduced', 0.05, '2020-07-15'), /COVID-19/);
    assert.match(note('zero', 0, '1973-04-01'), /zero-rated is not exempt/);
  });
});

describe('D-36 Israel VAT areas', () => {
  const il = (place: Record<string, string>, date: string) => ilVatRateTable()({ country: 'IL', ...place }, date);

  test('the ordinary area answers 18% from IL_VAT_STANDARD, not a zero rate', () => {
    // "Israel (ordinary)" is a recognised area, but a standard one: the country's 18% applies
    assert.equal(ilVatAreaKeyFor('ישראל (רגיל)'), 'israel');
    assert.deepEqual(il({ district: 'Israel (ordinary)' }, '2026-06-01'), [{ level: 'country', name: 'VAT (מע"מ)', rate: 0.18 }]);
    assert.deepEqual(il({ district: 'ישראל (רגיל)' }, '2026-06-01'), [{ level: 'country', name: 'VAT (מע"מ)', rate: 0.18 }]);
    // Eilat in the same month: 0, named in Hebrew
    assert.deepEqual(il({ district: 'Eilat' }, '2026-06-01'), [{ level: 'district', name: 'VAT — אילת', rate: 0 }]);
  });

  test('Eilat is zero-rated from 1 Nov 1985, not before', () => {
    assert.equal(ilVatAreaRow('eilat', '1985-10-31'), undefined);
    assert.equal(isIlZeroArea('eilat', '1985-10-31'), false);
    assert.equal(isIlZeroArea('eilat', '1985-11-01'), true);
  });

  test('runs of spaces fold to one, but spaces are not removed', () => {
    assert.equal(ilVatAreaKeyFor('  Eilat   Free  Trade Zone '), 'eilat');
    assert.equal(ilVatAreaKeyFor('EilatFreeTradeZone'), undefined);
    assert.equal(ilVatAreaKeyFor('Gaza  Strip'), 'gaza');
  });

  test('a blank spelling is not one of an area’s names', () => {
    const gaza = IL_VAT_SPECIAL_AREAS.find(row => row.area === 'gaza')!;
    assert.deepEqual(ilVatAreaNames({ ...gaza, aliases: ['', '   ', 'עזה'] }), ['gaza', 'Gaza Strip', 'רצועת עזה', 'עזה']);
    // and the Hebrew name of the ordinary area is one of its names
    const israel = IL_VAT_SPECIAL_AREAS.find(row => row.area === 'israel')!;
    assert.ok(ilVatAreaNames(israel).includes('ישראל (רגיל)'));
  });

  test('the area rows a screen shows say what each treatment rests on', () => {
    const note = (area: string) => IL_VAT_SPECIAL_AREAS.find(row => row.area === area)?.note ?? '';
    assert.match(note('judea-samaria'), /treated as exports/);
    assert.match(note('gaza'), /export area/);
    assert.match(note('duty-free'), /travellers leaving the country/);
    assert.match(note('israel'), /ordinary area/);
  });
});
