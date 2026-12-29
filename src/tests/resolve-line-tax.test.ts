/** A sale line's tax from the seller entity, the buyer's place, the date and certificates (PLAN §6). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSellerProfile, type TaxProfiles } from '../areas/tax/domain/tax/profile';
import { resolveLineTax } from '../areas/tax/domain/tax/resolveLineTax';

const profiles: TaxProfiles = {
  books: { place: { country: 'IL' }, registrations: [{ kind: 'vat', number: '514000000', place: { country: 'IL' } }] },
  labels: {
    'world:tx': { place: { country: 'US', state: 'TX' }, registrations: [{ kind: 'sales_tax', number: '320001', place: { country: 'US', state: 'TX' }, validFrom: '2026-01-01' }] },
  },
};
const israel = resolveSellerProfile(profiles, {}, ['world']);
const texas = resolveSellerProfile(profiles, { world: 'tx' }, ['world']);
const txTable = { 'US-TX': () => [{ level: 'state' as const, name: 'Texas', rate: 0.0625 }, { level: 'city' as const, name: 'Austin', rate: 0.02 }] };

test('Israel: 17% before 2025, 18% from 1 Jan 2025; Eilat zero; abroad zero; a certificate exempts', () => {
  assert.equal(resolveLineTax({ seller: israel, buyer: { country: 'IL' }, date: '2024-12-31' }).rate, 0.17);
  const now = resolveLineTax({ seller: israel, buyer: { country: 'IL', city: 'Haifa' }, date: '2026-10-11' });
  assert.deepEqual([now.reason, now.rate, now.registration], ['taxed', 0.18, 'vat:IL:514000000']);
  assert.equal(resolveLineTax({ seller: israel, buyer: { country: 'IL', district: 'Eilat' }, date: '2026-10-11' }).reason, 'zero-area');
  assert.equal(resolveLineTax({ seller: israel, buyer: { country: 'DE' }, date: '2026-10-11' }).reason, 'export');
  assert.equal(resolveLineTax({ seller: israel, buyer: { country: 'IL' }, date: '2026-10-11', exempt: true }).reason, 'exempt-certificate');
  assert.equal(resolveLineTax({ seller: israel, date: '2026-10-11' }).rate, 0.18, 'no buyer place: the seller place');
});

test('The Texas entity: taxed in Texas with its permit, from the permit date; not in a state without one; never guessed', () => {
  const austin = resolveLineTax({ seller: texas, buyer: { country: 'US', state: 'TX', city: 'Austin' }, date: '2026-03-01', tables: txTable });
  assert.deepEqual([austin.reason, austin.rate, austin.registration], ['taxed', 0.0825, 'sales_tax:US-TX:320001']);
  assert.equal(resolveLineTax({ seller: texas, buyer: { country: 'US', state: 'TX' }, date: '2025-12-31', tables: txTable }).reason, 'not-registered');
  assert.equal(resolveLineTax({ seller: texas, buyer: { country: 'US', state: 'CA' }, date: '2026-03-01', tables: txTable }).reason, 'not-registered');
  assert.equal(resolveLineTax({ seller: texas, buyer: { country: 'US', state: 'TX' }, date: '2026-03-01' }).reason, 'no-rate-table');
  assert.equal(resolveLineTax({ seller: texas, buyer: { country: 'IL' }, date: '2026-03-01' }).reason, 'export');
});

test('the tax choice for a rate: the matching code, an exempt one for zero, else a custom percent', async () => {
  const { taxChoiceFor } = await import('../areas/tax/domain/tax/resolveLineTax');
  const codes = [{ id: 'vat18', treatment: 'standard', components: [{ rate: 0.18 }] }, { id: 'ex', treatment: 'exempt', components: [] as Array<{ rate: number }> }];
  const eff = (c: Array<{ rate: number }>) => c.reduce((s, x) => s + x.rate, 0);
  assert.deepEqual(taxChoiceFor(0.18, codes, eff), { taxCodeId: 'vat18', taxRate: 0 });
  assert.deepEqual(taxChoiceFor(0, codes, eff), { taxCodeId: 'ex', taxRate: 0 });
  assert.deepEqual(taxChoiceFor(0.0825, codes, eff), { taxCodeId: undefined, taxRate: 8.25 });
});


test('a saved tax code must match jurisdiction parts, not only the aggregate percentage', async () => {
  const { taxChoiceFor } = await import('../areas/tax/domain/tax/resolveLineTax');
  const codes = [
    { id: 'north', components: [{ name: 'North County', rate: 0.05 }, { name: 'North City', rate: 0.0325 }] },
    { id: 'south', components: [{ name: 'South County', rate: 0.05 }, { name: 'South City', rate: 0.0325 }] },
  ];
  const effective = (parts: Array<{ rate: number }>) => parts.reduce((sum, part) => sum + part.rate, 0);
  const chosen = taxChoiceFor(0.0825, codes, effective, undefined, [
    { name: 'South County', rate: 0.05 }, { name: 'South City', rate: 0.0325 },
  ]);
  assert.deepEqual(chosen, { taxCodeId: 'south', taxRate: 0 });
  const unmatched = taxChoiceFor(0.0825, codes, effective, undefined, [
    { name: 'Different County', rate: 0.05 }, { name: 'Different City', rate: 0.0325 },
  ]);
  assert.deepEqual(unmatched, { taxCodeId: undefined, taxRate: 8.25 });

  const identified = [{ id: 'city-x', components: [{ name: 'Metro', rate: 0.0825, code: 'X', ids: ['jurisdiction-x'] }] }];
  const sameAddress = taxChoiceFor(0.0825, identified, effective, undefined, [{ name: 'Metro', rate: 0.0825, code: 'X', ids: ['jurisdiction-x'] }]);
  assert.deepEqual(sameAddress, { taxCodeId: 'city-x', taxRate: 0 });
  const sameLabelOtherPlace = taxChoiceFor(0.0825, identified, effective, undefined, [{ name: 'Metro', rate: 0.0825, code: 'Y', ids: ['jurisdiction-y'] }]);
  assert.deepEqual(sameLabelOtherPlace, { taxCodeId: undefined, taxRate: 8.25 }, 'matching percentage and display name cannot select a different jurisdiction');
  const leveled = [{ id: 'city-metro', components: [{ name: 'Metro', rate: 0.0825, level: 'city' }] }];
  assert.deepEqual(
    taxChoiceFor(0.0825, leveled, effective, undefined, [{ name: 'Metro', rate: 0.0825, level: 'district' }]),
    { taxCodeId: undefined, taxRate: 8.25 },
    'the same name and rate at another level is another locality',
  );
});
