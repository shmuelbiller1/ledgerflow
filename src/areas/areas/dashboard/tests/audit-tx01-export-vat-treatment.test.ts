/**
 * Audit TX-01 (statutory review, 22 Nov 2026, PR #1002), as an acceptance test.
 *
 * Exports of goods from the UK, the EU and Canada are zero-rated taxable supplies (Box 8 / Box 6 with
 * input VAT recoverable), not exempt ones (Box 9). A UK seller's £1,000 export to New York therefore
 * takes the zero-rated code and lands in Box 8. A German seller's sale to a consumer in Paris is not an
 * export at all: it stays taxed at German VAT, with the intra-Community zero rate offered only on its
 * conditions (a verified buyer VAT number and goods sent to France).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveLineTax, taxChoiceFor } from '../areas/tax/domain/tax/resolveLineTax';
import { ukVatRateTable } from '../areas/tax/domain/tax/ukVat';
import { euVatRateTable } from '../areas/tax/domain/tax/euVat';
import { computeTaxReturn, effectiveRate, type TaxCode } from '../areas/tax/domain/taxCodes';

const salesCodes: TaxCode[] = [
  { id: 'std', name: 'Standard 20%', treatment: 'standard', components: [{ name: 'VAT', rate: 20 }] },
  { id: 'zero', name: 'Zero-Rated 0%', treatment: 'zero_rated', components: [] },
  { id: 'exempt', name: 'Exempt', treatment: 'exempt', components: [] },
];
const seller = (country: string) => ({
  name: `${country} seller`, place: { country }, from: ['books'],
  registrations: [{ id: `${country}-vat`, kind: 'vat' as const, place: { country }, number: `${country}123456789`, validFrom: '2020-01-01' }],
});

test('TX-01: a UK export is zero-rated and reported in Box 8, not Box 9', () => {
  const tax = resolveLineTax({ seller: seller('GB'), buyer: { country: 'US', state: 'NY' }, date: '2026-06-15', tables: { GB: ukVatRateTable() } });
  assert.equal(tax.reason, 'export');
  assert.equal(tax.rate, 0);
  assert.equal(tax.treatment, 'zero_rated');
  assert.equal(tax.ordinaryRate, 0.2, 'the UK standard rate applies when the export conditions are not met');
  assert.match(String(tax.conditions), /leave the country/);

  const chosen = taxChoiceFor(tax.rate, salesCodes, c => effectiveRate(c), tax.treatment);
  assert.equal(chosen.taxCodeId, 'zero');
  const ret = computeTaxReturn({
    startDate: '2026-06-01', endDate: '2026-06-30',
    sales: [{ id: 'inv', date: '2026-06-15', status: 'sent', netCents: 100_000, taxCents: 0, taxTreatment: salesCodes.find(c => c.id === chosen.taxCodeId)!.treatment }],
    purchases: [],
  });
  const box = (k: string) => ret.boxes.find(b => b.key === k)?.cents;
  assert.equal(box('8'), 100_000, 'zero-rated sales: £1,000');
  assert.equal(box('9'), 0, 'exempt sales: none');
});

test('TX-01: an EU seller exporting outside the EU is zero-rated too', () => {
  const tax = resolveLineTax({ seller: seller('DE'), buyer: { country: 'US', state: 'NY' }, date: '2026-06-15', tables: { DE: euVatRateTable() } });
  assert.deepEqual([tax.reason, tax.rate, tax.treatment, tax.ordinaryRate], ['export', 0, 'zero_rated', 0.19]);
});

test('TX-01: a German sale to a consumer in Paris is taxed, never an unconditional 0% export', () => {
  const tax = resolveLineTax({ seller: seller('DE'), buyer: { country: 'FR', city: 'Paris' }, date: '2026-06-15', tables: { DE: euVatRateTable() } });
  assert.equal(tax.reason, 'intra-eu');
  assert.equal(tax.rate, 0.19, 'the expected tax is German VAT');
  assert.equal(tax.treatment, 'zero_rated', 'the intra-Community zero rate is offered as a choice');
  assert.match(String(tax.conditions), /VAT number is verified/);
  assert.match(String(tax.conditions), /OSS/);
});

test('TX-01: an Israeli export keeps its zero-rated treatment', () => {
  const tax = resolveLineTax({ seller: seller('IL'), buyer: { country: 'US', state: 'NY' }, date: '2026-06-15' });
  assert.deepEqual([tax.reason, tax.rate, tax.treatment], ['export', 0, 'zero_rated']);
});
