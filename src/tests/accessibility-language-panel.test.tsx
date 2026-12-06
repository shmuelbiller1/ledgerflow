import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AccessibilityAndLanguagePanel from '../components/support/AccessibilityAndLanguagePanel';
import { useUIStore } from '../stores/useUIStore';

beforeEach(() => { useUIStore.getState().setLanguage('en'); });
afterEach(() => cleanup());

test('Accessibility & language panel changes the global UI language', () => {
  render(<AccessibilityAndLanguagePanel />);
  fireEvent.click(screen.getByRole('button', { name: 'עברית' }));
  assert.equal(useUIStore.getState().language, 'he');
  assert.ok(screen.getByText(/הצהרת נגישות/));
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  assert.equal(useUIStore.getState().language, 'en');
  assert.ok(screen.getByText(/Accessibility Statement/));
});

test('translation audit lists blank English and Hebrew values by screen without claiming full screen coverage', () => {
  render(<AccessibilityAndLanguagePanel bundles={[
    { screenId: 'sales', screenNameEn: 'Sales', screenNameHe: 'מכירות', strings: [
      { key: 'complete', en: 'Complete', he: 'שלם' },
      { key: 'he-gap', en: 'English only', he: ' ' },
      { key: 'en-gap', en: '', he: 'רק בעברית' },
    ] },
    { screenId: 'banking', screenNameEn: 'Banking', screenNameHe: 'בנק', strings: [
      { key: 'bank-ok', en: 'Bank', he: 'בנק' },
    ] },
  ]} />);
  assert.ok(screen.getByText(/only strings registered in the screen catalogue/i));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show missing values only' }));
  assert.ok(screen.getByText('he-gap'));
  assert.ok(screen.getByText('en-gap'));
  assert.equal(screen.queryByText('complete'), null);
  assert.equal(screen.getAllByText('Missing').length, 2);
  fireEvent.click(screen.getByRole('button', { name: /Banking/ }));
  assert.equal(screen.queryByText('he-gap'), null);
  assert.ok(screen.getByText('No blank values in this registered screen bundle.'));
  fireEvent.click(screen.getByRole('button', { name: 'עברית' }));
  assert.ok(screen.getByText('אין ערכים ריקים בטבלה הרשומה למסך זה.'));
  fireEvent.click(screen.getByRole('button', { name: /מכירות/ }));
  assert.equal(screen.getAllByText('חסר').length, 2);
});


test('accessibility statement distinguishes targets and selected checks from a universal compliance claim', () => {
  render(<AccessibilityAndLanguagePanel />);
  assert.ok(screen.getByText(/checks do not cover every screen or device/i));
  assert.ok(screen.getByText(/Some exceptions may remain/i));
  assert.ok(screen.getByText(/not every modal has been tested/i));
  fireEvent.click(screen.getByRole('button', { name: 'עברית' }));
  assert.ok(screen.getByText(/הבדיקות אינן מכסות את כל המסכים/));
  assert.ok(screen.getByText(/לא כל החלונות נבדקו/));
});
