import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { checkTranslatedScreen } from './helpers/translationGuard';
import { SCREEN_TEXT_PARTS } from '../lib/i18n/screens';
import { SCREEN_TRANSLATION_TABLE, screenTextPartsFile, withScreenTextParts } from './helpers/allScreenTranslations';
import AccessibilityAndLanguagePanel from '../components/support/AccessibilityAndLanguagePanel';
import { MAIN_SCREEN_TRANSLATIONS } from '../lib/i18n/screenTranslations';
import { partText, screenTextPart } from '../lib/i18n/screenText';
import { byCodeUnit } from '../lib/i18n/screenTextCoverage';
import { FORENSIC_AUDIT_TEXT } from '../lib/i18n/screens/forensicAuditText';
import ForensicAudit from '../components/forensics/ForensicAudit';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeTransaction } from './fixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';

/**
 * G-6 (10 Dec 2026): ten screens read their words from the EN/HE table instead of writing English into the code.
 * The guard reads each file and fails on any reader-visible string that is not a `helper('literal.key',
 * 'Literal English')` call, so a screen cannot slide back. Round 2 added four shared pieces (files, notes, the
 * linked-record page, the drill-down); the chart frame's words went into the shared report table instead.
 */
const components = path.resolve(import.meta.dirname, '../components');
const SCREENS = [
  ['Dashboard.tsx', 'overview', 'dashText'],
  ['ledger/TransactionGridToolbar.tsx', 'transactions', 'journalText'],
  ['planning/BudgetManager.tsx', 'planning', 'budgetText'],
  ['planning/CashFlowPredictor.tsx', 'planning', 'forecastText'],
  ['forensics/ForensicAudit.tsx', 'forensics', 'auditText'],
  ['forensics/AuditTrail.tsx', 'forensics', 'trailText'],
  ['system/DataHealthView.tsx', 'forensics', 'healthText'],
  ['platform/Settings.tsx', 'settings', 'settingsText'],
  ['support/HelpGuideView.tsx', 'help', 'helpText'],
  ['support/SupportView.tsx', 'support', 'supportText'],
  // round 2 (10 Dec 2026): shared pieces shown on many screens; the panel lists them with Transactions
  ['common/AttachmentsPanel.tsx', 'transactions', 'attachText'],
  ['common/RecordNotesPanel.tsx', 'transactions', 'notesText'],
  ['common/LinkedRecordPage.tsx', 'transactions', 'linkedText'],
  ['layout/DrillDownModal.tsx', 'transactions', 'drillText'],
] as const;

describe('G-6: the converted screens read every visible word from the table', () => {
  for (const [file, screenId, helper] of SCREENS) {
    test(`${file} has no English of its own and uses only keys of its screen`, () => {
      const result = checkTranslatedScreen(path.join(components, file), screenId, helper);
      assert.deepEqual(result.untranslated, [], `${file}: strings not in the table`);
      assert.deepEqual(result.badKeys, [], `${file}: keys missing from the ${screenId} table, or English that differs from it`);
      assert.ok(result.calls >= (file === 'Dashboard.tsx' ? 10 : 15), // the setup banner's words left with it (EASY-4)
         `${file}: ${result.calls} table calls`);
    });
  }
});

describe('G-6: the screen modules', () => {
  test('fourteen modules, every row with English and Hebrew, no key twice in one table, no stray direction marks', () => {
    assert.equal(SCREEN_TEXT_PARTS.length, 14);
    for (const bundle of SCREEN_TRANSLATION_TABLE) {
      const keys = bundle.strings.map(row => row.key);
      assert.equal(new Set(keys).size, keys.length, `${bundle.screenId}: a key appears twice`);
    }
    for (const part of SCREEN_TEXT_PARTS) {
      for (const row of part.strings) {
        assert.ok(row.en.trim() && row.he.trim(), `${row.key}: blank`);
        assert.doesNotMatch(row.en + row.he, /[\u200e\u200f]/, `${row.key}: a direction mark was typed into the text`);
        const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort(byCodeUnit);
        assert.deepEqual(holes(row.he), holes(row.en), `${row.key}: the Hebrew fills other blanks than the English`);
      }
    }
  });

  test('the panel still shows the twelve tables, each module after its screen\'s own rows', () => {
    assert.equal(SCREEN_TRANSLATION_TABLE.length, 12);
    const forensics = SCREEN_TRANSLATION_TABLE.find(bundle => bundle.screenId === 'forensics')!;
    const own = MAIN_SCREEN_TRANSLATIONS.find(bundle => bundle.screenId === 'forensics')!;
    assert.deepEqual(forensics.strings.slice(0, own.strings.length), own.strings);
    assert.ok(forensics.strings.some(row => row.key === 'audit.title'));
    assert.ok(forensics.strings.some(row => row.key === 'trail.title'));
    assert.ok(forensics.strings.some(row => row.key === 'health.title'));
    const lonely = screenTextPart('sales', [{ key: 'x', en: 'X', he: 'א' }]);
    assert.equal(withScreenTextParts(MAIN_SCREEN_TRANSLATIONS, [])[0], MAIN_SCREEN_TRANSLATIONS[0], 'a table with no module is passed through');
    assert.equal(withScreenTextParts(MAIN_SCREEN_TRANSLATIONS, [lonely]).find(b => b.screenId === 'sales')!.strings.at(-1)!.key, 'x');
  });

  test('a lookup fills its blanks and falls back to the English it was given', () => {
    assert.equal(partText(FORENSIC_AUDIT_TEXT, 'he', 'audit.outliers.noneAmong', 'No outliers among the {count} entries scanned.', { count: 40 }), 'לא נמצאו חריגים בין 40 הפקודות שנסרקו.');
    assert.equal(partText(FORENSIC_AUDIT_TEXT, 'en', 'audit.outliers.noneAmong', 'No outliers among the {count} entries scanned.', { count: 40 }), 'No outliers among the 40 entries scanned.');
    assert.equal(partText(FORENSIC_AUDIT_TEXT, 'he', 'audit.nope', 'Fallback {n}', { n: 1 }), 'Fallback 1');
  });
});

describe('G-6: a converted screen in Hebrew', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.ResizeObserver = window.ResizeObserver;
    setComponentWorkspace();
    useLedgerStore.setState({ transactions: Array.from({ length: 7 }, (_, i) => makeTransaction({ id: `t${i}` })), accounts: [] });
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'success', anomalies: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
  });
  afterEach(() => { cleanup(); globalThis.fetch = originalFetch; useUIStore.getState().setLanguage('en'); });

  test('Audit Intelligence reads Hebrew when the reader chose Hebrew, and the same English otherwise', async () => {
    useUIStore.getState().setLanguage('he');
    render(<ForensicAudit />);
    assert.ok(screen.getByRole('heading', { level: 1, name: 'בקרת ביקורת' }));
    assert.ok(screen.getByText('מכ״ם תקינות'));
    assert.ok(screen.getByText('פקודות יומן לא מאוזנות'));
    assert.ok(screen.getByRole('button', { name: 'פתיחת יומן הביקורת' }));
    assert.equal(screen.queryByText('Audit Intelligence'), null);
    cleanup();
    useUIStore.getState().setLanguage('en');
    render(<ForensicAudit />);
    assert.ok(screen.getByRole('heading', { level: 1, name: 'Audit Intelligence' }));
    assert.ok(screen.getByText('Unbalanced Journal Entries'));
  });
});

describe('G-6 round 2: the panel reads the modules from the build\'s parts file', () => {
  afterEach(() => cleanup());
  test('the shared pieces\' rows appear under Transactions once the file has loaded', async () => {
    let calls = 0;
    render(<AccessibilityAndLanguagePanel loadParts={async () => { calls += 1; return screenTextPartsFile().parts; }} loadCoverage={async () => { throw new Error('unused'); }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Transactions/ }));
    await screen.findByText('drill.where');
    assert.equal(calls, 1);
    for (const key of ['attach.title', 'notes.title', 'linked.back']) assert.ok(screen.getByText(key), key);
  });
});
