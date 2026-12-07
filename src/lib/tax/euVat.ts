/**
 * A-25 (PLAN §3 step 4): the European Union's VAT rates — 27 member states, dated rows with a source
 * per row (the member state's tax authority).
 *
 * What this is: the standard rate in force for a **domestic** sale in each member state, and the
 * reduced rates with what they apply to, so a product category can pick its rate. What it is not:
 * place-of-supply rules, OSS, reverse charge or intra-community zero-rating — those belong to the
 * engine. Every row is `status: 'calculation'`; the 2025–2026 changes are dated rows.
 */
import type { RateTable, TaxComponent } from './resolveLineTax';
import type { TaxPlace } from './profile';

export type EuVatKind = 'standard' | 'reduced' | 'zero';

export interface EuVatRow {
  /** ISO 3166-1 alpha-2 code (EL for Greece, as the EU uses it) */
  country: string;
  countryName: string;
  kind: EuVatKind;
  /** for a reduced row: what the rate applies to, in plain words */
  appliesTo?: string;
  rate: number;
  validFrom: string;
  validTo?: string;
  source: string;
  checked: string;
  note?: string;
}

const CHECKED = '2026-10-11';
const COM = 'https://taxation-customs.ec.europa.eu/taxation/vat/vat-rates_en';

type RowSpec = [kind: EuVatKind, rate: number, validFrom: string, appliesTo?: string, validTo?: string, note?: string];

const memberRows = (country: string, countryName: string, source: string, specs: RowSpec[]): EuVatRow[] =>
  specs.map(([kind, rate, validFrom, appliesTo, validTo, note]) => ({
    country,
    countryName,
    kind,
    ...(appliesTo !== undefined ? { appliesTo } : {}),
    rate,
    validFrom,
    ...(validTo !== undefined ? { validTo } : {}),
    source,
    checked: CHECKED,
    ...(note !== undefined ? { note } : {}),
  }));

/** Standard rates, then each country's reduced rates (with what they apply to). */
export const EU_VAT_RATES: EuVatRow[] = [
  ...memberRows('AT', 'Austria', 'https://www.bmf.gv.at/', [
    ['standard', 0.2, '2016-01-01'],
    ['reduced', 0.13, '2016-01-01', 'plants, culture, domestic fuel'],
    ['reduced', 0.1, '2016-01-01', 'food, books, transport', '2026-06-30'],
    ['reduced', 0.1, '2026-07-01', 'books, transport, other reduced goods'],
    ['reduced', 0.05, '2026-07-01', 'food', undefined, 'food VAT cut to 5% on 1 Jul 2026'],
  ]),
  ...memberRows('BE', 'Belgium', 'https://finance.belgium.be/en/experts/vat', [
    ['standard', 0.21, '1996-01-01'],
    ['reduced', 0.12, '2026-03-01', 'hotels, catering, leisure', undefined, 'moved from 6% to 12% on 1 Mar 2026'],
    ['reduced', 0.06, '1996-01-01', 'hotels, catering, leisure', '2026-02-28'],
    ['reduced', 0.06, '1996-01-01', 'food, water, medicines, books'],
  ]),
  ...memberRows('BG', 'Bulgaria', 'https://www.nra.bg/en/', [
    ['standard', 0.2, '1999-01-01'],
    ['reduced', 0.09, '1999-01-01', 'accommodation, some food'],
  ]),
  ...memberRows('HR', 'Croatia', 'https://www.porezna-uprava.hr/en', [
    ['standard', 0.25, '2013-07-01'],
    ['reduced', 0.13, '2021-01-01', 'food, newspapers, accommodation'],
    ['reduced', 0.05, '2013-07-01', 'medicines, books, some food'],
  ]),
  ...memberRows('CY', 'Cyprus', 'https://www.mof.gov.cy/en', [
    ['standard', 0.19, '2014-01-13'],
    ['reduced', 0.09, '2014-01-13', 'restaurants, accommodation'],
    ['reduced', 0.05, '2014-01-13', 'food, medicines, books'],
  ]),
  ...memberRows('CZ', 'Czechia', 'https://www.financnisprava.cz/en', [
    ['standard', 0.21, '2024-01-01', undefined, undefined, 'two reduced rates were merged into one 12% rate in 2024'],
    ['reduced', 0.12, '2024-01-01', 'food, books, medicines, accommodation'],
    ['zero', 0, '2024-01-01', 'prescription medicines (a 0% list)'],
  ]),
  ...memberRows('DK', 'Denmark', 'https://skat.dk/en-us', [
    ['standard', 0.25, '1992-01-01', undefined, undefined, 'the EU’s only single-rate country'],
  ]),
  ...memberRows('EE', 'Estonia', 'https://www.emta.ee/en', [
    ['standard', 0.24, '2025-07-01', undefined, undefined, '24% from 1 Jul 2025 (22% from 1 Jan 2024)'],
    ['standard', 0.22, '2024-01-01', undefined, '2025-06-30'],
    ['reduced', 0.13, '2025-07-01', 'accommodation, books, medicines'],
    ['reduced', 0.09, '2009-01-01', 'other listed goods'],
  ]),
  ...memberRows('FI', 'Finland', 'https://vero.fi/en', [
    ['standard', 0.255, '2024-09-01', undefined, undefined, '25.5% from 1 Sep 2024 (24% before)'],
    ['reduced', 0.135, '2026-01-01', 'food, restaurants, books, medicines', undefined, 'cut from 14% on 1 Jan 2026'],
    ['reduced', 0.1, '2024-09-01', 'transport, culture, accommodation'],
  ]),
  ...memberRows('FR', 'France', 'https://www.impots.gouv.fr/', [
    ['standard', 0.2, '2014-01-01'],
    ['reduced', 0.1, '2014-01-01', 'restaurants, transport, some renovations'],
    ['reduced', 0.055, '2014-01-01', 'food, books, energy'],
    ['reduced', 0.021, '1986-01-01', 'prescription medicines, newspapers'],
  ]),
  ...memberRows('DE', 'Germany', 'https://www.bundesfinanzministerium.de/EN', [
    ['standard', 0.19, '2007-01-01'],
    ['reduced', 0.07, '2007-01-01', 'food, books, restaurants (7% from 2026)'],
  ]),
  ...memberRows('EL', 'Greece', 'https://www.aade.gr/en', [
    ['standard', 0.24, '2016-06-01'],
    ['reduced', 0.13, '2016-06-01', 'food, energy, hotels'],
    ['reduced', 0.06, '2016-06-01', 'medicines, books, theatre', undefined, 'island reductions rolled over'],
  ]),
  ...memberRows('HU', 'Hungary', 'https://nav.gov.hu/en', [
    ['standard', 0.27, '2012-01-01', undefined, undefined, 'the highest standard rate in the world'],
    ['reduced', 0.18, '2012-01-01', 'food, accommodation, outdoor events'],
    ['reduced', 0.05, '2004-01-01', 'medicines, books, some food'],
  ]),
  ...memberRows('IE', 'Ireland', 'https://www.revenue.ie/en/vat/', [
    ['standard', 0.23, '2012-01-01'],
    ['reduced', 0.135, '2012-01-01', 'construction, energy, some food'],
    ['reduced', 0.09, '2026-07-01', 'hospitality and restaurants', undefined, 'cut to 9% on 1 Jul 2026'],
    ['reduced', 0.048, '2011-01-01', 'livestock, some agricultural inputs'],
  ]),
  ...memberRows('IT', 'Italy', 'https://www.agenziaentrate.gov.it/portale/en', [
    ['standard', 0.22, '2013-10-01'],
    ['reduced', 0.1, '1997-01-01', 'restaurants, hotels, some food'],
    ['reduced', 0.05, '1997-01-01', 'some food, transport, social services'],
    ['reduced', 0.04, '1997-01-01', 'books, newspapers, medicines'],
  ]),
  ...memberRows('LV', 'Latvia', 'https://www.vid.gov.lv/en', [
    ['standard', 0.21, '2013-07-01'],
    ['reduced', 0.12, '2013-07-01', 'medicines, accommodation, some food'],
    ['reduced', 0.05, '2013-07-01', 'books, some food, heating'],
  ]),
  ...memberRows('LT', 'Lithuania', 'https://www.vmi.lt/en', [
    ['standard', 0.21, '2009-09-01'],
    ['reduced', 0.12, '2026-01-01', 'accommodation, culture, publications', undefined, 'raised from 9% on 1 Jan 2026'],
    ['reduced', 0.05, '2010-01-01', 'medicines, some food'],
  ]),
  ...memberRows('LU', 'Luxembourg', 'https://pfi.public.lu/en.html', [
    ['standard', 0.17, '2015-01-01', undefined, undefined, 'the lowest standard rate in the EU'],
    ['reduced', 0.14, '2015-01-01', 'food, books, medicines (a 14% list)'],
    ['reduced', 0.08, '2015-01-01', 'books, some transport, agriculture'],
  ]),
  ...memberRows('MT', 'Malta', 'https://www.cfr.gov.mt/', [
    ['standard', 0.18, '2011-01-01'],
    ['reduced', 0.07, '2011-01-01', 'accommodation, electricity'],
    ['reduced', 0.05, '2011-01-01', 'food, books, medicines'],
  ]),
  ...memberRows('NL', 'Netherlands', 'https://www.belastingdienst.nl/wps/wcm/connect/en/', [
    ['standard', 0.21, '2012-10-01', undefined, undefined, 'accommodation moved to the standard rate on 1 Jan 2026'],
    ['reduced', 0.09, '2019-01-01', 'food, medicines, books, transport'],
  ]),
  ...memberRows('PL', 'Poland', 'https://www.podatki.gov.pl/en', [
    ['standard', 0.23, '2011-01-01'],
    ['reduced', 0.08, '2011-01-01', 'construction, accommodation, some food'],
    ['reduced', 0.05, '2011-01-01', 'basic food, books, medicines'],
  ]),
  ...memberRows('PT', 'Portugal', 'https://www.portaldasfinancas.gov.pt/', [
    ['standard', 0.23, '2011-01-01'],
    ['reduced', 0.13, '2011-01-01', 'food, restaurants, wine'],
    ['reduced', 0.06, '2011-01-01', 'basic food, books, medicines'],
  ]),
  ...memberRows('RO', 'Romania', 'https://www.mfinante.gov.ro/', [
    ['standard', 0.21, '2025-08-01', undefined, undefined, '21% from Aug 2025 (19% before)'],
    ['reduced', 0.11, '2025-08-01', 'food, medicines, accommodation, books', undefined, 'the 5% and 9% lists were merged into 11% in Aug 2025'],
  ]),
  ...memberRows('SK', 'Slovakia', 'https://www.financnasprava.sk/en', [
    ['standard', 0.23, '2025-01-01', undefined, undefined, '23% from 1 Jan 2025 (20% before)'],
    ['reduced', 0.19, '2025-01-01', 'food, medicines, books, accommodation'],
    ['reduced', 0.05, '2011-01-01', 'basic food, some construction'],
  ]),
  ...memberRows('SI', 'Slovenia', 'https://www.fu.gov.si/en', [
    ['standard', 0.22, '2013-07-01'],
    ['reduced', 0.095, '2013-07-01', 'food, construction, accommodation'],
    ['reduced', 0.05, '2013-07-01', 'books, medicines, culture'],
  ]),
  ...memberRows('ES', 'Spain', 'https://sede.agenciatributaria.gob.es/Sede/en_gb.html', [
    ['standard', 0.21, '2012-09-01'],
    ['reduced', 0.1, '2012-09-01', 'food, restaurants, transport', undefined, 'the temporary energy rate ended 1 Jul 2026'],
    ['reduced', 0.04, '1995-01-01', 'basic food, books, medicines'],
  ]),
  ...memberRows('SE', 'Sweden', 'https://www.skatteverket.se/servicelankar/otherlanguages/englishengelska.4.html', [
    ['standard', 0.25, '1990-07-01'],
    ['reduced', 0.12, '1990-07-01', 'food, restaurants, accommodation'],
    ['reduced', 0.06, '1996-01-01', 'books, culture, transport'],
  ]),
];

export const EU_VAT_COUNTRIES: string[] = [...new Set(EU_VAT_RATES.map(r => r.country))];

const inForce = (r: EuVatRow, date: string) => r.validFrom <= date && (!r.validTo || date <= r.validTo);

/** The standard VAT row for a country on a date. */
export function euVatStandardRow(country: string, date: string): EuVatRow | undefined {
  const code = country.toUpperCase();
  return EU_VAT_RATES.find(r => r.country === code && r.kind === 'standard' && inForce(r, date));
}

/** The standard rate for a country on a date, or undefined when the country is not in the table. */
export function euVatStandardRate(country: string, date: string): number | undefined {
  return euVatStandardRow(country, date)?.rate;
}

/** Every reduced (or zero) row for a country in force on a date — the rate a product category may take. */
export function euVatReducedRows(country: string, date: string): EuVatRow[] {
  const code = country.toUpperCase();
  return EU_VAT_RATES.filter(r => r.country === code && r.kind !== 'standard' && inForce(r, date));
}

/** The reduced row whose `appliesTo` names this category (a plain word match, nothing inferred). */
export function euVatReducedFor(country: string, category: string, date: string): EuVatRow | undefined {
  const word = category.trim().toLowerCase();
  return euVatReducedRows(country, date).find(r => (r.appliesTo || '').toLowerCase().split(/[,;]/).some(w => w.trim() === word || w.trim().includes(word)));
}

/** `RateTables['FR']` and so on: the standard rate for a domestic EU sale. */
export function euVatRateTable(rows: EuVatRow[] = EU_VAT_RATES): RateTable {
  return (place: TaxPlace, date: string): TaxComponent[] | undefined => {
    const code = (place.country || '').toUpperCase();
    const row = rows.find(r => r.country === code && r.kind === 'standard' && r.validFrom <= date && (!r.validTo || date <= r.validTo));
    if (!row) return undefined;
    return [{ level: 'country', name: `${row.countryName} VAT`, rate: row.rate }];
  };
}

/** The Commission page that lists the rates; a screen that shows a rate shows where it was read. */
export const EU_VAT_INDEX = COM;
