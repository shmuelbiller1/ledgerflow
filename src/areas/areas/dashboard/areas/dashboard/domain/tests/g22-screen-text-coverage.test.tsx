import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { compactScreenTextReport, isReaderText, scanSource } from '../../scripts/screen-text-coverage';
import {
  isCompactScreenTextReport,
  screenCoverageFindings,
  screenCoverageRows,
  type CompactScreenTextReport,
} from '../lib/i18n/screenTextCoverage';
import AccessibilityAndLanguagePanel from '../components/support/AccessibilityAndLanguagePanel';
import { useUIStore } from '../stores/useUIStore';

/** G-22 (10 Dec 2026): whole-screen coverage — the English each screen still writes into its code. */
describe('G-22: the scanner', () => {
  test('reader text is words, not class names, ids, paths or symbols', () => {
    for (const text of ['Save', 'Journal Entries', 'Open audit trail', 'No outliers among the {…} entries scanned.']) assert.equal(isReaderText(text), true, text);
    for (const text of ['', '   ', '—', '%', '0x', 'sales.title', '/api/x', 'https://x.test', '12.50', 'שמירה']) assert.equal(isReaderText(text), false, JSON.stringify(text));
  });

  test('finds text between tags, in visible attributes and as plain children; skips table calls and Hebrew pairs', () => {
    const source = `
      export function X({ language, busy, t }) {
        return <div className="p-4" data-testid="x">
          <h1>Journal Entries</h1>
          <input placeholder="Search history..." aria-label={t('k', 'From the table')} />
          <button title="Close">{busy ? 'Saving…' : 'Save'}</button>
          <p>{language === 'he' ? 'שמירה' : 'Save draft'}</p>
          <p>{t('other', 'Also from the table')}</p>
          <span>{\`\${3} selected\`}</span>
        </div>;
      }`;
    const result = scanSource('X.tsx', source);
    assert.deepEqual(result.untranslated.map(f => f.text), ['Journal Entries', 'Search history...', 'Close', 'Saving…', 'Save', '{…} selected']);
    assert.equal(result.inline, 1, 'the English side of the he/en choice is translated where it is written');
    assert.equal(result.untranslated[0].line, 4);
  });

  test('the ten G-6 screens have no English left in their own files', () => {
    const report = compactScreenTextReport(path.resolve(import.meta.dirname, '../..'));
    assert.ok(isCompactScreenTextReport(report));
    const rows = new Map(screenCoverageRows(report).map(row => [row.screenId, row]));
    assert.ok(rows.size > 200, `${rows.size} screens`);
    for (const id of ['dashboard', 'budgets', 'forecaster', 'audit', 'audit-trail', 'data-health', 'settings', 'help', 'support']) {
      assert.equal(rows.get(id)?.inEntry, 0, `${id}: ${rows.get(id)?.inEntry} strings in its own file`);
    }
    assert.equal(rows.get('forecaster')?.untranslated, 0);
    const toolbar = report.files.indexOf('src/components/ledger/TransactionGridToolbar.tsx');
    assert.ok(toolbar >= 0);
    assert.deepEqual(report.findings[toolbar], []);
  });
});

const REPORT: CompactScreenTextReport = {
  version: 1,
  files: ['src/components/A.tsx', 'src/components/Shared.tsx', 'src/components/B.tsx'],
  findings: [[[3, 'Alpha title']], [[9, 'Shared close'], [12, 'Shared save']], []],
  screens: [
    { screenId: 'b-screen', entry: 'src/components/B.tsx', files: [2], inline: 4 },
    { screenId: 'a-screen', entry: 'src/components/A.tsx', files: [1, 0], inline: 0 },
    { screenId: 'c-screen', entry: 'src/components/Shared.tsx', files: [1], inline: 1 },
  ],
};

describe('G-22: the report arithmetic', () => {
  test('rows count each screen\'s strings, its own file apart, the most first', () => {
    assert.deepEqual(screenCoverageRows(REPORT), [
      { screenId: 'a-screen', entry: 'src/components/A.tsx', filesWithText: 2, untranslated: 3, inEntry: 1, inline: 0 },
      { screenId: 'c-screen', entry: 'src/components/Shared.tsx', filesWithText: 1, untranslated: 2, inEntry: 2, inline: 1 },
      { screenId: 'b-screen', entry: 'src/components/B.tsx', filesWithText: 0, untranslated: 0, inEntry: 0, inline: 4 },
    ]);
  });

  test('a screen\'s strings list its own file first', () => {
    assert.deepEqual(screenCoverageFindings(REPORT, 'a-screen').map(f => `${f.file}:${f.line}`), ['src/components/A.tsx:3', 'src/components/Shared.tsx:9', 'src/components/Shared.tsx:12']);
    assert.deepEqual(screenCoverageFindings(REPORT, 'nope'), []);
  });

  test('a file of another shape is refused', () => {
    assert.equal(isCompactScreenTextReport(REPORT), true);
    assert.equal(isCompactScreenTextReport({ ...REPORT, version: 2 }), false);
    assert.equal(isCompactScreenTextReport({ ...REPORT, findings: [] }), false);
    assert.equal(isCompactScreenTextReport(null), false);
  });
});

describe('G-22: Help → Accessibility & language', () => {
  beforeEach(() => { useUIStore.getState().setLanguage('en'); });
  afterEach(() => cleanup());

  test('loads only when asked, then lists screens and opens one screen\'s strings', async () => {
    let calls = 0;
    render(<AccessibilityAndLanguagePanel loadCoverage={async () => { calls += 1; return REPORT; }} />);
    assert.ok(screen.getByText(/only strings registered in the screen catalogue/i), 'the catalogue check is still there');
    assert.equal(calls, 0, 'nothing is fetched when Help opens');
    const section = screen.getByTestId('screen-text-coverage');
    fireEvent.click(within(section).getByRole('button', { name: 'Check every screen' }));
    await within(section).findByText(/3 screens: 1 have no English left in their code; 5 strings in all/);
    assert.equal(calls, 1);
    assert.ok(within(section).getByRole('table', { name: 'English still in the code, by screen' }));
    assert.equal(within(section).queryByText('Alpha title'), null);
    fireEvent.click(within(section).getByRole('button', { name: 'Show the strings of a-screen' }));
    const list = within(section).getByRole('list', { name: 'Strings of a-screen' });
    assert.deepEqual(within(list).getAllByRole('listitem').map(li => li.textContent), ['src/components/A.tsx:3 Alpha title', 'src/components/Shared.tsx:9 Shared close', 'src/components/Shared.tsx:12 Shared save']);
    assert.equal(within(section).queryByRole('button', { name: 'Show the strings of b-screen' }), null, 'a clean screen has nothing to open');
  });

  test('says so when the list is missing, instead of showing an empty table', async () => {
    render(<AccessibilityAndLanguagePanel loadCoverage={async () => { throw new Error('404'); }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check every screen' }));
    await waitFor(() => assert.ok(screen.getByRole('alert')));
    assert.match(screen.getByRole('alert').textContent ?? '', /not available in this build/);
    assert.equal(screen.queryByRole('table', { name: /English still in the code/ }), null);
  });

  test('in Hebrew', async () => {
    useUIStore.getState().setLanguage('he');
    render(<AccessibilityAndLanguagePanel loadCoverage={async () => REPORT} />);
    fireEvent.click(screen.getByRole('button', { name: 'בדיקת כל המסכים' }));
    await screen.findByText(/3 מסכים: ב־1 לא נשארה אנגלית בקוד/);
    assert.ok(screen.getByRole('table', { name: 'אנגלית שעדיין בקוד, לפי מסך' }));
  });
});
