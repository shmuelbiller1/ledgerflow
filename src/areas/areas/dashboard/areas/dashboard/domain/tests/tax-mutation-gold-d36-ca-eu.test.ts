/**
 * D-36 step 3: Canada's GST/HST/PST/RST/QST table (src/areas/tax/domain/tax/caSalesTax.ts) and the EU VAT table
 * (src/areas/tax/domain/tax/euVat.ts), for the mutants Stryker left alive: most were the tables' own words (a province's
 * or country's name, a row's kind, its note or source), the rest the first and last day of a row and the
 * rate-table path for rows passed in. The expected rows are written out here by hand from the tables as
 * reviewed (each row carries its source and the day it was checked), so any change to a rate, a date or a
 * row's words has to change this file too. Tests only — no tax code changed.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { CA_SALES_TAX, CA_TAX_INDEX, canadaSalesTaxRateTable, canadaVatComponents, type CaSalesTaxRow } from '../areas/tax/domain/tax/caSalesTax';
import { EU_VAT_INDEX, EU_VAT_RATES, euVatRateTable, euVatReducedFor, euVatReducedRows, euVatStandardRate, euVatStandardRow, type EuVatRow } from '../areas/tax/domain/tax/euVat';

const CRA = 'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses.html';
const CRA_RATES = 'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/charge-collect-which-rate/calculator.html';
const caTable = canadaSalesTaxRateTable();
const ca = (province: string, date: string) => caTable({ country: 'CA', state: province }, date);

describe('D-36 Canada', () => {
  test('the 5% GST row of every province and territory, by name', () => {
    assert.deepEqual(CA_SALES_TAX.filter(r => r.kind === 'GST').map(r => [r.province, r.provinceName, r.rate, r.validFrom, r.source]), [
      ['AB', 'Alberta'], ['BC', 'British Columbia'], ['MB', 'Manitoba'], ['NB', 'New Brunswick'], ['NL', 'Newfoundland and Labrador'],
      ['NS', 'Nova Scotia'], ['NT', 'Northwest Territories'], ['NU', 'Nunavut'], ['ON', 'Ontario'], ['PE', 'Prince Edward Island'],
      ['QC', 'Quebec'], ['SK', 'Saskatchewan'], ['YT', 'Yukon'],
    ].map(([code, name]) => [code, name, 0.05, '2008-01-01', CRA]));
    assert.equal(CA_TAX_INDEX, 'https://www.canada.ca/en/revenue-agency.html');
  });

  test('every provincial row with its dates, source and note', () => {
    assert.deepEqual(CA_SALES_TAX.filter(r => r.kind !== 'GST').map(r => [r.province, r.kind, r.rate, r.validFrom, r.validTo ?? null, r.source, r.checked, r.note ?? null]), [
      ['ON', 'HST', 0.13, '2010-07-01', null, CRA, '2026-10-11', '8% provincial part on top of the 5% federal part'],
      ['NB', 'HST', 0.13, '2013-04-01', '2016-06-30', CRA_RATES, '2026-11-22', '13% until 30 Jun 2016'],
      ['NB', 'HST', 0.15, '2016-07-01', null, CRA, '2026-10-11', '15% from 1 Jul 2016'],
      ['NL', 'HST', 0.13, '2013-04-01', '2016-06-30', CRA_RATES, '2026-11-22', '13% until 30 Jun 2016'],
      ['NL', 'HST', 0.15, '2016-07-01', null, CRA, '2026-10-11', '15% from 1 Jul 2016'],
      ['PE', 'HST', 0.14, '2013-04-01', '2016-09-30', CRA, '2026-10-11', '14% from 1 Apr 2013'],
      ['PE', 'HST', 0.15, '2016-10-01', null, CRA, '2026-10-11', '15% from 1 Oct 2016'],
      ['NS', 'HST', 0.15, '2010-07-01', '2025-03-31', CRA, '2026-10-11', null],
      ['NS', 'HST', 0.14, '2025-04-01', null, 'https://novascotia.ca/finance/en/home/taxation/tax101/hst.html', '2026-10-11', 'provincial part cut from 10% to 9% on 1 Apr 2025'],
      ['BC', 'PST', 0.07, '2013-04-01', null, 'https://www2.gov.bc.ca/gov/content/taxes/sales-taxes/pst', '2026-10-11', 'PST returned 1 Apr 2013 after the HST years'],
      ['MB', 'RST', 0.07, '2022-01-01', null, 'https://www.gov.mb.ca/finance/taxation/taxes/retail.html', '2026-10-11', '7% from 1 Jan 2022 (8% from Jul 2019); earlier history not fully reviewed'],
      ['SK', 'PST', 0.06, '2017-04-01', null, 'https://www.saskatchewan.ca/business/taxes-licensing-and-reporting/provincial-taxes-policies-and-programs/provincial-sales-tax', '2026-10-11', '6% from 1 Apr 2017 (5% before)'],
      ['QC', 'QST', 0.09975, '2013-01-01', null, 'https://www.revenuquebec.ca/en/businesses/consumption-taxes/gsthst-and-qst/', '2026-10-11', '9.975% from 1 Jan 2013; Quebec also collects the federal GST for the CRA'],
    ]);
  });

  test('the GST and the provincial tax as separate components, by kind', () => {
    const quebec = [{ level: 'country', name: 'GST', rate: 0.05 }, { level: 'state', name: 'QST Quebec', rate: 0.09975 }];
    assert.deepEqual(canadaVatComponents('qc', '2026-03-01'), quebec);
    assert.deepEqual(ca('QC', '2026-03-01'), quebec);
    assert.deepEqual(ca('BC', '2026-03-01'), [{ level: 'country', name: 'GST', rate: 0.05 }, { level: 'state', name: 'PST British Columbia', rate: 0.07 }]);
    assert.deepEqual(ca('MB', '2026-03-01'), [{ level: 'country', name: 'GST', rate: 0.05 }, { level: 'state', name: 'RST Manitoba', rate: 0.07 }]);
    assert.deepEqual(ca('SK', '2026-03-01'), [{ level: 'country', name: 'GST', rate: 0.05 }, { level: 'state', name: 'PST Saskatchewan', rate: 0.06 }]);
    assert.deepEqual(ca('AB', '2026-03-01'), [{ level: 'country', name: 'GST', rate: 0.05 }]);
  });

  test('a row answers on its first and last day; the next row from the day after', () => {
    assert.deepEqual(ca('NB', '2016-06-30'), [{ level: 'country', name: 'HST New Brunswick', rate: 0.13 }]);
    assert.deepEqual(ca('NB', '2016-07-01'), [{ level: 'country', name: 'HST New Brunswick', rate: 0.15 }]);
    assert.deepEqual(ca('NS', '2025-03-31'), [{ level: 'country', name: 'HST Nova Scotia', rate: 0.15 }]);
    assert.deepEqual(ca('NS', '2025-04-01'), [{ level: 'country', name: 'HST Nova Scotia', rate: 0.14 }]);
    assert.deepEqual(ca('NL', '2016-06-30'), [{ level: 'country', name: 'HST Newfoundland and Labrador', rate: 0.13 }]);
    assert.deepEqual(ca('NL', '2016-07-01'), [{ level: 'country', name: 'HST Newfoundland and Labrador', rate: 0.15 }]);
    assert.deepEqual(ca('PE', '2016-09-30'), [{ level: 'country', name: 'HST Prince Edward Island', rate: 0.14 }]);
    assert.deepEqual(ca('PE', '2016-10-01'), [{ level: 'country', name: 'HST Prince Edward Island', rate: 0.15 }]);
    // every provincial row is named for its province
    assert.deepEqual([...new Set(CA_SALES_TAX.map(r => `${r.province} ${r.provinceName}`))].length, 13);
  });

  test('rows passed in are read by kind, not by their order, and a province with no GST row has none', () => {
    const qst = CA_SALES_TAX.find(r => r.kind === 'QST')!;
    const gst = CA_SALES_TAX.find(r => r.kind === 'GST' && r.province === 'QC')!;
    assert.deepEqual(canadaSalesTaxRateTable([qst, gst])({ country: 'CA', state: 'QC' }, '2026-03-01'), [
      { level: 'country', name: 'GST', rate: 0.05 }, { level: 'state', name: 'QST Quebec', rate: 0.09975 },
    ]);
    const pstOnly: CaSalesTaxRow[] = [CA_SALES_TAX.find(r => r.kind === 'PST' && r.province === 'BC')!];
    assert.deepEqual(canadaSalesTaxRateTable(pstOnly)({ country: 'CA', state: 'BC' }, '2026-03-01'), [{ level: 'state', name: 'PST British Columbia', rate: 0.07 }]);
  });
});

const EU_NAMES: Array<[string, string, number]> = [
  ['AT', 'Austria', 0.2], ['BE', 'Belgium', 0.21], ['BG', 'Bulgaria', 0.2], ['HR', 'Croatia', 0.25], ['CY', 'Cyprus', 0.19],
  ['CZ', 'Czechia', 0.21], ['DK', 'Denmark', 0.25], ['EE', 'Estonia', 0.24], ['FI', 'Finland', 0.255], ['FR', 'France', 0.2],
  ['DE', 'Germany', 0.19], ['EL', 'Greece', 0.24], ['HU', 'Hungary', 0.27], ['IE', 'Ireland', 0.23], ['IT', 'Italy', 0.22],
  ['LV', 'Latvia', 0.21], ['LT', 'Lithuania', 0.21], ['LU', 'Luxembourg', 0.17], ['MT', 'Malta', 0.18], ['NL', 'Netherlands', 0.21],
  ['PL', 'Poland', 0.23], ['PT', 'Portugal', 0.23], ['RO', 'Romania', 0.21], ['SK', 'Slovakia', 0.23], ['SI', 'Slovenia', 0.22],
  ['ES', 'Spain', 0.21], ['SE', 'Sweden', 0.25],
];
const euTable = euVatRateTable();
const reducedOn = (country: string, date: string) => euVatReducedRows(country, date).map(r => `${r.kind} ${r.rate} ${r.appliesTo}`);

describe('D-36 EU VAT', () => {
  test('each member state’s standard rate on 1 Dec 2026, named for the country', () => {
    for (const [code, name, rate] of EU_NAMES) {
      assert.deepEqual(euTable({ country: code }, '2026-12-01'), [{ level: 'country', name: `${name} VAT`, rate }], code);
      assert.equal(euVatStandardRow(code, '2026-12-01')?.countryName, name, code);
    }
    assert.equal(EU_VAT_INDEX, 'https://taxation-customs.ec.europa.eu/taxation/vat/vat-rates_en');
  });

  test('a row carries appliesTo, validTo and note only when it has them', () => {
    assert.deepEqual(euVatStandardRow('DE', '2026-12-01'), {
      country: 'DE', countryName: 'Germany', kind: 'standard', rate: 0.19, validFrom: '2007-01-01',
      source: 'https://www.bundesfinanzministerium.de/EN', checked: '2026-10-11',
    });
    assert.deepEqual(euVatStandardRow('EE', '2025-06-30'), {
      country: 'EE', countryName: 'Estonia', kind: 'standard', rate: 0.22, validFrom: '2024-01-01', validTo: '2025-06-30',
      source: euVatStandardRow('EE', '2025-07-01')?.source, checked: '2026-10-11',
    });
  });

  test('the notes, row by row', () => {
    assert.deepEqual(EU_VAT_RATES.filter(r => r.note).map(r => `${r.country} ${r.rate}: ${r.note}`), [
      'AT 0.05: food VAT cut to 5% on 1 Jul 2026',
      'BE 0.12: moved from 6% to 12% on 1 Mar 2026',
      'CZ 0.21: two reduced rates were merged into one 12% rate in 2024',
      'DK 0.25: the EU’s only single-rate country',
      'EE 0.24: 24% from 1 Jul 2025 (22% from 1 Jan 2024)',
      'FI 0.255: 25.5% from 1 Sep 2024 (24% before)',
      'FI 0.135: cut from 14% on 1 Jan 2026',
      'EL 0.06: island reductions rolled over',
      'HU 0.27: the highest standard rate in the world',
      'IE 0.09: cut to 9% on 1 Jul 2026',
      'LT 0.12: raised from 9% on 1 Jan 2026',
      'LU 0.17: the lowest standard rate in the EU',
      'NL 0.21: accommodation moved to the standard rate on 1 Jan 2026',
      'RO 0.21: 21% from Aug 2025 (19% before)',
      'RO 0.11: the 5% and 9% lists were merged into 11% in Aug 2025',
      'SK 0.23: 23% from 1 Jan 2025 (20% before)',
      'ES 0.1: the temporary energy rate ended 1 Jul 2026',
    ]);
  });

  test('every country’s reduced and zero rows on 1 Dec 2026', () => {
    const expected: Record<string, string[]> = {
      AT: ['reduced 0.13 plants, culture, domestic fuel', 'reduced 0.1 books, transport, other reduced goods', 'reduced 0.05 food'],
      BE: ['reduced 0.12 hotels, catering, leisure', 'reduced 0.06 food, water, medicines, books'],
      BG: ['reduced 0.09 accommodation, some food'],
      HR: ['reduced 0.13 food, newspapers, accommodation', 'reduced 0.05 medicines, books, some food'],
      CY: ['reduced 0.09 restaurants, accommodation', 'reduced 0.05 food, medicines, books'],
      CZ: ['reduced 0.12 food, books, medicines, accommodation', 'zero 0 prescription medicines (a 0% list)'],
      DK: [],
      EE: ['reduced 0.13 accommodation, books, medicines', 'reduced 0.09 other listed goods'],
      FI: ['reduced 0.135 food, restaurants, books, medicines', 'reduced 0.1 transport, culture, accommodation'],
      FR: ['reduced 0.1 restaurants, transport, some renovations', 'reduced 0.055 food, books, energy', 'reduced 0.021 prescription medicines, newspapers'],
      DE: ['reduced 0.07 food, books, restaurants (7% from 2026)'],
      EL: ['reduced 0.13 food, energy, hotels', 'reduced 0.06 medicines, books, theatre'],
      HU: ['reduced 0.18 food, accommodation, outdoor events', 'reduced 0.05 medicines, books, some food'],
      IE: ['reduced 0.135 construction, energy, some food', 'reduced 0.09 hospitality and restaurants', 'reduced 0.048 livestock, some agricultural inputs'],
      IT: ['reduced 0.1 restaurants, hotels, some food', 'reduced 0.05 some food, transport, social services', 'reduced 0.04 books, newspapers, medicines'],
      LV: ['reduced 0.12 medicines, accommodation, some food', 'reduced 0.05 books, some food, heating'],
      LT: ['reduced 0.12 accommodation, culture, publications', 'reduced 0.05 medicines, some food'],
      LU: ['reduced 0.14 food, books, medicines (a 14% list)', 'reduced 0.08 books, some transport, agriculture'],
      MT: ['reduced 0.07 accommodation, electricity', 'reduced 0.05 food, books, medicines'],
      NL: ['reduced 0.09 food, medicines, books, transport'],
      PL: ['reduced 0.08 construction, accommodation, some food', 'reduced 0.05 basic food, books, medicines'],
      PT: ['reduced 0.13 food, restaurants, wine', 'reduced 0.06 basic food, books, medicines'],
      RO: ['reduced 0.11 food, medicines, accommodation, books'],
      SK: ['reduced 0.19 food, medicines, books, accommodation', 'reduced 0.05 basic food, some construction'],
      SI: ['reduced 0.095 food, construction, accommodation', 'reduced 0.05 books, medicines, culture'],
      ES: ['reduced 0.1 food, restaurants, transport', 'reduced 0.04 basic food, books, medicines'],
      SE: ['reduced 0.12 food, restaurants, accommodation', 'reduced 0.06 books, culture, transport'],
    };
    assert.deepEqual(Object.keys(expected), EU_NAMES.map(([code]) => code));
    for (const [code, rows] of Object.entries(expected)) assert.deepEqual(reducedOn(code, '2026-12-01'), rows, code);
  });

  test('the reduced rows before each 2025–2026 change', () => {
    assert.deepEqual(reducedOn('AT', '2026-06-30'), ['reduced 0.13 plants, culture, domestic fuel', 'reduced 0.1 food, books, transport']);
    assert.deepEqual(reducedOn('BE', '2026-02-28'), ['reduced 0.06 hotels, catering, leisure', 'reduced 0.06 food, water, medicines, books']);
    assert.deepEqual(reducedOn('EE', '2025-06-30'), ['reduced 0.09 other listed goods']);
    assert.deepEqual(reducedOn('FI', '2025-12-31'), ['reduced 0.1 transport, culture, accommodation']);
    assert.deepEqual(reducedOn('IE', '2026-06-30'), ['reduced 0.135 construction, energy, some food', 'reduced 0.048 livestock, some agricultural inputs']);
    assert.deepEqual(reducedOn('LT', '2025-12-31'), ['reduced 0.05 medicines, some food']);
  });

  test('the standard rate on the first and last day of a row, and nothing before the first row', () => {
    assert.equal(euVatStandardRate('EE', '2025-06-30'), 0.22);
    assert.equal(euVatStandardRate('EE', '2025-07-01'), 0.24);
    assert.equal(euVatStandardRate('EE', '2023-12-31'), undefined);
    assert.deepEqual(euTable({ country: 'EE' }, '2025-06-30'), [{ level: 'country', name: 'Estonia VAT', rate: 0.22 }]);
    assert.deepEqual(euTable({ country: 'ee' }, '2025-07-01'), [{ level: 'country', name: 'Estonia VAT', rate: 0.24 }]);
    assert.equal(euTable({ country: 'RO' }, '2025-07-31'), undefined);
  });

  test('rows passed in: only standard rows answer, and an ended row does not', () => {
    const base = { country: 'XX', countryName: 'Testland', source: 'https://example.test', checked: '2026-10-11' };
    const rows: EuVatRow[] = [
      { ...base, kind: 'reduced', rate: 0.05, validFrom: '2020-01-01', appliesTo: 'food' },
      { ...base, kind: 'standard', rate: 0.1, validFrom: '2020-01-01', validTo: '2020-12-31' },
      { ...base, kind: 'standard', rate: 0.2, validFrom: '2021-01-01' },
    ];
    assert.deepEqual(euVatRateTable(rows)({ country: 'XX' }, '2021-06-01'), [{ level: 'country', name: 'Testland VAT', rate: 0.2 }]);
    assert.deepEqual(euVatRateTable(rows)({ country: 'XX' }, '2020-12-31'), [{ level: 'country', name: 'Testland VAT', rate: 0.1 }]);
  });

  test('a category is matched after trimming and in any letter case', () => {
    assert.equal(euVatReducedFor('AT', '  Food ', '2026-12-01')?.rate, 0.05);
    assert.equal(euVatReducedFor('AT', 'FOOD', '2026-06-30')?.rate, 0.1);
  });
});
