/**
 * Audit #1002, AR-01 / AR-04 / AR-05 / AR-06 / PY-03: the US mileage rate and 1099 thresholds are
 * dated, published figures (no year rolled forward), the 1099 worksheet leaves out what the payer does
 * not report, and the 1096 count is forms, not box rows.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Us1099PreviewReportView from '../components/reporting/Us1099PreviewReportView';
import Vendor1099ReadinessReportView from '../components/reporting/Vendor1099ReadinessReportView';
import { build1099Preview, threshold1099Cents } from '../areas/tax/domain/tax/us1099Preview';
import { mileageRateOn } from '../areas/tax/domain/tax/usMileageRates';
import { contractorsToReport, necThresholdCents } from '../areas/payroll/domain/payRunPosting';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';

afterEach(() => cleanup());
const setBook = (currency: string) => {
  useAuthStore.setState({
    isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'ws1',
    workspaces: [{ id: 'ws1', uid: 'u1', name: 'Test', currency } as never],
  });
  useDataNeedsStore.setState({ loaded: { vendors: true, payments: true } as never, failed: {} as never, loadedWorkspaceId: 'ws1' } as never);
};
beforeEach(() => setBook('USD'));

test('AR-01: 2026 business mileage is 72.5¢ until June (Notice 2026-10) and 2027 is not guessed', () => {
  assert.equal(mileageRateOn('2026-03-01')?.rateCentsPerMile, 7250);
  assert.equal(mileageRateOn('2026-03-01')?.rateThousandths, 725);
  assert.equal(mileageRateOn('2027-01-02'), undefined);
});

test('AR-05: the ordinary 1099 floor is $600 for 2025, $2,000 for 2026, and $2,100 for 2027; later years remain unknown', () => {
  assert.equal(threshold1099Cents(2025, '1099-NEC', '1a'), 60_000);
  assert.equal(threshold1099Cents(2026, '1099-NEC', '1a'), 200_000);
  assert.equal(threshold1099Cents(2026, '1099-MISC', '2'), 1_000);
  assert.equal(threshold1099Cents(2027, '1099-NEC', '1a'), 210_000);
  assert.throws(() => threshold1099Cents(2028, '1099-NEC', '1a'), /No IRS 1099 threshold is recorded for 2028/);
  assert.throws(() => build1099Preview([{ vendorId: 'v', vendorName: 'V', form: '1099-NEC', box: '1a', paidCents: 300_000 }], 2028), /2028/);
  // only the boxes present need a threshold: a royalty-only 2028 preview still works
  const royalties = build1099Preview([{ vendorId: 'v', vendorName: 'V', form: '1099-MISC', box: '2', paidCents: 5_000 }], 2028);
  assert.equal(royalties.forms.length, 1);
  assert.equal(royalties.forms[0].thresholdCents, 1_000);
  assert.throws(() => build1099Preview([], 2019), /Unsupported 1099 tax year/);
});

test('AR-06: one payee with rent and royalties on 1099-MISC is one form on the 1096', () => {
  const p = build1099Preview([
    { vendorId: 'v1', vendorName: 'Landlord', form: '1099-MISC', box: '1', paidCents: 300_000 },
    { vendorId: 'v1', vendorName: 'Landlord', form: '1099-MISC', box: '2', paidCents: 5_000 },
    { vendorId: 'v2', vendorName: 'Other', form: '1099-MISC', box: '1', paidCents: 250_000 },
  ], 2026);
  assert.equal(p.forms.length, 3, 'three box rows');
  const misc = p.form1096.find(f => f.form === '1099-MISC')!;
  assert.equal(misc.forms, 2, 'two forms: one per payee');
  assert.equal(misc.totalCents, 555_000);
});

test('PY-03: the payroll 1099-NEC list uses the dated threshold ($2,000 in 2026)', () => {
  const c = (employeeId: string, grossCents: number) => ({ employeeId, name: employeeId, contractor: true, grossCents, deductionsCents: 0, withheldCents: 0, employerTaxCents: 0, netCents: grossCents });
  assert.equal(necThresholdCents('2026'), 200_000);
  const list = contractorsToReport([{ date: '2026-03-31', status: 'processed', employees: [c('dev', 150_000), c('kim', 200_000)] }], '2026');
  assert.deepEqual(list.map(r => r.employeeId), ['kim'], '$1,500 is under the 2026 floor; $2,000 is at it');
  assert.equal(necThresholdCents('2027'), 210_000);
  assert.equal(necThresholdCents('2028'), undefined);
  assert.deepEqual(contractorsToReport([{ date: '2028-03-31', status: 'processed', employees: [c('dev', 150_000)] }], '2028').map(r => r.employeeId), ['dev'],
    'a year with no published floor lists every contractor paid, for review');
});

const vendor = { id: 'v1', name: 'Ada', is1099: true } as never;
const pay = (over: Record<string, unknown>) => ({ workspaceId: 'ws1', contactId: 'v1', date: new Date().getFullYear() + '-03-04', amountCents: 250_000, currency: 'USD', direction: 'made', status: 'posted', method: 'check', ...over }) as never;

test('AR-04: the worksheet leaves out card payments and payments with no posted status', () => {
  useLedgerStore.setState({
    vendors: [vendor],
    payments: [pay({ method: 'card', amountCents: 900_000 }), pay({ status: undefined, amountCents: 700_000 }), pay({ amountCents: 10_000 })],
    truncatedCollections: {} as never,
  } as never);
  render(<Us1099PreviewReportView/>);
  const text = document.body.textContent || '';
  assert.match(text, /Unclassified worksheet/);
  assert.match(text, /1099-K/);
  assert.match(text, /0 form\(s\) at or above/, 'only the $100 check counts; the card and status-less payments are left out');
});

test('AR-04: a non-USD book is flagged and none of its payments are compared with US-dollar thresholds', () => {
  setBook('EUR');
  useLedgerStore.setState({ vendors: [vendor], payments: [pay({ currency: 'EUR', amountCents: 900_000 })], truncatedCollections: {} as never } as never);
  render(<Us1099PreviewReportView/>);
  assert.match(screen.getByRole('alert').textContent || '', /kept in EUR.*US-dollar amounts/);
  assert.match(document.body.textContent || '', /0 form\(s\) at or above/);
});

test('TY1: sourced 2027 threshold flows into preview and payroll, while 2028 stays unavailable', () => {
  const preview = build1099Preview([
    { vendorId: 'below', vendorName: 'Below', form: '1099-NEC', box: '1a', paidCents: 209_999 },
    { vendorId: 'at', vendorName: 'At', form: '1099-NEC', box: '1a', paidCents: 210_000 },
    { vendorId: 'rent', vendorName: 'Rent', form: '1099-MISC', box: '1', paidCents: 210_000 },
    { vendorId: 'royalty', vendorName: 'Royalty', form: '1099-MISC', box: '2', paidCents: 1_000 },
    { vendorId: 'attorney', vendorName: 'Gross proceeds', form: '1099-MISC', box: '10', paidCents: 60_000 },
  ], 2027);
  assert.deepEqual(preview.forms.map(row => row.vendorId).sort(), ['at', 'attorney', 'rent', 'royalty']);
  const c = (employeeId: string, grossCents: number) => ({ employeeId, name: employeeId, contractor: true, grossCents, deductionsCents: 0, withheldCents: 0, employerTaxCents: 0, netCents: grossCents });
  assert.deepEqual(contractorsToReport([{ date: '2027-12-31', status: 'processed', employees: [c('below', 209_999), c('at', 210_000)] }], '2027').map(row => row.employeeId), ['at']);
  assert.throws(() => build1099Preview([{ vendorId: 'at', vendorName: 'At', form: '1099-NEC', box: '1a', paidCents: 210_000 }], 2028), /No IRS 1099 threshold is recorded for 2028/);
});

test('TY1: the production readiness screen accepts sourced 2027 and pauses 2028', () => {
  useLedgerStore.setState({ vendors: [vendor], payments: [pay({ date: '2027-03-04', amountCents: 210_000 })], truncatedCollections: {} as never } as never);
  render(<Vendor1099ReadinessReportView />);
  fireEvent.change(screen.getByLabelText('Tax year'), { target: { value: '2027' } });
  assert.equal(screen.queryByTestId('stale-tax-tables'), null);
  assert.match(document.body.textContent || '', /Threshold for 2027:.*2,100/);
  fireEvent.change(screen.getByLabelText('Tax year'), { target: { value: '2028' } });
  assert.match(screen.getByTestId('stale-tax-tables').textContent || '', /Dec 31, 2027.*Jan 01, 2028/);
  assert.doesNotMatch(document.body.textContent || '', /Threshold for 2028:/);
});
