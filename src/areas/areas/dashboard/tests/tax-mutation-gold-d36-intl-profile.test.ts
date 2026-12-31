/**
 * D-36 (intl): the seller profile a line resolves to (`resolveSellerProfile`), read in full for each case — the
 * label chain nearest first, a value's parents, the first dimension that has a profile, each field from the
 * nearest level that has it, a locality never taken from a place in another state, and a level in another
 * country passing down only its name and basis; plus a value's ancestry, the registrations in force on a day
 * and a registration's key; and every reason a profile is refused, in its own words.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeAncestry, placeState, registrationKey, registrationsOn, resolveSellerProfile, taxProfilesProblem, type TaxProfiles } from '../areas/tax/domain/tax/profile';

const CA_PERMIT = { kind: 'sales_tax' as const, number: 'CA-1', place: { country: 'US', state: 'CA' } };
const CA_PLACE = { country: 'US', state: 'CA', city: 'San Jose', county: 'Santa Clara', postalCode: '95110' };
const PROFILES: TaxProfiles = {
  books: { name: 'Books Ltd', basis: 'accrual', place: CA_PLACE, advanceTaxRatePercent: 3, advanceTaxFrequency: 'monthly', registrations: [CA_PERMIT] },
  labels: {
    'entity:tx': { name: 'Texas LLC', place: { country: 'US', state: 'TX', city: '' } },
    'entity:tx/austin': { place: { country: 'US', region: 'tx', city: 'Austin', district: '' } },
    'entity:il': { name: 'IL Ltd', basis: 'cash', place: { country: 'IL', city: 'Haifa' }, advanceTaxRatePercent: 5, registrations: [{ kind: 'vat', number: '1', place: { country: 'IL' } }] },
    'entity:il/eilat': { place: { country: 'il', city: 'Eilat' } },
    'entity:nostate': { name: 'NS', place: { country: 'US' } },
    'location:x': { name: 'Loc X', basis: 'cash', advanceTaxFrequency: 'bimonthly' },
  },
};
const ORDER = ['location', 'entity'];
const BOOKS_FIELDS = { basis: 'accrual', advanceTaxRatePercent: 3, advanceTaxFrequency: 'monthly', registrations: [CA_PERMIT] };

test('D-36 intl: Austin under Texas under California books — Texas name, Austin city, no California locality', () => {
  // Austin's own region "tx" is the same state as Texas, so the two places merge; the books are in California,
  // so their county and postal code are not taken; empty fields ("" city, "" district) are not written over
  const austin = { from: ['entity:tx/austin', 'entity:tx', 'books'], name: 'Texas LLC', ...BOOKS_FIELDS, place: { country: 'US', state: 'TX', region: 'tx', city: 'Austin' } };
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'tx/austin' }, ORDER), austin);
  // a value with no profile of its own takes its nearest parent's
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'tx/austin/north' }, ORDER), austin);
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'tx' }, ORDER),
    { from: ['entity:tx', 'books'], name: 'Texas LLC', ...BOOKS_FIELDS, place: { country: 'US', state: 'TX' } });
});

test('D-36 intl: a place that names no state takes the books\' locality; the first dimension with a profile wins', () => {
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'nostate' }, ORDER),
    { from: ['entity:nostate', 'books'], name: 'NS', ...BOOKS_FIELDS, place: CA_PLACE });
  // location comes first in the order and has a profile, so the entity label is not looked at
  assert.deepEqual(resolveSellerProfile(PROFILES, { location: 'x', entity: 'tx' }, ORDER),
    { from: ['location:x', 'books'], name: 'Loc X', basis: 'cash', advanceTaxFrequency: 'bimonthly', advanceTaxRatePercent: 3, registrations: [CA_PERMIT], place: CA_PLACE });
  const books = { from: ['books'], name: 'Books Ltd', ...BOOKS_FIELDS, place: CA_PLACE };
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'none' }, ORDER), books);
  assert.deepEqual(resolveSellerProfile(PROFILES, { location: '', entity: '' }, ORDER), books);
  assert.deepEqual(resolveSellerProfile(PROFILES, null, ORDER), books);
  assert.deepEqual(resolveSellerProfile(null, { entity: 'tx' }, ['entity']), { from: [] });
});

test('D-36 intl: an Israeli entity under US books takes nothing from them but is told they are in another country', () => {
  // "il" (lower case) is Israel; the books in the US give neither name nor basis, as Israel's own level has both
  assert.deepEqual(resolveSellerProfile(PROFILES, { entity: 'il/eilat' }, ORDER), {
    from: ['entity:il/eilat', 'entity:il', 'books'],
    name: 'IL Ltd', basis: 'cash', advanceTaxRatePercent: 5,
    registrations: [{ kind: 'vat', number: '1', place: { country: 'IL' } }],
    place: { country: 'il', city: 'Eilat' },
    otherCountry: ['books'],
  });
  // with no books there is no other country to report
  assert.deepEqual(resolveSellerProfile({ labels: PROFILES.labels }, { entity: 'il/eilat' }, ['entity']), {
    from: ['entity:il/eilat', 'entity:il'],
    name: 'IL Ltd', basis: 'cash', advanceTaxRatePercent: 5,
    registrations: [{ kind: 'vat', number: '1', place: { country: 'IL' } }],
    place: { country: 'il', city: 'Eilat' },
  });
  // a US branch under Israeli books: the books pass down their name and basis only
  assert.deepEqual(resolveSellerProfile({ books: PROFILES.labels!['entity:il'], labels: { 'b:us': { place: { country: 'US', state: 'NY' } } } }, { b: 'us' }, ['b']), {
    from: ['b:us', 'books'], name: 'IL Ltd', basis: 'cash', place: { country: 'US', state: 'NY' }, otherCountry: ['books'],
  });
});

test('D-36 intl: ancestry, a place\'s state, registrations in force and a registration\'s key', () => {
  assert.deepEqual(nodeAncestry('homes/maui/kihei'), ['homes/maui/kihei', 'homes/maui', 'homes']);
  assert.deepEqual(nodeAncestry('/a//b/'), ['a/b', 'a']);
  assert.deepEqual(nodeAncestry(''), []);
  assert.equal(placeState({ state: ' tx ', region: 'CA' }), 'TX');
  assert.equal(placeState({ region: 'ca' }), 'CA');
  assert.equal(placeState(null), '');
  const regs = {
    registrations: [
      { kind: 'vat' as const, number: 'A', place: { country: 'IL' }, validFrom: '2026-02-01', validTo: '2026-02-28' },
      { kind: 'vat' as const, number: 'B', place: { country: 'IL' } },
      { kind: 'employer' as const, number: 'C', place: { country: 'IL' } },
    ],
  };
  assert.deepEqual(registrationsOn(regs, 'vat', '2026-02-01').map(r => r.number), ['A', 'B']);
  assert.deepEqual(registrationsOn(regs, 'vat', '2026-02-28').map(r => r.number), ['A', 'B']);
  assert.deepEqual(registrationsOn(regs, 'vat', '2026-01-31').map(r => r.number), ['B']);
  assert.deepEqual(registrationsOn(regs, 'vat', '2026-03-01').map(r => r.number), ['B']);
  assert.deepEqual(registrationsOn({}, 'vat', '2026-03-01'), []);
  assert.equal(registrationKey({ kind: 'sales_tax', number: '32', place: { country: 'US', region: 'tx', city: 'Austin' } }), 'sales_tax:US-TX-Austin:32');
  assert.equal(registrationKey({ kind: 'vat', number: '514', place: { country: 'IL' } }), 'vat:IL:514');
});

test('D-36 intl: each reason profiles are refused, word for word, and the edges that pass', () => {
  const B = 'The books\' profile';
  const books = (profile: unknown) => taxProfilesProblem({ books: profile });
  const reg = (r: Record<string, unknown>) => books({ registrations: [{ kind: 'vat', number: 'N-1', place: { country: 'IL' }, ...r }] });
  const cases: Array<[string | null, unknown]> = [
    ['The tax profiles are not readable', null],
    ['The tax profiles are not readable', 'x'],
    ['The tax profiles are not readable', []],
    [null, {}],
    [null, { books: { name: 'x'.repeat(120), basis: 'cash', advanceTaxRatePercent: 0 } }],
    [null, { books: { basis: 'accrual', advanceTaxRatePercent: 100, advanceTaxFrequency: 'monthly' } }],
    [`${B}: not readable`, { books: null }],
    [`${B}: not readable`, { books: 'x' }],
    [`${B}: not readable`, { books: [] }],
    [`${B}: the name is 1 to 120 characters`, { books: { name: '  ' } }],
    [`${B}: the name is 1 to 120 characters`, { books: { name: 'x'.repeat(121) } }],
    [`${B}: the name is 1 to 120 characters`, { books: { name: 5 } }],
    [`${B}: the basis is accrual or cash`, { books: { basis: 'other' } }],
    [`${B}: the advance tax rate is a percentage between 0 and 100`, { books: { advanceTaxRatePercent: '3' } }],
    [`${B}: the advance tax rate is a percentage between 0 and 100`, { books: { advanceTaxRatePercent: Number.NaN } }],
    [`${B}: the advance tax rate is a percentage between 0 and 100`, { books: { advanceTaxRatePercent: 100.01 } }],
    [`${B}: the advance tax rate is a percentage between 0 and 100`, { books: { advanceTaxRatePercent: -0.01 } }],
    [`${B}: the advance tax frequency is monthly or bimonthly`, { books: { advanceTaxFrequency: 'weekly' } }],
    [`${B}: the place is not readable`, { books: { place: null } }],
    [`${B}: the place is not readable`, { books: { place: 'US' } }],
    [`${B}: the country is a two-letter code (US, IL)`, { books: { place: {} } }],
    [`${B}: the country is a two-letter code (US, IL)`, { books: { place: { country: 'us' } } }],
    [`${B}: the country is a two-letter code (US, IL)`, { books: { place: { country: 'USA' } } }],
    [`${B}: the country is a two-letter code (US, IL)`, { books: { place: { country: 'xUSx' } } }],
    [`${B}: the state is a short code (TX, CA)`, { books: { place: { country: 'US', state: 'TEXA' } } }],
    [`${B}: the state is a short code (TX, CA)`, { books: { place: { country: 'US', state: 'tx' } } }],
    [`${B}: the state is a short code (TX, CA)`, { books: { place: { country: 'US', state: 'xTXx' } } }],
    [null, { books: { place: { country: 'US', state: 'NY1', region: 'R2' } } }],
    [`${B}: the region is a short code (TX, CA)`, { books: { place: { country: 'CA', region: 'ON-X' } } }],
    [`${B}: the region is a short code (TX, CA)`, { books: { place: { country: 'CA', region: 'xONx' } } }],
    [`${B}: the county is 1 to 80 characters`, { books: { place: { country: 'US', county: ' ' } } }],
    [`${B}: the city is 1 to 80 characters`, { books: { place: { country: 'US', city: 'c'.repeat(81) } } }],
    [null, { books: { place: { country: 'US', city: 'c'.repeat(80) } } }],
    [`${B}: the district is 1 to 80 characters`, { books: { place: { country: 'US', district: 3 } } }],
    [`${B}: the postal code is 1 to 80 characters`, { books: { place: { country: 'US', postalCode: '' } } }],
    [`${B}: up to 30 registrations`, { books: { registrations: 'vat' } }],
    [`${B}: up to 30 registrations`, { books: { registrations: Array.from({ length: 31 }, () => ({ kind: 'vat', number: '1', place: { country: 'IL' } })) } }],
    [null, { books: { registrations: Array.from({ length: 30 }, () => ({ kind: 'vat', number: '1', place: { country: 'IL' } })) } }],
    [`${B}: a registration's kind is not known`, { books: { registrations: [null] } }],
    [`${B}: a registration number is 1 to 40 letters, digits, spaces, dots, dashes or slashes`, { books: { registrations: [{ kind: 'employer', number: 7 }] } }],
    [`${B}: a registration number is 1 to 40 letters, digits, spaces, dots, dashes or slashes`, { books: { registrations: [{ kind: 'income_tax', number: 'x'.repeat(41) }] } }],
    [`${B}: a registration number is 1 to 40 letters, digits, spaces, dots, dashes or slashes`, { books: { registrations: [{ kind: 'withholding', number: '  ' }] } }],
    [`${B}: a registration number is 1 to 40 letters, digits, spaces, dots, dashes or slashes`, { books: { registrations: [{ kind: 'vat', number: '#1 ok' }] } }],
    [`${B}: a registration number is 1 to 40 letters, digits, spaces, dots, dashes or slashes`, { books: { registrations: [{ kind: 'vat', number: 'ok 1#' }] } }],
    [`${B}: registration A 1.2-3/4 needs its place`, { books: { registrations: [{ kind: 'sales_tax', number: 'A 1.2-3/4' }] } }],
    [`${B}, registration N: the country is a two-letter code (US, IL)`, { books: { registrations: [{ kind: 'vat', number: 'N', place: { country: 'il' } }] } }],
  ];
  for (const [want, value] of cases) assert.equal(taxProfilesProblem(value), want, JSON.stringify(value));
  assert.equal(reg({ filing: 'weekly' }), `${B}: registration N-1 has an unknown filing frequency`);
  for (const filing of ['monthly', 'bimonthly', 'quarterly', 'yearly']) assert.equal(reg({ filing }), null);
  assert.equal(reg({ validFrom: '2026-1-01' }), `${B}: registration N-1 has a date that is not YYYY-MM-DD`);
  assert.equal(reg({ validTo: 'x2026-01-01' }), `${B}: registration N-1 has a date that is not YYYY-MM-DD`);
  assert.equal(reg({ validTo: '2026-01-01x' }), `${B}: registration N-1 has a date that is not YYYY-MM-DD`);
  assert.equal(reg({ validFrom: '2026-01-02', validTo: '2026-01-01' }), `${B}: registration N-1 ends before it starts`);
  assert.equal(reg({ validFrom: '2026-01-01', validTo: '2026-01-01' }), null);
  assert.equal(reg({ validTo: '2026-01-01' }), null);
  // label profiles
  assert.equal(taxProfilesProblem({ labels: null }), 'The label profiles are not readable');
  assert.equal(taxProfilesProblem({ labels: 'x' }), 'The label profiles are not readable');
  assert.equal(taxProfilesProblem({ labels: [] }), 'The label profiles are not readable');
  const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`d:${i}`, {}]));
  assert.equal(taxProfilesProblem({ labels: many(501) }), 'Up to 500 label profiles');
  assert.equal(taxProfilesProblem({ labels: many(500) }), null);
  for (const key of ['nolabel', ':x', 'd: x', 'd:x:y', 'd x:y', `${'d'.repeat(41)}:x`, `d:${'x'.repeat(201)}`, 'xd:x'.replace('x', '!')]) {
    assert.equal(taxProfilesProblem({ labels: { [key]: {} } }), `"${key}" is not a label (label:value)`, key);
  }
  for (const key of [`${'d'.repeat(40)}:x`, `d:${'x'.repeat(200)}`, 'A-z_9:v w/1']) assert.equal(taxProfilesProblem({ labels: { [key]: {} } }), null, key);
  assert.equal(taxProfilesProblem({ labels: { 'd:1': { basis: 'x' } } }), 'The profile of d:1: the basis is accrual or cash');
  assert.equal(taxProfilesProblem({ books: { basis: 'x' }, labels: { 'd:1': { basis: 'y' } } }), `${B}: the basis is accrual or cash`);
});

test('D-36 intl: the edges of the profile chain — a dimension with no profile is passed over, countries compared trimmed', () => {
  const books = { name: 'Books', place: { country: 'US', state: 'CA', city: 'LA', district: 'D1', county: '', postalCode: '90001' }, advanceTaxRatePercent: 5 };
  const p: TaxProfiles = {
    books,
    labels: {
      'b:y': { place: { country: ' us ', state: 'TX' }, advanceTaxRatePercent: 3 },
      'c:us': { name: 'US parent', place: { country: 'US' } },
      // places that name no country (a stored profile can lack it)
      'c:us/tx': { place: { state: 'TX' } as never },
      'd:ca': { place: { state: 'CA' } as never },
    },
  };
  // a has a value but no profile, so b is used; " us " is the books' country; the books' CA locality is not taken,
  // their empty county stays empty, and their 5% rate does not replace the label's 3%
  assert.deepEqual(resolveSellerProfile(p, { a: 'x', b: 'y' }, ['a', 'b']), {
    from: ['b:y', 'books'], name: 'Books', advanceTaxRatePercent: 3, place: { country: ' us ', state: 'TX', county: '' },
  });
  // c:us/tx names no country: it inherits the US from its parent, so books in Israel are in another country
  const il = { ...p, books: { name: 'IL Books', place: { country: 'IL' }, advanceTaxRatePercent: 5 } };
  assert.deepEqual(resolveSellerProfile(il, { c: 'us/tx' }, ['c']), {
    from: ['c:us/tx', 'c:us', 'books'], name: 'US parent', place: { country: 'US', state: 'TX' }, otherCountry: ['books'],
  });
  // the same state: the books' locality is inherited
  assert.deepEqual(resolveSellerProfile(p, { d: 'ca' }, ['d']), {
    from: ['d:ca', 'books'], name: 'Books', advanceTaxRatePercent: 5, place: { ...books.place, state: 'CA' },
  });
  // books naming no country are not "another country"
  const noCountry = { ...p, books: { name: 'B', advanceTaxRatePercent: 5, place: { state: 'TX' } as never } };
  assert.deepEqual(resolveSellerProfile(noCountry, { c: 'us' }, ['c']), { from: ['c:us', 'books'], name: 'US parent', advanceTaxRatePercent: 5, place: { country: 'US', state: 'TX' } });
});

test('D-36 intl: the profile checks reach every label, and bimonthly is a frequency', () => {
  assert.equal(taxProfilesProblem({ books: { advanceTaxFrequency: 'bimonthly' } }), null);
  assert.equal(taxProfilesProblem({ books: { name: 'B' }, labels: { 'a:1': { name: '' } } }), 'The profile of a:1: the name is 1 to 120 characters');
  assert.equal(taxProfilesProblem({ labels: { 'a:1': { name: 'ok' }, 'a:2': { basis: 'x' } } }), 'The profile of a:2: the basis is accrual or cash');
});
