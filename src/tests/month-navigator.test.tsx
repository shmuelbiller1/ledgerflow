/**
 * #1319 ANY-4: the month a report is on, in books whose time zone is ahead of the person's computer. A clinic group in
 * Tokyo, read from a computer on UTC, saw "October 2026" over a report of 1–30 November; "next" stayed on November.
 */
import './helpers/dom';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MonthNavigator from '../components/ui/MonthNavigator';
import { registerBrowserWorkspacePrefs } from '../lib/workspacePrefs';

afterEach(() => { cleanup(); registerBrowserWorkspacePrefs(null); });

for (const timezone of ['Pacific/Kiritimati', 'Asia/Tokyo', 'UTC', 'America/New_York', 'Pacific/Pago_Pago']) {
  test(`the month is the one written in the date, and the arrows go one month each way (books in ${timezone})`, () => {
    registerBrowserWorkspacePrefs(() => ({ timezone }));
    for (const [date, label, before, after] of [
      ['2026-11-01', 'November 2026', ['2026-10-01', '2026-10-31'], ['2026-12-01', '2026-12-31']],
      ['2026-12-31', 'December 2026', ['2026-11-01', '2026-11-30'], ['2027-01-01', '2027-01-31']],
      ['2028-01-01', 'January 2028', ['2027-12-01', '2027-12-31'], ['2028-02-01', '2028-02-29']],
    ] as const) {
      const asked: string[][] = [];
      render(<MonthNavigator currentDate={date} onMonthChange={({ start, end }) => asked.push([start, end])} />);
      assert.ok(screen.getByText(label), `${date} is in ${label}`);
      fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
      fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
      assert.deepEqual(asked, [before, after]);
      cleanup();
    }
  });
}
