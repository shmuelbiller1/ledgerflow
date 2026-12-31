/**
 * #1477 Q3: a large messy QuickBooks-style transaction export — synthetic (no real-world file is
 * committed; the Kaggle-style file of the same shape is what this stands in for). The synthetic
 * file is deliberately messy: US-format dates, an ISO/US mix, bad dates, missing dates, quoted
 * memos with commas and line breaks, blank cells and CRLF line endings.
 *
 * Three things are pinned:
 *   - the file parses through the shared reader, so a real export with this shape is readable;
 *   - every row that cannot be posted (bad date, missing date) is refused by migrationPreflight —
 *     no problem is silently skipped — and every refusal names the row's position in the parsed
 *     data (the same numbering the wizard itself uses);
 *   - the file is genuinely large: more than MAX_IMPORT_ROWS data rows, so it would import in
 *     chunks on the list paths.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsvChecked } from '../lib/csv';
import { migrationPreflight } from '../lib/migrationImport';
import { MAX_IMPORT_ROWS } from '../lib/recordImport';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readMigrationTable } from '../areas/accounting/domain/migrationFile';
import QBOMigrationWizard from '../components/migration/QBOMigrationWizard';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';

const raw = readFileSync(new URL('./fixtures/quickbooks/transactions-messy.csv', import.meta.url), 'utf8');
const FileCtor = window.File as unknown as typeof File;

/** The wizard's date conversion, copied faithfully from its parse (E-85's quick-and-dirty path). */
const toISO = (rawDate: unknown): string => {
  const s = String(rawDate ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) {
    const parts = s.split('/');
    const m = parts[0].padStart(2, '0');
    const d = parts[1].padStart(2, '0');
    let y = parts[2];
    if (y.length === 2) y = '20' + y;
    return `${y}-${m}-${d}`;
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return '';
};

/** The raw file rows, normalized the way the wizard normalizes them: ISO dates, cents. */
const extractRows = (): Array<{ date: string; num: string; payee: string; memo: string; account: string; split: string; debitCents: number; creditCents: number; netCents: number; class: string; location: string }> => {
  const json = parseCsvChecked(raw);
  const headerRowIndex = json.findIndex(row => {
    const row0 = row.map(c => String(c).trim().toLowerCase());
    const hasDate = row0.some(c => c.includes('date'));
    const hasAmountOrDebit = row0.some(c => c.includes('amount') || c.includes('debit') || c.includes('total') || c.includes('balance'));
    const hasAccountOrMemo = row0.some(c => c.includes('account') || c.includes('memo') || c.includes('description') || c.includes('name') || c.includes('payee'));
    return hasDate && (hasAmountOrDebit || hasAccountOrMemo);
  });
  assert.ok(headerRowIndex >= 0, 'the header row is found');
  const headers = json[headerRowIndex].map(c => String(c).trim().toLowerCase());
  const findCol = (keywords: string[]) => headers.findIndex(h => keywords.some(k => h.includes(k)));
  const dateIdx = findCol(['date', 'txn date', 'tx_date']);
  const numIdx = findCol(['num', 'no.', 'ref', 'check', 'doc']);
  const memoIdx = findCol(['memo', 'description', 'desc', 'line description']);
  const accountIdx = findCol(['account', 'posting account', 'bank account', 'source']);
  const splitIdx = findCol(['split', 'category', 'expense account', 'offset']);
  const debitIdx = findCol(['debit']);
  const creditIdx = findCol(['credit']);
  const classIdx = findCol(['class']);
  const dataRows: ReturnType<typeof extractRows> = [];
  for (let r = headerRowIndex + 1; r < json.length; r++) {
    const row = json[r];
    if (!row || row.every(c => !c || String(c).trim() === '')) continue;
    const rowDate = toISO(row[dateIdx]);
    const debit = Number(String(row[debitIdx] ?? '').trim()) || 0;
    const credit = Number(String(row[creditIdx] ?? '').trim()) || 0;
    dataRows.push({
      date: rowDate,
      num: String(row[numIdx] ?? '').trim(),
      payee: String(row[memoIdx] ?? '').trim(),
      memo: String(row[memoIdx] ?? ''),
      account: String(row[accountIdx] ?? '').trim() || 'Operating Cash',
      split: String(row[splitIdx] ?? '').trim(),
      class: String(row[classIdx] ?? '').trim(),
      location: '',
      debitCents: Math.round(debit * 100),
      creditCents: Math.round(credit * 100),
      netCents: Math.round((debit - credit) * 100),
    });
  }
  return dataRows;
};

test('the synthetic file is large, messy, and parses through the shared reader', () => {
  assert.ok(raw.includes('\r\n'), 'the file is CRLF like a real QuickBooks export');
  assert.ok(raw.endsWith('\r\n\r\n'), 'the file ends with a trailing blank line');
  assert.ok(raw.includes('"He said ""paid"" today"'), 'quoted cells with doubled quotes');
  assert.ok(raw.includes('"First line\nsecond line"'), 'a memo with an embedded line break');
  assert.ok(/\n01\/\d{2}\/2026,/m.test(raw), 'US-format dates mixed with ISO dates');
  const rows = extractRows();
  assert.ok(rows.length > MAX_IMPORT_ROWS, 'the file is larger than the per-request limit');
  assert.ok(rows.length >= 2_500, 'the file carries at least 2,500 data rows');
});

test('every row that cannot be posted is refused, by its parsed-data row number — bad dates and missing dates', () => {
  const rows = extractRows();
  const problems = migrationPreflight(rows, null, 'test-user');
  const realDate = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const probe = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(probe.getTime()) && probe.toISOString().slice(0, 10) === d;
  };
  // the preflight refuses every such row, per row number, and nothing else
  const badRows = rows.filter(r => !realDate(r.date));
  assert.ok(badRows.length > 0, 'the fixture carries rows with a bad or missing date');
  assert.equal(problems.length, badRows.length, 'every bad row is refused, one message per row');
  // problems are generated in the same order as the bad rows, so problem i names bad row i
  for (let i = 0; i < problems.length; i++) {
    const expectedRow = rows.indexOf(badRows[i]) + 1;
    assert.match(problems[i], new RegExp(`^Row ${expectedRow}:`), `the problem names the same row the preflight refuses`);
    assert.match(problems[i], /is not a date/);
  }
  // the set of refused rows is exactly the bad-row set — no good row is refused
  const refusedNumbers = new Set(problems.map(p => Number(p.match(/^Row (\d+):/)?.[1])));
  const badNumbers = new Set(rows.filter(r => !realDate(r.date)).map(r => rows.indexOf(r) + 1));
  assert.deepEqual([...refusedNumbers].sort((a, b) => a - b), [...badNumbers].sort((a, b) => a - b));
});

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

test('the real wizard names the rows it cannot read, and reads the file once they are out', async () => {
  const role = 'owner';
  setComponentWorkspace(role, 'USD');
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => ({ ...w, currency: 'USD' })) }));
  useLedgerStore.setState({ accounts: [{ id: 'acc-checking', workspaceId: 'component-workspace', name: 'Operating Cash', code: '1010', type: 'asset' }], transactions: [], dimensionNodes: [] } as never);
  render(<QBOMigrationWizard isOpen onClose={() => {}} labelsIo={{ readSaved: async () => ({ axes: [], nodes: [] }), writes: { saveAxes: async () => {}, saveNodes: async () => {} } }} />);
  const choose = (text: string) => act(async () => {
    fireEvent.change(screen.getByLabelText('Upload QuickBooks export'), { target: { files: [new FileCtor([text], 'transactions-messy.csv', { type: 'text/csv' })] } });
  });
  // a broken date, no date, no account, a debit and a credit in one row: 1,450 rows, none of them filled in by a guess
  const table = parseCsvChecked(raw), refused = readMigrationTable(table, 'USD').problems;
  assert.equal(refused.length, 1450);
  await choose(raw);
  const alert = await screen.findByRole('alert', {}, { timeout: 30_000 });
  assert.match(alert.textContent ?? '', new RegExp(`Row ${refused[0].row}\\b.*And 1445 more`));
  assert.equal(screen.queryByText(/Total Rows/), null);
  const bad = new Set(refused.map(problem => problem.row));
  await choose(table.filter((_, i) => !bad.has(i + 1)).map(row => row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\n'));
  await waitFor(() => assert.ok(screen.queryByText(/Total Rows/), 'the file was parsed'), { timeout: 30_000 });
  const countLine = screen.getByText(/Total Rows/).textContent ?? '';
  assert.match(countLine, /1050/, 'the parsed row count is on the screen');
});
