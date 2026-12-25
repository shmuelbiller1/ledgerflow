import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import BillApprovalDecision from '../components/purchases/BillApprovalDecision';
import { purchases } from '../locales/areas/purchases';
import { useArea } from '../locales/useArea';
import { isAreaLoaded, loadAreaText } from '../locales/load';
import { defineArea } from '../locales/area';
import { blankRows, fillPlaceholders, readText, registerAreaText, setChosenLanguage, textVersion } from '../locales/table';
import { useUIStore } from '../stores/useUIStore';

/**
 * The text table at run time (I18N-1): one `t(id)`, English always in the page, another language
 * downloaded per area and only the chosen one.
 *
 * These read the real `purchases` area — the worked example — so the test fails if the worked example
 * ever goes back to holding its own words.
 */

afterEach(() => {
  cleanup();
  useUIStore.setState({ language: 'en' });
  setChosenLanguage('en');
});

describe('the text table in the app', () => {
  test('English is in the page before anything is downloaded, in its own column', () => {
    assert.equal(isAreaLoaded('en', 'purchases'), true, 'the English column comes with the area module');
    assert.equal(purchases.t('billApproval.approve', undefined, 'en'), 'Approve');
  });

  test('a row is read by ID and shows the ID itself when it does not exist', () => {
    assert.equal(readText('purchases', 'billApproval.heading', undefined, 'en'), 'Decide this bill');
    assert.equal(readText('purchases', 'billApproval.nothingLikeThis', undefined, 'en'), 'billApproval.nothingLikeThis',
      'a missing row is visible, and src/tests/i18n-table.test.ts refuses one that is not in the table');
  });

  test('places are filled from values, and a place with no value stays visible', () => {
    assert.equal(fillPlaceholders('{count} bills for {name}', { count: 3, name: 'Paper Co' }), '3 bills for Paper Co');
    assert.equal(fillPlaceholders('{count} bills', {}), '{count} bills');
    assert.equal(fillPlaceholders('no places', { count: 3 }), 'no places');
  });

  test('an area with no file in a language shows English', async () => {
    defineArea('missing-file-proof', { heading: 'English only' });
    await loadAreaText('es', 'missing-file-proof');
    assert.equal(isAreaLoaded('es', 'missing-file-proof'), false, 'a missing file loads nothing');
    assert.equal(readText('missing-file-proof', 'heading', undefined, 'es'), 'English only',
      'a missing file falls back to English');
  });

  test('a missing row in a language column shows English', () => {
    defineArea('partial-row-proof', { 'row.one': 'One', 'row.two': 'Two' });
    registerAreaText('es', 'partial-row-proof', { 'row.one': 'Uno' });
    assert.equal(readText('partial-row-proof', 'row.one', undefined, 'es'), 'Uno');
    assert.equal(readText('partial-row-proof', 'row.two', undefined, 'es'), 'Two',
      'a missing row falls back to English');
    assert.deepEqual(blankRows('es', 'partial-row-proof'), ['row.two'], 'the missing row is listed as blank');
  });

  test("a blank cell in another language shows English, and the blanks can be listed", () => {
    defineArea('scratch-area', { 'row.one': 'One', 'row.two': 'Two' });
    registerAreaText('he', 'scratch-area', { 'row.one': '   ', 'row.two': 'שתיים' });
    assert.equal(readText('scratch-area', 'row.one', undefined, 'he'), 'One', 'a blank cell falls back to English');
    assert.equal(readText('scratch-area', 'row.two', undefined, 'he'), 'שתיים');
    assert.deepEqual(blankRows('he', 'scratch-area'), ['row.one']);
  });

  test('one area of one language is downloaded, and its text is then read in that language', async () => {
    assert.equal(isAreaLoaded('he', 'purchases'), false, 'nothing Hebrew is in the page before it is asked for');
    await loadAreaText('he', 'purchases');
    assert.equal(isAreaLoaded('he', 'purchases'), true);
    assert.equal(readText('purchases', 'billApproval.approve', undefined, 'he'), 'אישור');
    assert.equal(isAreaLoaded('he', 'reports'), false, 'another area is still not downloaded');
  });

  test('files asked for together re-draw the page together, not once each; one that fails holds nothing back', async () => {
    const before = textVersion();
    const areas = ['banking', 'dashboard', 'reporting', 'no-such-area', 'settings'];
    await Promise.all(areas.map(area => loadAreaText('he', area)));
    assert.deepEqual(areas.filter(area => isAreaLoaded('he', area)), areas.filter(area => area !== 'no-such-area'));
    assert.ok(textVersion() - before >= 1 && textVersion() - before <= 2, `${textVersion() - before} re-draws for ${areas.length} files`);
    const now = textVersion();
    await loadAreaText('he', 'banking');
    assert.equal(textVersion(), now, 'and none for what is in the page already');
  });

  test('the language a caller passes wins over the one screens are showing (the server reads this way)', async () => {
    await loadAreaText('he', 'purchases');
    setChosenLanguage('en');
    assert.equal(readText('purchases', 'billApproval.reject', undefined, 'en'), 'Reject');
    assert.equal(readText('purchases', 'billApproval.reject', undefined, 'he'), 'דחייה');
    assert.equal(purchases.t('billApproval.reject', undefined, 'he'), 'דחייה');
  });

  test('a screen draws English, then the chosen language, once its area has arrived', async () => {
    useUIStore.setState({ language: 'en' });
    render(<BillApprovalDecision billLabel="B-24" onDecide={async () => true} />);
    assert.ok(screen.getByRole('button', { name: 'Approve' }), 'English on the first paint');
    act(() => useUIStore.setState({ language: 'he' }));
    await waitFor(() => assert.ok(screen.getByRole('button', { name: 'אישור' }), 'and Hebrew once the area is in the page'));
    assert.ok(screen.getByRole('button', { name: 'דחייה' }));
  });
});

describe('useArea', () => {
  test('a screen showing an area gets its rows and re-draws when the language changes', async () => {
    useUIStore.setState({ language: 'en' });
    function Panel() {
      const t = useArea(purchases);
      return <p data-testid="panel">{t('billApproval.heading')}</p>;
    }
    render(<Panel />);
    assert.equal(screen.getByTestId('panel').textContent, 'Decide this bill');
    act(() => useUIStore.setState({ language: 'he' }));
    await waitFor(() => assert.equal(screen.getByTestId('panel').textContent, 'החלטה על החשבונית'));
  });
});
