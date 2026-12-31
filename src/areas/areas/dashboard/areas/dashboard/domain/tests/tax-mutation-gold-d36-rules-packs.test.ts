/**
 * D-36 (rules-packs): the three packs no suite read — Canada's GST/HST/PST rules, the US marketplace channel
 * exclusions and the yearly filings — pinned rule by rule. Rates are the A-24 table's (HST 13% in Ontario replaces
 * the 5% GST; BC's 7% PST adds to it; Quebec's QST is 9.975%).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { canadaVatPack } from '../lib/rules/packs/canadaVatPack';
import { filingPack } from '../lib/rules/packs/filingPack';
import { marketplaceChannelPack, marketplaceRuleId } from '../lib/rules/packs/marketplacePack';
import { usSalesTaxPack } from '../lib/rules/packs/usSalesTaxPack';
import { US_MARKETPLACE_FACILITATORS } from '../areas/tax/domain/tax/usMarketplaceFacilitator';

const CRA = 'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses.html';

test('D-36 rules-packs: Canada, every rule', () => {
  const pack = canadaVatPack();
  assert.deepEqual([pack.id, pack.name, pack.unmapped], ['ca-sales-tax', 'Canada GST / HST / PST / QST', []]);
  // id, name, level, combine, targets, validTo
  assert.deepEqual(pack.rules.map(r => [r.id, r.name, (r.effect as { level: string }).level, r.combine, r.targets, r.validTo]), [
    ...['ab:Alberta', 'bc:British Columbia', 'mb:Manitoba', 'nb:New Brunswick', 'nl:Newfoundland and Labrador', 'ns:Nova Scotia', 'nt:Northwest Territories', 'nu:Nunavut', 'on:Ontario', 'pe:Prince Edward Island', 'qc:Quebec', 'sk:Saskatchewan', 'yt:Yukon']
      .map(p => { const [code, name] = p.split(':'); return [`ca-${code}-gst-2008-01-01`, `${name} GST 5%`, 'country', 'accumulate', undefined, undefined]; }),
    ['ca-on-hst-2010-07-01', 'Ontario HST 13%', 'country', 'override', ['ca-on-gst-2008-01-01'], undefined],
    ['ca-nb-hst-2013-04-01', 'New Brunswick HST 13%', 'country', 'override', ['ca-nb-gst-2008-01-01'], '2016-06-30'],
    ['ca-nb-hst-2016-07-01', 'New Brunswick HST 15%', 'country', 'override', ['ca-nb-gst-2008-01-01'], undefined],
    ['ca-nl-hst-2013-04-01', 'Newfoundland and Labrador HST 13%', 'country', 'override', ['ca-nl-gst-2008-01-01'], '2016-06-30'],
    ['ca-nl-hst-2016-07-01', 'Newfoundland and Labrador HST 15%', 'country', 'override', ['ca-nl-gst-2008-01-01'], undefined],
    ['ca-pe-hst-2013-04-01', 'Prince Edward Island HST 14%', 'country', 'override', ['ca-pe-gst-2008-01-01'], '2016-09-30'],
    ['ca-pe-hst-2016-10-01', 'Prince Edward Island HST 15%', 'country', 'override', ['ca-pe-gst-2008-01-01'], undefined],
    ['ca-ns-hst-2010-07-01', 'Nova Scotia HST 15%', 'country', 'override', ['ca-ns-gst-2008-01-01'], '2025-03-31'],
    ['ca-ns-hst-2025-04-01', 'Nova Scotia HST 14%', 'country', 'override', ['ca-ns-gst-2008-01-01'], undefined],
    ['ca-bc-pst-2013-04-01', 'British Columbia PST 7%', 'state', 'accumulate', undefined, undefined],
    ['ca-mb-rst-2022-01-01', 'Manitoba RST 7%', 'state', 'accumulate', undefined, undefined],
    ['ca-sk-pst-2017-04-01', 'Saskatchewan PST 6%', 'state', 'accumulate', undefined, undefined],
    ['ca-qc-qst-2013-01-01', 'Quebec QST 9.975%', 'state', 'accumulate', undefined, undefined],
  ]);
  const on = pack.rules.find(r => r.id === 'ca-on-hst-2010-07-01');
  assert.deepEqual(on, {
    id: 'ca-on-hst-2010-07-01', name: 'Ontario HST 13%', scope: 'line',
    when: [{ attribute: 'country', op: 'in', values: ['CA'] }, { attribute: 'state', op: 'in', values: ['ON'] }],
    combine: 'override', targets: ['ca-on-gst-2008-01-01'], effect: { kind: 'rate', level: 'country', name: 'HST Ontario', rate: 0.13 },
    validFrom: '2010-07-01', source: { authority: 'Canada Revenue Agency / province', url: CRA, retrieved: '2026-10-11' }, status: 'calculation',
  });
  assert.equal('targets' in pack.rules[0], false);
  assert.equal('validTo' in pack.rules[0], false);
  assert.deepEqual(pack.rules.find(r => r.id === 'ca-qc-qst-2013-01-01')?.effect, { kind: 'rate', level: 'state', name: 'QST Quebec', rate: 0.09975 });
});

test('D-36 rules-packs: marketplace exclusions switch off the state\'s own rate rules', () => {
  const pack = marketplaceChannelPack();
  assert.deepEqual([pack.id, pack.name], ['us-marketplace-facilitator', 'US marketplace facilitator collection (channel rules)']);
  assert.equal(pack.rules.length, US_MARKETPLACE_FACILITATORS.length);
  const tx = pack.rules.find(r => r.id === 'us-marketplace-tx-2026-01-01');
  assert.deepEqual(tx, {
    id: 'us-marketplace-tx-2026-01-01', name: 'Texas: the marketplace collects, not the seller', scope: 'line',
    when: [{ attribute: 'country', op: 'in', values: ['US'] }, { attribute: 'state', op: 'in', values: ['TX'] }, { attribute: 'channel', op: 'in', values: ['marketplace'] }],
    combine: 'exclude', targets: ['us-sales-tx-2000-01-01'],
    effect: { kind: 'marketplace', state: 'TX', stateName: 'Texas', assertedFrom: '2026-01-01', note: US_MARKETPLACE_FACILITATORS.find(r => r.state === 'TX')?.note },
    validFrom: '2026-01-01', source: { authority: 'Texas Department of Revenue', url: 'https://comptroller.texas.gov/', retrieved: '2026-10-12' }, status: 'calculation',
  });
  // every exclusion targets exactly the state rate rules of its own state, and there is one for each
  const stateRules = usSalesTaxPack().rules;
  for (const rule of pack.rules) {
    const state = (rule.effect as { state: string }).state;
    const own = stateRules.filter(r => r.when.some(c => c.attribute === 'state' && (c.values || []).includes(state))).map(r => r.id);
    assert.ok(own.length > 0, state);
    assert.deepEqual(rule.targets, own, state);
    assert.equal(rule.id, `us-marketplace-${state.toLowerCase()}-${rule.validFrom}`);
    assert.equal('validTo' in rule, false);
  }
  assert.deepEqual(pack.unmapped, [
    { row: 'AK (Alaska)', reason: 'no state sales tax: Alaska’s marketplace duty is over local borough taxes, so there is no state rate rule for the channel rule to switch off' },
    ...[['DE', 'Delaware'], ['MT', 'Montana'], ['NH', 'New Hampshire'], ['OR', 'Oregon']].map(([s, n]) => ({ row: `${s} (${n})`, reason: 'no state sales tax, so there is no state rate rule for the channel rule to switch off' })),
  ]);
  assert.equal(marketplaceRuleId('tx', '2026-01-01'), 'us-marketplace-tx-2026-01-01');
  assert.equal(marketplaceRuleId('TX', '2030-12-31'), 'us-marketplace-tx-2026-01-01');
  assert.equal(marketplaceRuleId('TX', '2025-12-31'), undefined);
  assert.equal(marketplaceRuleId('OR', '2026-06-01'), undefined);
});

test('D-36 rules-packs: the yearly filings, every rule', () => {
  const irs = (form: string) => ({ authority: 'Internal Revenue Service', url: `https://www.irs.gov/forms-pubs/about-form-${form}`, retrieved: '2026-10-12' });
  const ita = { authority: 'Israel Tax Authority', url: 'https://www.gov.il/he/departments/israel_tax_authority', retrieved: '2026-10-12' };
  const when = (country: string, attribute: string, values: string[]) => [{ attribute: 'country', op: 'in', values: [country] }, { attribute, op: 'in', values }];
  const rule = (id: string, name: string, w: unknown, effect: Record<string, string>, source: unknown, requiresVerified?: string[]) => ({
    id, name, scope: 'entity-period', when: w, combine: 'accumulate', ...(requiresVerified ? { requiresVerified } : {}), effect: { kind: 'filing', ...effect }, validFrom: '2000-01-01', source, status: 'calculation',
  });
  assert.deepEqual(filingPack(), {
    id: 'filings', name: 'Yearly and periodic filings by entity', unmapped: [],
    rules: [
      rule('us-1120', 'US corporation income tax return', when('US', 'taxTreatment', ['c_corporation']), { form: 'Form 1120', frequency: 'yearly', due: '15th day of the 4th month after the tax year ends' }, irs('1120')),
      rule('us-1120s', 'S corporation income tax return', when('US', 'taxTreatment', ['s_corporation']), { form: 'Form 1120-S', frequency: 'yearly', due: '15th day of the 3rd month after the tax year ends' }, irs('1120-s'), ['taxTreatment']),
      rule('us-1065', 'Partnership return', when('US', 'taxTreatment', ['partnership']), { form: 'Form 1065', frequency: 'yearly', due: '15th day of the 3rd month after the tax year ends' }, irs('1065')),
      rule('us-990', 'Exempt organization return', when('US', 'exemptStatus', ['recognized_exempt']), { form: 'Form 990 (or 990-EZ / 990-N by size)', frequency: 'yearly', due: '15th day of the 5th month after the tax year ends' }, irs('990'), ['exemptStatus']),
      rule('il-1214', 'Israeli company annual return', when('IL', 'taxTreatment', ['il_company']), { form: 'דוח שנתי 1214', frequency: 'yearly', due: 'by 31 May after the tax year (extensions are common)' }, ita),
      rule('il-vat-report', 'Israeli periodic VAT report', when('IL', 'taxTreatment', ['il_company', 'il_osek_murshe']), { form: 'דוח תקופתי למע"מ', frequency: 'bimonthly', due: 'by the 15th of the month after the period (monthly or bimonthly by turnover)' }, ita),
      rule('il-patur-declaration', 'Osek patur yearly turnover declaration', when('IL', 'taxTreatment', ['il_osek_patur']), { form: 'הצהרת עוסק פטור', frequency: 'yearly', due: 'by 31 January after the year' }, ita),
    ],
  });
  assert.equal('requiresVerified' in filingPack().rules[0], false);
});
