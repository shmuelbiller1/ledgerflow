/**
 * A branch under another branch follows its tax number, facts and look; a credit follows the seller of what it credits.
 * Books in Israel with the number 510000001; Wharf, and Dock and Crane beneath it, have 510000002. By hand: 180.00 tax on Dock's
 * invoice less 18.00 on a credit for it is 162.00 for Wharf's number, and 36.00 on Lane's invoice is all of the books'.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brandingForLabels } from '../lib/entityBranding';
import { familyOf, labelChain } from '../areas/accounting/domain/labelFamily';
import { composeFacts } from '../lib/rules/facts';
import { factSources } from '../lib/rules/fromTaxProfiles';
import { israelVatReturn, type IlVatDocument } from '../areas/tax/domain/tax/ilVatReturn';
import { resolveSellerProfile, withSellersOfCredits, type TaxProfiles } from '../areas/tax/domain/tax/profile';
import { purchaseTaxClaimable } from '../lib/tax/purchaseTax';
import type { DimensionNode } from '../types';

const node = (id: string, more: Partial<DimensionNode> = {}) => ({ id, dimensionId: 'location', description: id, status: 'active', ...more }) as DimensionNode;
const nodes = [node('Lane'), node('Wharf', { description: 'Harbour', aliases: ['Quay', 'Lane'] }), node('Dock', { parentId: 'Wharf' }), node('Crane', { parentId: 'Dock', description: 'Both' }), node('Mill', { description: 'Both' })];
const family = familyOf(['location:Wharf'], nodes);
const place = { country: 'IL' };
const number = (value: string) => ({ place, registrations: [{ kind: 'vat' as const, number: value, place }] });
const profiles: TaxProfiles = { books: number('510000001'), labels: { 'location:Wharf': number('510000002') }, family };

test('the family: parents and other names of what has something of its own; a code before a name, a shared name is nobody\'s', () => {
  assert.deepEqual(family, { 'location:dock': 'Wharf', 'location:crane': 'Dock', 'location:harbour': 'Wharf', 'location:quay': 'Wharf' });
  assert.deepEqual(labelChain('location', 'Crane', family), ['Crane', 'Dock', 'Wharf']);
  assert.deepEqual(labelChain('location', 'QUAY', family), ['QUAY', 'Wharf']);
  assert.deepEqual(labelChain('location', 'homes/maui', undefined), ['homes/maui', 'homes']);
  assert.deepEqual(labelChain('location', 'Lane / Dock', undefined), ['Lane / Dock', 'Lane/Dock', 'Lane'], 'as it is written first');
  assert.deepEqual(labelChain('location', 'a', { 'location:a': 'b', 'location:b': 'a' }), ['a', 'b'], 'a loop ends');
});

test('a profile kept under a name with spaces around the slash is found', () => {
  const spaced: TaxProfiles = { books: number('510000001'), labels: { 'location:Lane / Dock': number('510000004'), 'location:Lane': number('510000003') } };
  const of = (location: string) => resolveSellerProfile(spaced, { location }, ['location']).registrations?.[0].number;
  assert.deepEqual(['Lane / Dock', 'Lane / Crane', 'Mill'].map(of), ['510000004', '510000003', '510000001']);
});

test('each number files its own branches and the credits for them', () => {
  const sale = (id: string, location: string | undefined, taxAmountCents: number, more: object = {}) => ({
    id, date: '2026-03-10', status: 'sent', currency: 'ILS', taxVersion: 2, amountCents: taxAmountCents / 18 * 118, taxAmountCents, ...(location ? { items: [{ dimensions: { location } }] } : {}), ...more }) as unknown as IlVatDocument;
  const due = (registration: string) => israelVatReturn({
    registration, profiles, order: ['location'], startDate: '2026-03-01', endDate: '2026-03-31', baseCurrency: 'ILS', bills: [],
    invoices: [sale('a', 'Dock', 180_00), sale('b', 'Lane', 36_00)], creditNotes: [sale('c', undefined, 18_00, { status: 'open', invoiceId: 'a' })],
  }).toPayCents;
  assert.deepEqual([due('vat:IL:510000001'), due('vat:IL:510000002')], [36_00, 162_00]);
});

test('a supplier\'s credit is claimed as its bill is, and a credit that names a label keeps it', () => {
  const books = { dimensions: [{ id: 'location', isWorld: true }], taxProfiles: { books: { place }, labels: { 'location:Wharf': { place: { country: 'US', state: 'OH' } } }, family } };
  const bill = { id: 'b', splits: [{ dimensions: { location: 'Dock' } }] };
  const { vendorCredits } = withSellersOfCredits({ bills: [bill], vendorCredits: [{ billId: 'b' }, { billId: 'b', dimensions: { location: 'Lane' } }, { billId: 'gone' }] });
  assert.deepEqual([bill, ...vendorCredits].map(doc => purchaseTaxClaimable(books, doc)), [false, false, true, true]);
});

test('facts and the look of a document come from the value above too', () => {
  const sources = factSources(profiles, { labels: { 'location:Wharf': [{ attribute: 'legalForm', value: 'llc' }] } });
  assert.deepEqual(composeFacts(sources, { location: 'Crane' }, ['location'], '2026-03-10').facts.legalForm?.values, ['llc']);
  const look = (location: string) => brandingForLabels({ color: '#111111' }, { labels: { 'location:Wharf': { color: '#222222' } } }, { location }, ['location'], family).color;
  assert.deepEqual(['Crane', 'Harbour', 'Lane'].map(look), ['#222222', '#222222', '#111111']);
});
