/** J-14: the sentence before an import says how many rows are added, skipped as already here, and refused. */
import './helpers/dom';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import ImportCountsSummary from '../components/platform/settings/ImportCountsSummary';
import { importCounts } from '../lib/importCounts';

afterEach(() => cleanup());

/** The sentence as a person reads it (the browser's own text, not the markup). */
const sentence = (ui: React.ReactElement) => render(ui).container.textContent || '';

const errors = [{ row: 3, field: 'name', message: 'Name is missing' }, { row: 3, field: 'email', message: 'Email: not an address' }, { row: 5, field: 'name', message: 'Name is missing' }];

test('before the check: rows passing the file checks are counted as added, refused rows counted once each', () => {
  assert.deepEqual(importCounts({ fileRows: 6, passing: 4, errors, check: null }), { fileRows: 6, added: 4, skipped: null, refused: 2, checked: false });
});

test('after the check: the check\'s added and skipped numbers are used', () => {
  const check = { created: 3, skipped: [{ row: 2, field: 'name', message: 'Acme already exists' }] };
  assert.deepEqual(importCounts({ fileRows: 4, passing: 4, errors: [], check }), { fileRows: 4, added: 3, skipped: 1, refused: 0, checked: true });
  const html = sentence(<ImportCountsSummary fileRows={4} passing={4} errors={[]} check={check} noun="customers" />);
  assert.equal(html, '4 rows in the file: 3 customers will be added, 1 skipped because it is already here, 0 refused.');
});

test('refused rows say nothing is imported until they are fixed; an empty file says nothing', () => {
  const html = sentence(<ImportCountsSummary fileRows={6} passing={4} errors={errors} check={null} noun="vendors" />);
  assert.match(html, /^6 rows in the file: 4 vendors can be added once the refused rows are fixed, 2 refused\. Refused rows are listed with their reason/);
  assert.equal(sentence(<ImportCountsSummary fileRows={0} passing={0} errors={[]} check={null} noun="items" />), '');
});

test('a failed server check: rows it refused are not also counted as added, so the numbers add up to the file', () => {
  // all 5 rows passed this browser's checks; the server refused 2 of them
  const serverIssues = [{ row: 2, field: 'name', message: 'Duplicate' }, { row: 4, field: 'email', message: 'Taken' }];
  assert.deepEqual(importCounts({ fileRows: 5, passing: 5, errors: serverIssues, check: null }), { fileRows: 5, added: 3, skipped: null, refused: 2, checked: false });
});
