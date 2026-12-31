/**
 * D-36 (intl): the small tax helpers, worked by hand. These are the filed-return lookups (`filedReturns.ts`), line
 * tax from rate rules (`ruleRateTable.ts`), tax-code suggestions (`taxSuggestions.ts`) and an entity's filings for
 * a year (`entityFilings.ts`).
 *
 * Mutants left on purpose, because they change nothing that can be seen:
 * - ruleRateTable: the `scope === 'line'` filter, since evaluateRules skips other scopes itself. Also the empty
 *   dimension order passed to composeFacts, since no label is read without a dimension.
 * - entityFilings: `entity === 'books'`, since 'books' has no `dimension:` part and so gives no selection anyway.
 *   `formOf`'s filing test, since only filing rules reach it. `< last`, since the year end is always a date. The
 *   `scope === 'entity-period'` filter, since evaluateRules skips other scopes. A `books || []` fallback that reads
 *   a string, since a string has no `validFrom`.
 * - euTradeReports: `w > 0` → `>=`, since a zero weight is zero either way; the remainder loop's own bounds, since
 *   what is left is always fewer units than there are parts.
 * - taxSuggestions: `r.date === row.date` → true, since a later row is dropped by the "up to today" filter anyway.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { filedRegistrationChanges, wholeWorkspaceReturn } from '../areas/tax/domain/tax/filedReturns';
import { lineFacts, ruleRateTable } from '../areas/tax/domain/tax/ruleRateTable';
import { suggestTaxCode, unusualTaxCode, type TaxHistoryRow } from '../areas/tax/domain/tax/taxSuggestions';
import { entityFilings, entitySelection, factChangeDates } from '../areas/tax/domain/tax/entityFilings';
import { CA_FILING_CALENDAR, caFilingCalendarProblems, caFilingRows, type CaFilingBandRow, type CaFilingTax } from '../areas/tax/domain/tax/caFilingCalendar';
import { UK_FRS_CATEGORIES, UK_VAT_SCHEME_THRESHOLDS, ukFrsCategory, ukSchemeProblems, type UkFrsCategoryRow, type UkSchemeThresholdRow } from '../areas/tax/domain/tax/ukVatSchemes';
import { euCountry, euReportPeriod, splitMinorUnits } from '../areas/tax/domain/tax/euTradeReports';
import type { Fact, FactSources } from '../lib/rules/facts';
import type { Rule } from '../lib/rules/rules';
import type { TaxEffect } from '../lib/rules/packs';

const src = { authority: 'Test', url: 'https://example.test/rule' };
type When = Rule<TaxEffect>['when'];
const is = (attribute: string, ...values: string[]) => ({ attribute, op: 'in', values }) as When[number];
const rule = (id: string, scope: Rule<TaxEffect>['scope'], when: When, effect: object, extra: Partial<Rule<TaxEffect>> = {}): Rule<TaxEffect> =>
  ({ id, name: `${id} name`, scope, when, combine: 'accumulate', effect, validFrom: '2020-01-01', source: src, status: 'calculation', ...extra }) as Rule<TaxEffect>;

test('D-36 intl: the whole-workspace return is the one with no registration and exactly this period', () => {
  const filed = [
    { id: 'registration', registration: '514000111', startDate: '2026-01-01', endDate: '2026-01-31' },
    { id: 'other start', startDate: '2026-01-02', endDate: '2026-01-31' },
    { id: 'other end', startDate: '2026-01-01', endDate: '2026-02-28' },
    { id: 'whole', startDate: '2026-01-01', endDate: '2026-01-31' },
  ];
  assert.equal(wholeWorkspaceReturn(filed, '2026-01-01', '2026-01-31')?.id, 'whole');
  assert.equal(wholeWorkspaceReturn(filed.slice(0, 3), '2026-01-01', '2026-01-31'), undefined);
  assert.equal(wholeWorkspaceReturn(null, '2026-01-01', '2026-01-31'), undefined);
  assert.equal(wholeWorkspaceReturn(undefined, '2026-01-01', '2026-01-31'), undefined);
});

test('D-36 intl: changes since filing compare the copy kept for this registration and period, box by box', () => {
  const box = (key: string, cents: number) => ({ key, label: `Box ${key}`, cents });
  const filed = [
    { registration: '514000111', startDate: '2026-02-01', endDate: '2026-02-28', boxes: [box('a', 1)] },
    { registration: '514000111', startDate: '2026-01-02', endDate: '2026-01-31', boxes: [box('a', 5)] },
    { registration: '514000111', startDate: '2026-01-01', endDate: '2026-02-28', boxes: [box('a', 2)] },
    { registration: '514000111', startDate: '2026-02-01', endDate: '2026-03-31', boxes: [box('a', 3)] },
    { registration: '999', startDate: '2026-01-01', endDate: '2026-01-31', boxes: [box('a', 4)] },
    { registration: '514000111', startDate: '2026-01-01', endDate: '2026-01-31', boxes: [] },
    { registration: '514000111', startDate: '2026-01-01', endDate: '2026-01-31', boxes: [box('a', 10000), box('b', 500)] },
  ];
  // a: filed ₪100.00, now ₪150.00. b: ₪5.00 both times, so no change. c: not in the filed copy, so filed 0 and now ₪0.70
  const now = [box('a', 15000), box('b', 500), box('c', 70)];
  assert.deepEqual(filedRegistrationChanges(filed, '2026-01-01', '2026-01-31', '514000111', now), [
    { key: 'a', label: 'Box a', filedCents: 10000, nowCents: 15000 },
    { key: 'c', label: 'Box c', filedCents: 0, nowCents: 70 },
  ]);
  // only the copy with no boxes kept, or nothing recomputed now: nothing to compare
  assert.equal(filedRegistrationChanges(filed.slice(0, 5), '2026-01-01', '2026-01-31', '514000111', now), null);
  assert.equal(filedRegistrationChanges(filed, '2026-01-01', '2026-01-31', '514000111', []), null);
  assert.equal(filedRegistrationChanges(filed, '2026-01-01', '2026-01-31', '514000111', null), null);
  assert.equal(filedRegistrationChanges(null, '2026-01-01', '2026-01-31', '514000111', now), null);
});

test('D-36 intl: a line\'s facts are its place and category, nothing invented for what is missing', () => {
  assert.deepEqual(lineFacts({ country: 'US', state: 'TX', county: 'Travis', city: 'Austin', district: 'mta' }, 'clothing'), [
    { attribute: 'country', value: 'US' },
    { attribute: 'state', value: 'TX' },
    { attribute: 'county', value: 'Travis' },
    { attribute: 'city', value: 'Austin' },
    { attribute: 'district', value: 'mta' },
    { attribute: 'productCategory', value: 'clothing' },
  ]);
  assert.deepEqual(lineFacts({ state: 'TX', county: '', city: 'Austin' } as never), [{ attribute: 'state', value: 'TX' }, { attribute: 'city', value: 'Austin' }]);
  assert.deepEqual(lineFacts({ country: 'GB' }), [{ attribute: 'country', value: 'GB' }]);
  assert.deepEqual(lineFacts({} as never, ''), []);
});

test('D-36 intl: line tax from the rules — rate components only, an exemption is zero, no rule is no table', () => {
  const rules = [
    rule('tx', 'line', [is('country', 'US'), is('state', 'TX')], { kind: 'rate', level: 'state', name: 'Texas', rate: 0.0625 }),
    rule('austin', 'line', [is('city', 'Austin')], { kind: 'rate', level: 'city', name: 'Austin', rate: 0.01 }),
    rule('use', 'line', [is('country', 'US')], { kind: 'use-tax', state: 'US', stateName: 'US', rate: 0.05, note: '' }),
    rule('food', 'line', [is('productCategory', 'groceries')], { kind: 'exempt' }, { combine: 'exclude', targets: ['tx', 'austin'] }),
  ];
  const table = ruleRateTable(rules);
  // Austin, Texas: 6.25% state + 1% city = 7.25%; the use-tax rule applies but is not a rate on the line
  assert.deepEqual(table({ country: 'US', state: 'TX', city: 'Austin' }, '2026-06-01'), [
    { level: 'state', name: 'Texas', rate: 0.0625, code: 'tx', ids: ['tx'] },
    { level: 'city', name: 'Austin', rate: 0.01, code: 'austin', ids: ['austin'] },
  ]);
  // groceries switch both rates off: zero is an answer
  assert.deepEqual(table({ country: 'US', state: 'TX', city: 'Austin' }, '2026-06-01', 'groceries'), []);
  // California: only the use-tax rule applies, which gives no rate, so there is no table
  assert.equal(table({ country: 'US', state: 'CA' }, '2026-06-01'), undefined);
  assert.equal(table({ country: 'GB' }, '2026-06-01'), undefined);
});

test('D-36 intl: a suggestion comes from the most specific match with history, each match on its own keys', () => {
  const today = '2026-06-30';
  const row = (taxCodeId: string | undefined, fields: Partial<TaxHistoryRow>, date = today): TaxHistoryRow => ({ date, taxCodeId, ...fields });
  const history = [
    row('ci', { contactId: 'c', itemId: 'i', entity: 'x' }),
    row('c-only', { contactId: 'c', itemId: 'j', entity: 'x' }),
    row('item', { contactId: 'd', itemId: 'i' }),
    row('item-alone', { itemId: 'i' }),
    row('ent', { contactId: 'd', itemId: 'k', entity: 'e' }),
    row('other-ent', { contactId: 'f', itemId: 'm', entity: 'z' }),
    row('other-ent', { contactId: 'g', itemId: 'n', entity: 'z' }),
  ];
  const one = (taxCodeId: string, match: string, basedOn = 1) => ({ taxCodeId, share: 1, basedOn, match });
  // nothing has customer c + item i + entity e, so the next match is customer c + item i
  assert.deepEqual(suggestTaxCode(history, { contactId: 'c', itemId: 'i', entity: 'e' }, today), one('ci', 'contact+item'));
  assert.deepEqual(suggestTaxCode(history, { contactId: 'c' }, today), { taxCodeId: 'c-only', share: 0.5, basedOn: 2, match: 'contact' });
  // item i alone: three rows. Without the customer it is not the customer+item+entity match of the row with neither
  assert.deepEqual(suggestTaxCode(history, { itemId: 'i' }, today), { taxCodeId: 'ci', share: 0.33, basedOn: 3, match: 'item' });
  assert.deepEqual(suggestTaxCode(history, { entity: 'e' }, today), one('ent', 'entity'));
  assert.equal(suggestTaxCode(history, { entity: 'q' }, today), null);
  assert.equal(suggestTaxCode(history, {}, today), null);
});

test('D-36 intl: only coded rows up to today count, today\'s included; an undated row weighs nothing', () => {
  const rows: TaxHistoryRow[] = [
    { date: '2026-06-30', taxCodeId: 'a', itemId: 'i' },
    { date: '2026-06-30', itemId: 'i' },
    { date: '2026-07-01', taxCodeId: 'b', itemId: 'i' },
    { date: '2026-07-02', taxCodeId: 'b', itemId: 'i' },
  ];
  assert.deepEqual(suggestTaxCode(rows, { itemId: 'i' }, '2026-06-30'), { taxCodeId: 'a', share: 1, basedOn: 1, match: 'item' });
  // half-life 180 days: a row 180 days old weighs ½, so ½ against 1 today → ⅓ and ⅔
  assert.deepEqual(suggestTaxCode([...rows, { date: '2026-01-01', taxCodeId: 'b', itemId: 'i' }], { itemId: 'i' }, '2026-06-30'),
    { taxCodeId: 'a', share: 0.67, basedOn: 2, match: 'item' });
  // an empty date sorts before today but has no age: weight 0, so the share is 0, not 0 ÷ 0
  assert.deepEqual(suggestTaxCode([{ date: '', taxCodeId: 'z', itemId: 'i' }], { itemId: 'i' }, '2026-06-30'), { taxCodeId: 'z', share: 0, basedOn: 1, match: 'item' });
});

test('D-36 intl: an unusual code is judged on earlier documents and same-day others, never on itself', () => {
  const at = (taxCodeId: string, date = '2026-06-10'): TaxHistoryRow => ({ date, taxCodeId, contactId: 'c', itemId: 'i', entity: 'e' });
  const doc = at('b');
  // three others on the same day, all A: 3 of 3 → A is usual and B is unusual
  const sameDay = [at('a'), at('a'), at('a'), doc, at('b', '2026-06-11'), at('b', '2026-06-12')];
  assert.deepEqual(unusualTaxCode(sameDay, doc), { taxCodeId: 'a', share: 1, basedOn: 3, match: 'contact+item+entity' });
  // only two earlier: fewer than three
  assert.equal(unusualTaxCode([at('a'), at('a'), doc], doc), null);
  // four A and one B before it, same day: 4 of 5 = 0.8 is enough
  assert.deepEqual(unusualTaxCode([at('a'), at('a'), at('a'), at('a'), at('b'), doc], doc), { taxCodeId: 'a', share: 0.8, basedOn: 5, match: 'contact+item+entity' });
  // three A and one B: 0.75 is not
  assert.equal(unusualTaxCode([at('a'), at('a'), at('a'), at('b'), doc], doc), null);
  // it already has the usual code
  assert.equal(unusualTaxCode([at('b'), at('b'), at('b'), doc], doc), null);
  // earlier days count too
  assert.deepEqual(unusualTaxCode([at('a', '2026-06-01'), at('a', '2026-06-02'), at('a', '2026-06-03'), doc], doc)?.basedOn, 3);
});

test('D-36 intl: an entity key becomes its label selection, one value per dimension, the first order kept', () => {
  assert.deepEqual(entitySelection('books'), { dimensions: {}, order: [] });
  assert.deepEqual(entitySelection(':x+world:tx+entity:llc'), { dimensions: { world: 'tx', entity: 'llc' }, order: ['world', 'entity'] });
  assert.deepEqual(entitySelection('world:a+world:b'), { dimensions: { world: 'b' }, order: ['world'] });
  assert.deepEqual(entitySelection('nolabel'), { dimensions: {}, order: [] });
});

test('D-36 intl: the dates the facts change within the year, the year end always among them', () => {
  const f = (validFrom?: string, validTo?: string): Fact => ({ attribute: 'legalForm', value: 'llc', validFrom, validTo });
  const sources: FactSources = {
    books: [f('2025-12-31'), f('2026-01-01'), f('2026-03-01T00:00:00Z'), f(undefined, '2026-06-30T23:59:59Z'), f(undefined, '2027-01-01')],
    labels: { 'world:tx': [f('2027-01-01', '2026-02-01'), f(undefined, '2025-12-31')] },
  };
  assert.deepEqual(factChangeDates(sources, 2026), ['2026-01-01', '2026-02-01', '2026-02-02', '2026-03-01', '2026-06-30', '2026-07-01', '2026-12-31']);
  // a fact ending on the first day of the year: that day is a change date
  assert.deepEqual(factChangeDates({ labels: { 'world:tx': [f(undefined, '2026-01-01')] } }, 2026), ['2026-01-01', '2026-01-02', '2026-12-31']);
  assert.deepEqual(factChangeDates({}, 2026), ['2026-01-01', '2026-12-31']);
});

test('D-36 intl: an entity\'s filings — due with its dates, blocked or undecided once, and never both due and blocked', () => {
  const verified = { kind: 'registration' as const, verifiedBy: 'owner', verifiedAt: '2026-01-05' };
  const filing = (form: string) => ({ kind: 'filing', form, frequency: 'yearly', due: `${form} due` });
  const rules = [
    // due all year at the year end; listed second but due first, since the year end is evaluated first
    rule('mid', 'entity-period', [is('activity', 'seasonal')], filing('Mid-year form')),
    rule('year', 'entity-period', [is('legalForm', 'llc')], filing('Year form')),
    // a rate rule in the same scope is not a filing
    rule('rate', 'entity-period', [is('legalForm', 'llc')], { kind: 'rate', level: 'state', name: 'r', rate: 0.01 }),
    // needs two verified facts: at the year end only taxTreatment is unverified; on 30 June and 1 July both are
    rule('two', 'entity-period', [is('legalForm', 'llc')], filing('Two form'), { requiresVerified: ['legalForm', 'taxTreatment'] }),
    // verified until 30 June, declared afterwards: due (on 30 June), so not also blocked
    rule('lapsed', 'entity-period', [is('exemptStatus', 'recognized_exempt')], filing('Lapsed form'), { requiresVerified: ['exemptStatus'] }),
  ];
  const sources: FactSources = {
    books: [
      // checked on the last day only (listed first, so it is the one used once in force); only declared before that
      { attribute: 'legalForm', value: 'llc', validFrom: '2026-12-31', evidence: verified },
      { attribute: 'legalForm', value: 'llc' },
      { attribute: 'activity', value: 'seasonal', validTo: '2026-06-30' },
      { attribute: 'taxTreatment', value: 'partnership' },
      { attribute: 'exemptStatus', value: 'recognized_exempt', validTo: '2026-06-30', evidence: verified },
      { attribute: 'exemptStatus', value: 'recognized_exempt', validFrom: '2026-07-01' },
    ],
  };
  const [books] = entityFilings(sources, [], 2026, rules);
  assert.equal(books.entity, 'books');
  assert.deepEqual(books.due.map(d => [d.ruleId, d.form, d.dates]), [
    ['year', 'Year form', ['2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31']],
    ['mid', 'Mid-year form', ['2026-01-01', '2026-06-30']],
    ['lapsed', 'Lapsed form', ['2026-01-01', '2026-06-30']],
  ]);
  assert.deepEqual(books.due[0], {
    ruleId: 'year', form: 'Year form', frequency: 'yearly', due: 'Year form due', because: ['legalForm in llc'], source: 'https://example.test/rule', status: 'calculation',
    dates: ['2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31'],
  });
  // the first answer kept is the year end's (taxTreatment only), not 1 July's (both), the last evaluated
  assert.deepEqual(books.blocked, [{ ruleId: 'two', form: 'Two form', unverified: ['taxTreatment'] }]);
  assert.deepEqual(books.undecided, []);
});

test('D-36 intl: undecided filings keep the year end\'s conflict, and a rule due on another date is not undecided', () => {
  const filing = (form: string) => ({ kind: 'filing', form, frequency: 'yearly', due: 'by year end' });
  const rules = [
    rule('u', 'entity-period', [is('legalForm', 'llc'), is('taxTreatment', 'partnership')], filing('U form')),
    rule('later', 'entity-period', [is('exemptStatus', 'pending')], filing('Later form')),
  ];
  const sources: FactSources = {
    labels: {
      'world:x': [
        { attribute: 'legalForm', value: 'llc' }, { attribute: 'taxTreatment', value: 'partnership' },
        { attribute: 'exemptStatus', value: 'pending' },
      ],
      // the legal form disagrees all year, the tax treatment from 1 July to 30 December, the exempt status from 2 July
      'entity:y': [
        { attribute: 'legalForm', value: 'corporation' },
        { attribute: 'taxTreatment', value: 'c_corporation', validFrom: '2026-07-01', validTo: '2026-12-30' },
        { attribute: 'exemptStatus', value: 'not_exempt', validFrom: '2026-07-02' },
      ],
    },
  };
  const out = entityFilings(sources, ['world:x+entity:y'], 2026, rules);
  assert.deepEqual(out.map(e => e.entity), ['books', 'world:x+entity:y']);
  assert.deepEqual(out[0], { entity: 'books', due: [], blocked: [], undecided: [] });
  // 'later' is undecided from 2 July but applied on 1 January and 1 July: it is due, and only due. 'u' keeps the year end's
  // conflict (the legal form), not 30 December's (both), the last date evaluated
  assert.deepEqual(out[1].due.map(d => [d.ruleId, d.dates]), [['later', ['2026-01-01', '2026-07-01']]]);
  assert.deepEqual(out[1].undecided, [{ ruleId: 'u', form: 'U form', conflicting: ['legalForm'] }]);
});

test('D-36 intl: the Canadian filing rows by tax and province', () => {
  const key = (rows: CaFilingBandRow[]) => rows.map(r => `${r.tax}/${r.province}/${r.frequency}`);
  assert.deepEqual(key(caFilingRows(undefined, 'QC')), ['QST/QC/annual', 'QST/QC/quarterly', 'QST/QC/monthly']);
  assert.deepEqual(key(caFilingRows('GST/HST', '')), ['GST/HST//annual', 'GST/HST//quarterly', 'GST/HST//monthly']);
  assert.deepEqual(key(caFilingRows('QST', 'ON')), []);
  assert.equal(caFilingRows().length, 9);
});

test('D-36 intl: each problem the Canadian filing table can have, word for word', () => {
  const SK = CA_FILING_CALENDAR.findIndex(r => r.tax === 'SK PST');
  assert.equal(CA_FILING_CALENDAR[3].tax + CA_FILING_CALENDAR[3].frequency, 'QSTannual');
  assert.deepEqual(caFilingCalendarProblems(), []);
  const at = (i: number, change: Partial<CaFilingBandRow>) => CA_FILING_CALENDAR.map((row, j) => (j === i ? { ...row, ...change } : row));
  // row 3 is QST annual
  assert.deepEqual(caFilingCalendarProblems(at(SK, { source: 'ftp://https://example.test' })), ['SK PST monthly: the row needs a tax and an https source']);
  assert.deepEqual(caFilingCalendarProblems(at(SK, { source: 'http://example.test' })), ['SK PST monthly: the row needs a tax and an https source']);
  const REVENUES = ['$0', '$1,500,000', '$6,000,000', '$30,000,000', '$100,000,000'];
  assert.deepEqual(caFilingCalendarProblems(at(SK, { tax: '' as CaFilingTax })), [
    ' monthly: the row needs a tax and an https source', 'SK PST has no row', ...REVENUES.map(revenue => `SK PST: ${revenue} of revenue matches 0 bands, expected exactly 1`),
  ]);
  for (const validFrom of ['2026-01-01x', 'x2026-01-01', '2026-1-01']) {
    assert.deepEqual(caFilingCalendarProblems(at(SK, { validFrom })), ['SK PST monthly: validFrom is not a date'], validFrom);
  }
  // QST annual with min = max = $1.5M: an empty band, and $1.5M itself is no longer in it: 0 bands
  assert.deepEqual(caFilingCalendarProblems(at(3, { minAnnualRevenueCents: 150_000_000 })), [
    'QST annual: the band is empty (min >= max)',
    'QST: $0 of revenue matches 0 bands, expected exactly 1',
    'QST: $1,500,000 of revenue matches 0 bands, expected exactly 1',
  ]);
  assert.deepEqual(caFilingCalendarProblems(at(3, { minAnnualRevenueCents: 150_000_001 })).slice(0, 1), ['QST annual: the band is empty (min >= max)']);
  // QST annual stretched to $6M overlaps quarterly at $6M exactly (both include their maximum); below it the minimums exclude
  assert.deepEqual(caFilingCalendarProblems(at(3, { maxAnnualRevenueCents: 600_000_000 })), ['QST: $6,000,000 of revenue matches 2 bands, expected exactly 1']);
  // the same SK row twice: every revenue figure matches both
  const sk = CA_FILING_CALENDAR[SK];
  assert.deepEqual(caFilingCalendarProblems([...CA_FILING_CALENDAR, sk]), REVENUES
    .map(revenue => `SK PST: ${revenue} of revenue matches 2 bands, expected exactly 1`));
  // QST missing altogether
  assert.deepEqual(caFilingCalendarProblems(CA_FILING_CALENDAR.filter(r => r.tax !== 'QST')), [
    'QST has no row', ...REVENUES.map(revenue => `QST: ${revenue} of revenue matches 0 bands, expected exactly 1`),
  ]);
});

test('D-36 intl: a UK flat-rate category on a date, both ends of its validity included', () => {
  const row = (percent: number, validFrom: string, validTo?: string): UkFrsCategoryRow =>
    ({ category: 'x', categoryName: 'X', percent, validFrom, validTo, source: 'https://www.gov.uk/x', checked: '2026-10-13' });
  const rows = [row(10, '2026-01-01', '2026-06-30'), row(12, '2026-07-01')];
  const percent = (date: string) => ukFrsCategory('x', date, rows)?.percent;
  assert.deepEqual(['2025-12-31', '2026-01-01', '2026-06-30', '2026-07-01', '2030-01-01'].map(percent), [undefined, 10, 10, 12, 12]);
  assert.equal(ukFrsCategory('y', '2026-07-01', rows), undefined);
  assert.equal(ukFrsCategory('accountancy', '2026-07-01')?.percent, 14.5);
});

test('D-36 intl: each problem the UK scheme tables can have, word for word', () => {
  assert.deepEqual(ukSchemeProblems(), []);
  const cat = (i: number, change: Partial<UkFrsCategoryRow>) => UK_FRS_CATEGORIES.map((row, j) => (j === i ? { ...row, ...change } : row));
  const first = UK_FRS_CATEGORIES[0].category;
  const outside = (p: number) => `${first}: ${p}% is outside the FRS range GOV.UK publishes (up to the 16.5% limited-cost-trader rate)`;
  assert.deepEqual(ukSchemeProblems([...UK_FRS_CATEGORIES, UK_FRS_CATEGORIES[0]]), [`${first}: duplicate category`]);
  assert.deepEqual(ukSchemeProblems(cat(0, { percent: 0 })), [outside(0)]);
  assert.deepEqual(ukSchemeProblems(cat(0, { percent: -1 })), [outside(-1)]);
  assert.deepEqual(ukSchemeProblems(cat(0, { percent: 16.6 })), [outside(16.6)]);
  assert.deepEqual(ukSchemeProblems(cat(0, { percent: 16.5 })), []);
  assert.deepEqual(ukSchemeProblems(cat(0, { source: 'http://example.test/https://www.gov.uk/x' })), [`${first}: the source must be a GOV.UK page`]);
  for (const validFrom of ['2017-04-01x', 'x2017-04-01']) {
    assert.deepEqual(ukSchemeProblems(cat(0, { validFrom })), [`${first}: validFrom is not a date`], validFrom);
  }
  assert.deepEqual(ukSchemeProblems(UK_FRS_CATEGORIES.filter(r => r.category !== 'limited-cost-trader')), ['the limited-cost-trader rate is missing']);
  const threshold = (change: Partial<UkSchemeThresholdRow>) => [{ ...UK_VAT_SCHEME_THRESHOLDS[0], ...change }];
  const id = UK_VAT_SCHEME_THRESHOLDS[0].id;
  assert.deepEqual(ukSchemeProblems(UK_FRS_CATEGORIES, threshold({ thresholdCents: 0 })), [`${id}: the threshold must be positive`]);
  assert.deepEqual(ukSchemeProblems(UK_FRS_CATEGORIES, threshold({ thresholdCents: 1 })), []);
  assert.deepEqual(ukSchemeProblems(UK_FRS_CATEGORIES, threshold({ currency: 'EUR' as 'GBP' })), [`${id}: a UK scheme threshold is in GBP`]);
  assert.deepEqual(ukSchemeProblems(UK_FRS_CATEGORIES, threshold({ source: 'http://example.test/https://www.gov.uk/x' })), [`${id}: the source must be a GOV.UK page`]);
});

test('D-36 intl: an EU country code, trimmed, Greece as EL, nothing outside the EU', () => {
  assert.deepEqual([' de ', 'gr', 'EL', 'GB', 'XX', ''].map(euCountry), ['DE', 'EL', 'EL', null, null, null]);
  assert.equal(euCountry(12), null);
  assert.equal(euCountry(undefined), null);
});

test('D-36 intl: an EU report period — a quarter or a month, February by the leap-year rule', () => {
  const end = (text: string) => euReportPeriod(text)?.endDate;
  // 2024 and 2000 are leap years (÷4; ÷400); 2023 is not; 1900 and 2100 are not (÷100 but not ÷400)
  assert.deepEqual(['2024-02', '2000-02', '2023-02', '1900-02', '2100-02'].map(end), ['2024-02-29', '2000-02-29', '2023-02-28', '1900-02-28', '2100-02-28']);
  assert.deepEqual(euReportPeriod('2024-Q1'), { startDate: '2024-01-01', endDate: '2024-03-31' });
  assert.deepEqual(euReportPeriod('2026-Q4'), { startDate: '2026-10-01', endDate: '2026-12-31' });
  assert.deepEqual(euReportPeriod('2026-11'), { startDate: '2026-11-01', endDate: '2026-11-30' });
  for (const text of ['x2026-Q1', '2026-Q1x', '2026-Q5', 'x2026-01', '2026-01x', '2026-13', '2026-1']) assert.equal(euReportPeriod(text), null, text);
});

test('D-36 intl: splitting minor units by weight, largest remainder first, ties to the earlier part', () => {
  // 10 over 1:2:4 = 1.43, 2.86, 5.71 → 1, 2, 5 and 2 left: to .86 then .71 → 1, 3, 6
  assert.deepEqual(splitMinorUnits(10, [1, 2, 4]), [1, 3, 6]);
  assert.deepEqual(splitMinorUnits(-10, [1, 2, 4]), [-1, -3, -6]);
  // 7 over 10:1 = 6.36, 0.64 → 6, 0 and 1 left: the larger remainder is the small part's → 6, 1
  assert.deepEqual(splitMinorUnits(7, [10, 1]), [6, 1]);
  // 2 over three equal parts = 0.67 each: the first two get one each
  assert.deepEqual(splitMinorUnits(2, [1, 1, 1]), [1, 1, 0]);
  assert.deepEqual(splitMinorUnits(5, [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1]), [0, 0, 0, 0, 5]);
  assert.deepEqual(splitMinorUnits(5, [0, 0]), [0, 0]);
});
