import test from 'node:test';
import assert from 'node:assert/strict';
import { companyScopeFor, visibleDeals, worldAxisId } from '../areas/crm/domain/companyScope';
import { forecastRows, statedRate } from '../areas/crm/domain/forecast';
import { labelsProblem, leadDuplicateWarnings, normalizeDigits, normalizeEmail, stagesProblem } from '../areas/crm/domain/rules';
import { paidInList, paidReading } from '../areas/crm/ui/crmUi';
import type { Deal } from '../areas/crm/model';

const deal = (fields: Partial<Deal>): Deal => ({
  id: 'd', uid: 'u1', workspaceId: 'ws1', title: 'Deal', expectedAmountCents: 10000, currency: 'USD',
  expectedCloseDate: '2027-01-15', stage: 'new', ownerUid: 'u1', labels: {}, createdBy: 'u1',
  createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', ...fields,
});

test('forecast: expected rows per month, stage and currency, open deals only, company scope first', () => {
  const workspace = { dimensions: [{ id: 'world', isWorld: true }], assistantWorldScope: 'north' };
  const scope = companyScopeFor(workspace, 'assistant');
  assert.deepEqual(scope, { dimensionId: 'world', value: 'north' });
  assert.equal(companyScopeFor(workspace, 'person'), null, 'people see all companies today');
  const deals = [
    deal({ id: 'a', stage: 'new', expectedCloseDate: '2027-01-10', expectedAmountCents: 150000, currency: 'USD', labels: { world: 'north' } }),
    deal({ id: 'b', stage: 'new', expectedCloseDate: '2027-01-20', expectedAmountCents: 50000, currency: 'USD', labels: { world: 'north' } }),
    deal({ id: 'c', stage: 'proposal', expectedCloseDate: '2027-02-05', expectedAmountCents: 500000, currency: 'JPY', labels: { world: 'north' } }),
    deal({ id: 'd', stage: 'new', expectedCloseDate: '2027-01-15', expectedAmountCents: 999999, currency: 'USD', labels: { world: 'south' } }),
    deal({ id: 'e', stage: 'new', expectedCloseDate: '2027-01-15', expectedAmountCents: 100, currency: 'USD', labels: {} }),
    deal({ id: 'won', stage: 'won', expectedCloseDate: '2027-01-15', labels: { world: 'south' } }),
    deal({ id: 'lost', stage: 'lost', expectedCloseDate: '2027-01-15', labels: { world: 'south' } }),
    deal({ id: 'out', stage: 'new', expectedCloseDate: '2027-06-15', labels: { world: 'south' } }),
  ];
  const rows = forecastRows({ deals, stages: [{ id: 'new' }, { id: 'proposal' }], scope, months: { from: '2027-01', to: '2027-03' } });
  assert.deepEqual(rows.map(row => [row.month, row.stageId, row.currency, row.count, row.expectedCents, row.kind]), [
    ['2027-01', 'new', 'USD', 2, 200000, 'expected'],
    ['2027-02', 'proposal', 'JPY', 1, 500000, 'expected'],
  ]);
  assert.equal(visibleDeals(deals, scope).length, 3);
  assert.equal(visibleDeals(deals, null).length, 8);
});

test('forecast: conversion only with a stated rate; USD, JPY and KWD keep their own minor units', () => {
  const rows = forecastRows({
    deals: [
      deal({ id: 'j', currency: 'JPY', expectedAmountCents: 150000, expectedCloseDate: '2027-01-10' }),
      deal({ id: 'k', currency: 'KWD', expectedAmountCents: 12500, expectedCloseDate: '2027-01-11', stage: 'qualified' }),
      deal({ id: 'u', currency: 'USD', expectedAmountCents: 10050, expectedCloseDate: '2027-01-12', stage: 'proposal' }),
    ],
    stages: [{ id: 'new' }, { id: 'qualified' }, { id: 'proposal' }], scope: null,
    months: { from: '2027-01', to: '2027-01' },
    conversion: { targetCurrency: 'USD', rates: [{ from: 'JPY', to: 'USD', rate: 0.0067 }, { from: 'KWD', to: 'USD', rate: 3.25 }] },
  });
  const byCurrency = new Map(rows.map(row => [row.currency, row]));
  assert.equal(byCurrency.get('JPY')?.converted?.amountCents, 100500, '150000 yen × 0.67 = 100500 cents');
  assert.equal(byCurrency.get('KWD')?.converted?.amountCents, 4063, '12500 fils × 0.325 = 4062.5 → 4063 half away from zero');
  assert.equal(byCurrency.get('USD')?.converted?.amountCents, 10050, 'same currency uses rate 1');
  assert.equal(byCurrency.get('USD')?.converted?.rate, 1);
  const missing = forecastRows({
    deals: [deal({ id: 'j', currency: 'JPY', expectedAmountCents: 1 })], stages: [{ id: 'new' }], scope: null,
    months: { from: '2027-01', to: '2027-01' }, conversion: { targetCurrency: 'EUR', rates: [] },
  });
  assert.equal(missing[0].missingRate, true);
  assert.equal(missing[0].converted, undefined);
  assert.equal(missing[0].currency, 'JPY');
  assert.equal(statedRate('JPY', 'USD', [{ from: 'JPY', to: 'USD', rate: 0 }]), undefined, 'non-positive rate is not a rate');
  const tiny = forecastRows({
    deals: [deal({ id: 'j', currency: 'JPY', expectedAmountCents: 1 })], stages: [{ id: 'new' }], scope: null,
    months: { from: '2027-01', to: '2027-01' }, conversion: { targetCurrency: 'USD', rates: [{ from: 'JPY', to: 'USD', rate: 0.005 }] },
  });
  assert.equal(tiny[0].converted?.amountCents, 1, '0.5 cent rounds half away from zero to 1');
});

test('forecast: a deal without an expected close date stays in no-date, and out-of-range months drop it', () => {
  const deals = [deal({ id: 'x', expectedCloseDate: '' })];
  const all = forecastRows({ deals, stages: [{ id: 'new' }], scope: null, months: { from: '', to: '' } });
  assert.equal(all[0].month, 'no-date');
  const ranged = forecastRows({ deals, stages: [{ id: 'new' }], scope: null, months: { from: '2027-01', to: '2027-03' } });
  assert.equal(ranged.length, 0);
});

test('company scope: world axis is the first axis marked isWorld; no scope hides nothing; a missing label fails closed', () => {
  assert.equal(worldAxisId({ dimensions: [{ id: 'dept' }, { id: 'entity', isWorld: true }] }), 'entity');
  assert.equal(worldAxisId({ dimensions: [{ id: 'dept' }] }), null);
  assert.equal(visibleDeals([deal({ labels: {} })], { dimensionId: 'entity', value: 'e1' }).length, 0);
  assert.equal(visibleDeals([deal({ labels: { entity: 'e1' } })], { dimensionId: 'entity', value: 'e1' }).length, 1);
});

test('lead duplicate warning: normalized email, phone digits and tax digits; never blocks', () => {
  assert.equal(normalizeEmail('  Dana@Example.TEST '), 'dana@example.test');
  assert.equal(normalizeDigits('+972 (54) 123-4567'), '972541234567');
  const warnings = leadDuplicateWarnings(
    { email: 'DANA@example.test', phone: '054-1234567', taxNumber: '51-234-5678' },
    [{ id: 'lead_1', name: 'Dana', email: 'dana@example.test ', phone: '0541234567' }],
    [{ id: 'cust_1', name: 'Old Dana', taxNumber: '512345678' }],
  );
  assert.deepEqual(warnings.map(w => [w.type, w.id, w.matchedOn]), [
    ['lead', 'lead_1', 'email'], ['lead', 'lead_1', 'phone'], ['customer', 'cust_1', 'taxNumber'],
  ]);
  assert.equal(leadDuplicateWarnings({ email: 'dana@example.test' }, [{ id: 'lead_1', email: 'dana@example.test' }], [], 'lead_1').length, 0, 'the lead itself is not a duplicate');
});

test('stage list rules: reserved names, duplicate ids or names, invalid ids and more than 12 are refused', () => {
  assert.equal(stagesProblem([{ id: 'new' }, { id: 'qualified' }]), null);
  assert.match(String(stagesProblem([])), /at least one/);
  assert.match(String(stagesProblem([{ id: 'won' }])), /Won and lost/);
  assert.match(String(stagesProblem([{ id: 'a', name: 'Lost' }])), /Won and lost/);
  assert.match(String(stagesProblem([{ id: 'a' }, { id: 'a' }])), /twice/);
  assert.match(String(stagesProblem([{ id: 'a', name: 'Same' }, { id: 'b', name: 'same' }])), /twice/);
  assert.match(String(stagesProblem([{ id: 'Bad Id' }])), /lowercase/);
  assert.match(String(stagesProblem(Array.from({ length: 13 }, (_, i) => ({ id: `s-${i}` })))), /at most 12/);
});

test('deal labels: axes and active values are checked; a world axis requires exactly one company label', () => {
  const workspace = { dimensions: [{ id: 'world', name: 'Company', isWorld: true }, { id: 'region', name: 'Region' }] };
  const nodes = [
    { id: 'north', dimensionId: 'world', description: 'North', status: 'active' },
    { id: 'old', dimensionId: 'world', description: 'Old', status: 'archived' },
    { id: 'il', dimensionId: 'region', status: 'active' },
  ];
  assert.equal(labelsProblem({ world: 'north' }, workspace, nodes), null);
  assert.match(String(labelsProblem({}, workspace, nodes)), /company label/);
  assert.match(String(labelsProblem({ world: 'old' }, workspace, nodes)), /not an active value/);
  assert.match(String(labelsProblem({ world: 'north', unknown: 'x' }, workspace, nodes)), /not in this workspace/);
  assert.match(String(labelsProblem({ unknown: 'x', world: 'north' }, workspace, nodes)), /not in this workspace/);
  assert.equal(labelsProblem({ region: 'il' }, { dimensions: [{ id: 'region' }] }, nodes), null);
});

test('paid is read from linked invoices only; won is a separate deal stage reading', () => {
  const invoices = [
    { id: 'inv1', currency: 'USD', amountCents: 10000, amountPaidCents: 10000 },
    { id: 'inv2', currency: 'JPY', amountCents: 5000, status: 'sent' },
  ];
  const unpaid = paidReading({ invoiceIds: ['inv1', 'inv2'] }, invoices);
  assert.equal(unpaid.paid, false);
  assert.deepEqual(unpaid.byCurrency.USD, { invoicedCents: 10000, paidCents: 10000 });
  assert.deepEqual(unpaid.byCurrency.JPY, { invoicedCents: 5000, paidCents: 0 });
  assert.equal(paidReading({ invoiceIds: ['inv1'] }, invoices).paid, true);
  assert.equal(paidReading({ invoiceIds: [] }, invoices).paid, false, 'no invoice means not paid');
});

test('paid excludes voided, cancelled and deleted invoices; paidSummary uses the same open/paid helpers', async () => {
  const { paidSummary, isLivePaidInvoice } = await import('../areas/crm/domain/paid');
  const invoices = [
    { id: 'paid', currency: 'USD', amountCents: 250000, amountPaidCents: 250000, status: 'paid' },
    { id: 'void', currency: 'USD', amountCents: 250000, amountPaidCents: 250000, status: 'void' },
    { id: 'deleted', currency: 'USD', amountCents: 1000, amountPaidCents: 1000, status: 'open', deletedAt: '2026-12-28T00:00:00.000Z' },
    { id: 'draft', currency: 'USD', amountCents: 1000, amountPaidCents: 0, status: 'draft' },
    { id: 'open', currency: 'USD', amountCents: 500, amountPaidCents: 200, status: 'open' },
  ];
  const reading = paidReading({ invoiceIds: ['paid', 'void', 'deleted', 'open'] }, invoices);
  assert.deepEqual(reading.byCurrency, { USD: { invoicedCents: 250500, paidCents: 250200 } });
  assert.equal(reading.paid, false, 'a void invoice neither pays nor invoices the deal');
  assert.equal(paidReading({ invoiceIds: ['paid', 'void'] }, invoices).paid, true, 'void is ignored, the paid one counts');
  const summary = paidSummary(invoices.filter(invoice => invoice.id !== 'draft'));
  assert.equal(summary.invoices.some(invoice => invoice.id === 'void'), false);
  assert.equal(summary.invoices.some(invoice => invoice.id === 'deleted'), false);
  assert.equal(summary.paidCents, 250200);
  assert.equal(isLivePaidInvoice({ id: 'cancelled', status: 'cancelled' }), false);
});

test('paid reads invoices made from the deal estimates even when the deal does not link them yet', () => {
  const paidInvoice = { id: 'from-estimate', currency: 'USD', amountCents: 10000, amountPaidCents: 10000, status: 'paid', metadata: { convertedFromEstimateId: 'est-1' } };
  const otherInvoice = { id: 'other', currency: 'USD', amountCents: 10000, amountPaidCents: 10000, status: 'paid', metadata: { convertedFromEstimateId: 'est-2' } };
  const reading = paidReading({ invoiceIds: [], estimateIds: ['est-1'] }, [paidInvoice, otherInvoice]);
  assert.equal(reading.paid, true);
  assert.deepEqual(reading.byCurrency.USD, { invoicedCents: 10000, paidCents: 10000 });
  const open = { ...paidInvoice, status: 'open', amountPaidCents: 0 };
  assert.equal(paidReading({ invoiceIds: [], estimateIds: ['est-1'] }, [open]).paid, false);
});

test('a deal is not paid while an order is billed in part or an invoice is still a draft', () => {
  const part = { id: 'p1', currency: 'JPY', amountCents: 300, amountPaidCents: 300, status: 'paid', metadata: { convertedFromEstimateId: 'e1' } };
  const linked = { invoiceIds: ['p1'], estimateIds: ['e1'] };
  assert.equal(paidReading(linked, [part], [{ id: 'e1', status: 'accepted' }]).paid, false, '70% is still to bill');
  assert.equal(paidReading(linked, [part], [{ id: 'e1', status: 'converted' }]).paid, true);
  const rest = { ...part, id: 'p2', amountCents: 700, amountPaidCents: 0, status: 'draft' };
  assert.equal(paidReading(linked, [part, rest], [{ id: 'e1', status: 'converted' }]).paid, false, 'the rest waits as a draft');
  assert.equal(paidReading(linked, [part, { ...rest, status: 'void' }], [{ id: 'e1', status: 'converted' }]).paid, true, 'a voided one does not wait');
});

test('the deal form follows a deal that changes while somebody types, and never writes over a newer change unseen', async () => {
  const { changedFields, dealFormOf, followDeal } = await import('../areas/crm/ui/dealFormState');
  const { changedSinceOpened } = await import('../server/services/documentChangedMeanwhile');
  const start = deal({ labels: { place: 'a' } });
  assert.deepEqual(changedFields(dealFormOf(start), start), [], 'a form just opened has nothing to save');
  assert.deepEqual(changedFields({ ...dealFormOf(start), labels: { place: 'b' } }, start), ['labels'], 'another label is a change too');
  const typing = { ...dealFormOf(start), stage: 'won', amountCents: 12000 };
  const later = deal({ labels: { place: 'a' }, customerId: 'c1', updatedAt: '2026-12-28T01:00:00.000Z' });
  const after = followDeal(typing, start, later);
  assert.equal(after.form.customerId, 'c1', 'an untouched field shows the new value');
  assert.equal(after.form.stage, 'won');
  assert.equal(after.form.amountCents, 12000, 'what was typed stays');
  const written = { expectedAmountCents: 12000, customerId: 'c1' };
  assert.deepEqual(changedSinceOpened(after.opened as never, later as never, written), [], 'nobody changed the amount: it is saved');
  const colleague = deal({ labels: { place: 'a' }, customerId: 'c1', expectedAmountCents: 15000, updatedAt: '2026-12-28T02:00:00.000Z' });
  const clash = followDeal(after.form, after.opened, colleague);
  assert.deepEqual(changedSinceOpened(clash.opened as never, colleague as never, written), ['expectedAmountCents'], 'a newer amount is not written over');
  assert.deepEqual(followDeal(dealFormOf(later), later, colleague), { form: dealFormOf(colleague), opened: colleague });
});

test('the deal list does not call a deal paid, or not paid, from only a part of the invoices', () => {
  const invoices = [{ id: 'inv1', status: 'paid', currency: 'KWD', amountCents: 1500, amountPaidCents: 1500 }];
  const deal = { invoiceIds: ['inv1', 'inv-not-here'] };
  assert.equal(paidInList(deal, invoices, [], true), 'paidUnknown');
  assert.equal(paidInList({ estimateIds: ['e1'] }, invoices, [], true), 'paidUnknown');
  assert.equal(paidInList({}, invoices, [], true), 'notPaid', 'nothing was made from this deal');
  assert.equal(paidInList({ invoiceIds: ['inv1'] }, invoices, [], false), 'paid');
});
