import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MileageRatesReportView from '../components/reporting/MileageRatesReportView';

describe('Mileage rates report', () => {
  beforeEach(() => {});
  afterEach(() => cleanup());
  test('shows dated rows and the rate in force for a date', () => {
    render(<MileageRatesReportView />);
    const text = document.body.textContent || '';
    assert.match(text, /57\.5¢.*2020/);
    assert.match(text, /62\.5¢.*Jul.*2022/);
    assert.match(text, /65\.5¢.*2023/);
    assert.match(text, /70¢.*2025/);
    assert.match(text, /In force on/);
    // table has rows
    assert.ok(screen.getByRole('table'));
    assert.match(text, /IRS standard mileage rates/);
  });
});

describe('Mileage rates report units (MU-01 follow-up)', () => {
  afterEach(() => cleanup());
  test('the rate column reads 72.5¢ and 76¢ for the two halves of 2026, not 725.0¢, and 2027 has no row', () => {
    render(<MileageRatesReportView />);
    const text = document.body.textContent || '';
    assert.match(text, /72\.5¢ per mile/);
    assert.match(text, /76\.0¢ per mile/);
    const rates = screen.getAllByRole('cell').map(cell => cell.textContent || '').filter(cell => /¢ per mile$/.test(cell));
    assert.ok(rates.length > 5);
    assert.deepEqual(rates.filter(rate => !/^\d{1,2}\.\d¢ per mile$/.test(rate)), [], 'no rate is shown ten times too large');
    fireEvent.change(screen.getByLabelText('Check date'), { target: { value: '2027-03-01' } });
    assert.match(document.body.textContent || '', /No row covers that date/);
  });
});
