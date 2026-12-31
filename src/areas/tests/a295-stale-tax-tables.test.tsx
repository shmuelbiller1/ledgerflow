/**
 * A-295: a dated tax table asked for a date past its last row says "these tax tables need updating" on the screen and
 * in the assistant, instead of reusing the last row. The 2027 1099 rows (IRS Rev. Proc.
 * 2026-35) and the 2027 payroll tables (IRS Pub 15 and 15-T) cover through 2027-12-31; the other families still end in 2026.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { lastCoveredDay, taxTableLastDay } from './helpers/taxTableCoverage';
import { staleTaxTable, staleTaxTablesOn, TAX_TABLES, type TaxTableFamily } from '../areas/tax/domain/tax/taxTableLastDays';
import { assistantFacts } from '../server/services/assistantFacts';
import MileageRatesReportView from '../components/reporting/MileageRatesReportView';
import IlSelfEmploymentNiReportView from '../components/reporting/IlSelfEmploymentNiReportView';
import { Vendor1099ReadinessPanel } from '../components/reporting/Vendor1099ReadinessReportView';
import { useUIStore } from '../stores/useUIStore';

const FAMILIES: TaxTableFamily[] = ['us-federal-payroll', 'us-1099-thresholds', 'us-mileage', 'uk-vat', 'il-self-employment-ni'];

/** The families whose 2027 figures are published and in the tables. */
const THROUGH_2027: readonly TaxTableFamily[] = ['us-federal-payroll', 'us-1099-thresholds'];

test('the family list is complete', () => assert.deepEqual(Object.keys(TAX_TABLES), FAMILIES));

afterEach(() => { cleanup(); useUIStore.setState({ language: 'en' }); });

describe('A-295: how far each table reaches', () => {
  test('each family is covered through its verified last day and not a day after', () => {
    for (const family of FAMILIES) {
      const last = THROUGH_2027.includes(family) ? '2027-12-31' : '2026-12-31';
      const next = THROUGH_2027.includes(family) ? '2028-01-01' : '2027-01-01';
      assert.equal(taxTableLastDay(family), last, family);
      assert.equal(TAX_TABLES[family], taxTableLastDay(family), `${family}: the list the server reads agrees with the rows`);
      assert.equal(staleTaxTable(family, last), null, `${family} covers its last day`);
      assert.deepEqual(staleTaxTable(family, next)?.lastDay, last, `${family} is past its last row the next day`);
    }
    assert.deepEqual(staleTaxTablesOn('2026-07-01'), []);
    assert.deepEqual(staleTaxTablesOn('2027-01-10').map(s => s.family), FAMILIES.filter(f => !THROUGH_2027.includes(f)));
    assert.equal(staleTaxTable('us-mileage', 'not a date'), null, 'no date, no warning');
  });

  test('an open row counts to the end of the year it was last checked; a closed row to its own end', () => {
    assert.equal(lastCoveredDay([{ validFrom: '2024-01-01', validTo: '2024-06-30' }]), '2024-06-30');
    assert.equal(lastCoveredDay([{ validFrom: '2011-01-04', checked: '2026-10-11' }]), '2026-12-31', 'a rate in force since 2011, checked in 2026');
    assert.equal(lastCoveredDay([{ validFrom: '2026-01-01', source: { retrieved: '2025-12-20' } }]), '2026-12-31', 'checked before it started: its own year');
    assert.equal(lastCoveredDay([{ validFrom: '2025-01-01', validTo: '2025-12-31' }, { validFrom: '2026-01-01' }]), '2026-12-31');
  });
});

describe('A-295: the assistant', () => {
  test('past the tables, the facts for the turn say which need updating; within them, nothing is added', () => {
    const later = assistantFacts({ today: '2027-01-10', currency: 'USD' });
    for (const family of FAMILIES.filter(f => !THROUGH_2027.includes(f))) assert.match(later, new RegExp(`The ${family} tax table needs updating: its rows end 2026-12-31`));
    assert.doesNotMatch(later, /The us-1099-thresholds tax table needs updating/);
    assert.match(assistantFacts({ today: '2028-01-01', currency: 'USD' }), /The us-1099-thresholds tax table needs updating: its rows end 2027-12-31/);
    assert.match(later, /never use its last row as current/);
    assert.doesNotMatch(assistantFacts({ today: '2026-12-03', currency: 'USD' }), /need updating/);
  });
});

describe('A-295: the screens', () => {
  test('mileage: a date past the table shows the warning and no rate, in English and Hebrew', () => {
    render(<MileageRatesReportView />);
    fireEvent.change(screen.getByLabelText('Check date'), { target: { value: '2026-12-31' } });
    assert.equal(screen.queryByTestId('stale-tax-tables'), null, 'the last covered day: no warning');
    assert.match(document.body.textContent || '', /In force on Dec 31, 2026: 76\.0¢/);
    fireEvent.change(screen.getByLabelText('Check date'), { target: { value: '2027-02-01' } });
    assert.match(screen.getByTestId('stale-tax-tables').textContent || '', /These tax tables need updating: the US standard mileage rates have rows up to Dec 31, 2026, and Feb 01, 2027 is after that/);
    assert.match(document.body.textContent || '', /In force on Feb 01, 2027: No row covers that date/);
    cleanup();
    useUIStore.setState({ language: 'he' });
    render(<MileageRatesReportView />);
    fireEvent.change(screen.getByLabelText('תאריך לבדיקה'), { target: { value: '2027-02-01' } });
    assert.match(screen.getByTestId('stale-tax-tables').textContent || '', /יש לעדכן את טבלאות המס: בתעריפי הנסועה הסטנדרטיים של ארה״ב יש שורות עד Dec 31, 2026/);
  });

  test('Israel self-employed NI: past 2026 the open row is not reused — the warning, and no advance or settlement', () => {
    render(<IlSelfEmploymentNiReportView />);
    fireEvent.change(screen.getByLabelText('Check date'), { target: { value: '2027-01-15' } });
    assert.match(screen.getByTestId('stale-tax-tables').textContent || '', /Israel self-employed National Insurance rates have rows up to Dec 31, 2026/);
    assert.equal(document.body.querySelector('[data-figure="Advance, a month"]'), null);
    assert.equal(document.body.querySelector('[data-figure="Settlement, a quarter"]'), null);
    fireEvent.change(screen.getByLabelText('Check date'), { target: { value: '2026-12-31' } });
    assert.equal(screen.queryByTestId('stale-tax-tables'), null);
    assert.ok(document.body.querySelector('[data-figure="Advance, a month"]'), 'the last covered day still shows its figures');
  });

  test('1099 readiness: a year past the thresholds says the tables need updating (before, the screen threw)', () => {
    render(<Vendor1099ReadinessPanel report={null} currency="USD" taxYearText="2028" onTaxYearChange={() => undefined} />);
    assert.match(screen.getByTestId('stale-tax-tables').textContent || '', /the 1099 reporting thresholds have rows up to Dec 31, 2027, and Jan 01, 2028 is after that/);
    cleanup();
    render(<Vendor1099ReadinessPanel report={null} currency="USD" taxYearText="2027" onTaxYearChange={() => undefined} />);
    assert.equal(screen.queryByTestId('stale-tax-tables'), null);
  });
});
