/**
 * D-36 (intl): the capability table and its words (`capability.ts`), the declared-vs-verified fact count, and the
 * last day each dated tax table covers (`taxTableLastDays.ts`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAX_CAPABILITY_COPY,
  TAX_CAPABILITY_TABLE,
  summarizeProfileFacts,
  taxCapabilityCopy,
  taxCapabilityCsvValue,
  taxCapabilityFor,
} from '../lib/tax/capability';
import { TAX_TABLES, staleTaxTable, staleTaxTablesOn } from '../lib/tax/taxTableLastDays';
import type { FactSources } from '../lib/rules/facts';

test('D-36 intl: every capability level in words, and every screen at "calculation"', () => {
  assert.deepEqual(TAX_CAPABILITY_COPY, {
    calculation: {
      badgeEn: 'Calculation only', badgeHe: 'חישוב בלבד',
      summaryEn: 'Calculation only — check these figures with an accountant before filing with a tax authority.',
      summaryHe: 'חישוב בלבד — יש לבדוק את הסכומים מול רואה חשבון לפני הגשה לרשות המס.',
    },
    reviewed: {
      badgeEn: 'Reviewed by an accountant', badgeHe: 'נבדק בידי רואה חשבון',
      summaryEn: 'Reviewed by an accountant — confirm no entries changed since review before filing.',
      summaryHe: 'נבדק בידי רואה חשבון — ודאו שלא בוצעו שינויים מאז הבדיקה לפני ההגשה.',
    },
    'filing-ready': {
      badgeEn: 'Filing-ready', badgeHe: 'מוכן להגשה',
      summaryEn: 'Filing-ready — validated against the authority format for this period.',
      summaryHe: 'מוכן להגשה — אומת מול מבנה הדיווח של רשות המס לתקופה זו.',
    },
  });
  assert.deepEqual(Object.keys(TAX_CAPABILITY_TABLE), [
    'taxes', 'tax-liability', 'tax-returns-by-registration', 'israel-vat-report', 'israel-advance-tax', 'israel-self-employment-ni',
    'form-856', 'israeli-document-types', 'il-annual-party-summary', 'il-month-journey', 'il-allocation-numbers', 'us-filing-calendar',
    'us-nexus-watch', 'us-1099-preview', 'vendor-1099-readiness', 'us-quarter-journey', 'sales-tax-holidays', 'sales-tax-by-place',
    'use-tax-review', 'purchases-from-abroad', 'vendor-withholding', 'customer-tax-certificates', 'vendor-tax-records',
    'registration-threshold-watch', 'entity-filings', 'tax-code-suggestions', 'rule-pack-coverage', 'rule-outcomes', 'golden-tax-fixtures',
  ]);
  assert.deepEqual([...new Set(Object.values(TAX_CAPABILITY_TABLE))], ['calculation']);
  assert.equal(taxCapabilityFor('form-856'), 'calculation');
  assert.equal(taxCapabilityFor('not-a-screen'), 'calculation');
  assert.equal(taxCapabilityCopy('taxes'), TAX_CAPABILITY_COPY.calculation);
  assert.equal(taxCapabilityCsvValue('taxes'), 'Calculation only');
  assert.equal(taxCapabilityCsvValue('taxes', 'en'), 'Calculation only');
  assert.equal(taxCapabilityCsvValue('taxes', 'he'), 'חישוב בלבד');
});

test('D-36 intl: declared and verified facts, the directly kept fact speaking for the profile\'s', () => {
  const verified = { kind: 'registration' as const, ref: 'R', verifiedBy: 'ana', verifiedAt: '2026-01-02' };
  const profiles = {
    // books: country IL, city Haifa, accounting method, one registration → 4 profile facts
    books: { place: { country: 'IL', city: 'Haifa' }, basis: 'cash' as const, registrations: [{ kind: 'vat' as const, number: '514000111', place: { country: 'IL' } }] },
    labels: { 'entity:us': { place: { country: 'US', state: 'TX' } } },
  };
  // without kept facts: 4 + 2 declared
  assert.deepEqual(summarizeProfileFacts(profiles), { totalFacts: 6, declaredCount: 6, verifiedCount: 0, hasUnverified: true });
  const direct: FactSources = {
    // the kept IL country (verified) speaks for the profile's IL; the kept registration with another value does not
    books: [{ attribute: 'country', value: 'IL', evidence: verified }, { attribute: 'registration', value: 'vat:IL:1', evidence: { kind: 'registration' } }],
    labels: {
      // a verified fact without a day is still declared; the TX state is spoken for
      'entity:us': [{ attribute: 'state', value: 'TX', evidence: { kind: 'document', verifiedBy: 'ana' } }],
      'entity:eu': [{ attribute: 'country', value: 'DE', evidence: verified }],
    },
  };
  // books: 2 kept (1 verified) + 3 profile (city, method, registration); entity:us: 1 kept + 1 profile (country);
  // entity:eu: 1 kept verified → total 8, verified 2, declared 6
  assert.deepEqual(summarizeProfileFacts(profiles, direct), { totalFacts: 8, declaredCount: 6, verifiedCount: 2, hasUnverified: true });
  assert.deepEqual(summarizeProfileFacts(null, { books: [{ attribute: 'country', value: 'IL', evidence: verified }] }), { totalFacts: 1, declaredCount: 0, verifiedCount: 1, hasUnverified: false });
  assert.deepEqual(summarizeProfileFacts(undefined, null), { totalFacts: 0, declaredCount: 0, verifiedCount: 0, hasUnverified: false });
  assert.deepEqual(summarizeProfileFacts({ labels: { 'entity:x': {} } }), { totalFacts: 0, declaredCount: 0, verifiedCount: 0, hasUnverified: false });
});

test('D-36 intl: the last day of each tax table, and the tables past it', () => {
  assert.deepEqual(TAX_TABLES, {
    'us-federal-payroll': '2026-12-31', 'us-1099-thresholds': '2027-12-31', 'us-mileage': '2026-12-31', 'uk-vat': '2026-12-31', 'il-self-employment-ni': '2026-12-31',
  });
  assert.equal(staleTaxTable('uk-vat', '2026-12-31'), null);
  assert.deepEqual(staleTaxTable('uk-vat', '2027-01-01'), { family: 'uk-vat', lastDay: '2026-12-31' });
  assert.equal(staleTaxTable('uk-vat', '2027-1-1'), null);
  assert.equal(staleTaxTable('uk-vat', 'x2027-01-01'), null);
  assert.equal(staleTaxTable('uk-vat', '2027-01-01x'), null);
  assert.deepEqual(staleTaxTablesOn('2026-12-31'), []);
  assert.deepEqual(staleTaxTable('us-1099-thresholds', '2028-01-01'), { family: 'us-1099-thresholds', lastDay: '2027-12-31' });
  assert.deepEqual(staleTaxTablesOn('2027-01-01').map(s => s.family), ['us-federal-payroll', 'us-mileage', 'uk-vat', 'il-self-employment-ni']);
});
