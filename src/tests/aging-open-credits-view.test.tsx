import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import React from 'react';
import ExcelJS from 'exceljs';
import { cleanup, render, screen } from '@testing-library/react';
import { RegisteredReportView } from '../components/reporting/RegisteredReportView';
import { formatRegisteredReportCsv, formatRegisteredReportNote } from '../server/reports/registry';
import { formatRegisteredReportXlsx } from '../server/reports/registry/xlsxWriter';
import type { ReportNote, ReportOutput } from '../server/reports/registry/types';

const note: ReportNote = { kind: 'aging-open-credits', side: 'ar', openCreditsCents: 1_500, netTotalCents: 8_000 };
const output: ReportOutput = {
  reportId: 'ar-aging-summary',
  title: 'Accounts Receivable Aging Summary',
  category: 'receivables',
  scope: { workspaceId: 'ws', baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' },
  generatedAt: '2026-03-31T00:00:00.000Z',
  columns: [
    { id: 'party', header: 'Customer', kind: 'text' },
    { id: 'totalCents', header: 'Total', kind: 'money_cents' },
  ],
  rows: [{ id: 'party:customer', cells: { party: 'Acme', totalCents: 9_500 } }],
  totals: { party: 'Total', totalCents: 9_500 },
  notes: [note],
  emptyMessage: 'No open customer receivables.',
  provenance: { source: 'server', completeness: 'complete' },
};

afterEach(() => cleanup());

describe('SF-13 open-credit consumer contract', () => {
  test('the note is under the total on screen, in CSV, and in XLSX', async () => {
    const sentence = 'Open customer credits of USD 15.00 are not included in this total. Total less open credits: USD 80.00.';
    assert.equal(formatRegisteredReportNote(note, 'en', 'USD'), sentence);
    assert.match(formatRegisteredReportNote(note, 'he', 'USD'), /זיכויי לקוחות/);
    assert.equal(
      formatRegisteredReportNote({ ...note, openCreditsCents: 1_500, netTotalCents: 8_000 }, 'en', 'JPY'),
      'Open customer credits of JPY 1,500 are not included in this total. Total less open credits: JPY 8,000.',
    );
    assert.equal(
      formatRegisteredReportNote({ ...note, openCreditsCents: 1_500, netTotalCents: 8_000 }, 'en', 'KWD'),
      'Open customer credits of KWD 1.500 are not included in this total. Total less open credits: KWD 8.000.',
    );

    render(<RegisteredReportView output={output} locale="en" />);
    assert.ok(screen.getByText(sentence));

    const csv = formatRegisteredReportCsv(output, 'en');
    assert.ok(csv.includes(sentence), csv);
    assert.ok(csv.indexOf('Total') < csv.indexOf(sentence), 'the disclosure follows the total');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(formatRegisteredReportXlsx(output, 'en') as never);
    const sheet = workbook.getWorksheet('Report');
    assert.ok(sheet);
    assert.equal(sheet.getCell('A3').value, 'Total');
    assert.equal(sheet.getCell('A4').value, sentence);
  });
});
