import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import BankLineDetails from '../components/ledger/BankLineDetails';
import { useUIStore } from '../stores/useUIStore';
import type { BankStatementLine } from '../types';
import { makeTransaction } from './fixtures';
import { SCREEN_TRANSLATION_TABLE } from '../lib/i18n/allScreenTranslations';

afterEach(() => { cleanup(); useUIStore.getState().clearFocusRecord(); });
const line: BankStatementLine = { id: 'line', uid: 'u', workspaceId: 'w', date: '2026-12-01', description: 'Office supply', amountCents: -5000, status: 'matched', source: 'plaid', matchedTransactionId: 'tx-1', suggestion: { ruleIds: ['rule-a', 'rule-b'], tags: [], dimensions: {} } };

test('B-5: details distinguish the feed, recorded rule suggestions and actual matched entry', () => {
  render(<BankLineDetails line={line} transactions={[makeTransaction({ id: 'tx-1', description: 'Office purchase' })]} />);
  const details = screen.getByRole('region', { name: 'Details of Office supply' });
  assert.match(details.textContent || '', /Bank feed \(Plaid\)/);
  assert.match(details.textContent || '', /File not recorded, row not recorded/);
  assert.doesNotMatch(details.textContent || '', /rule-a|Rules that suggested/, 'a matched line does not claim a rule');
  fireEvent.click(within(details).getByRole('button', { name: 'Office purchase' }));
  assert.deepEqual(useUIStore.getState().focusRecord, { type: 'transaction', id: 'tx-1' });
});

test('B-5: unavailable provenance and incomplete loaded entries are not invented', () => {
  const { rerender } = render(<BankLineDetails line={{ ...line, source: undefined, suggestion: null, matchedTransactionId: undefined, status: 'pending' }} transactions={[]} />);
  let details = screen.getByRole('region', { name: 'Details of Office supply' });
  assert.match(details.textContent || '', /Source: Not recorded/);
  assert.match(details.textContent || '', /Rules that suggested this line: None recorded/);
  assert.match(details.textContent || '', /Matched entry: None recorded/);
  assert.equal(within(details).queryByRole('button'), null);
  rerender(<BankLineDetails line={line} transactions={[]} />);
  details = screen.getByRole('region', { name: 'Details of Office supply' });
  assert.ok(within(details).getByRole('button', { name: 'tx-1 (not in loaded entries)' }));
});

test('B-5: pending and matched lines expose their own details when opened', async () => {
  const { setComponentWorkspace, markComponentCollectionsLoaded } = await import('./helpers/componentFixtures');
  const { useLedgerStore } = await import('../stores/useLedgerStore');
  const { default: Reconciliation } = await import('../components/ledger/Reconciliation');
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('bankLines', 'transactions', 'accounts');
  useLedgerStore.setState({ accounts: [], transactions: [], bankLines: [
    { ...line, id: 'p', description: 'Pending feed line', status: 'pending', matchedTransactionId: undefined },
    { ...line, id: 'm', description: 'Matched feed line', status: 'matched' },
  ] });
  render(<Reconciliation />);
  fireEvent.click(screen.getByRole('button', { name: /Pending feed line/i, pressed: false }));
  assert.match(screen.getByRole('region', { name: 'Details of Pending feed line' }).textContent || '', /Bank feed \(Plaid\)/);
  fireEvent.click(screen.getByRole('button', { name: /Matched \(1\)/ }));
  fireEvent.click(screen.getByRole('button', { name: /Matched feed line/i }));
  const matched = screen.getByRole('region', { name: 'Details of Matched feed line' });
  assert.match(matched.textContent || '', /tx-1 \(not in loaded entries\)/);
  assert.equal(screen.queryByRole('region', { name: 'Details of Pending feed line' }), null);
});


test('B-5: import details identify reported metadata without exposing fingerprints or implying an accepted rule', () => {
  const { rerender } = render(<BankLineDetails line={{ ...line, source: 'statement_import', status: 'pending', matchedTransactionId: undefined, importBatchId: 'batch-7', importFile: 'דצמבר.csv', importRow: 14, importIdentity: 'secret-fingerprint' }} transactions={[]} />);
  const text = screen.getByRole('region', { name: 'Details of Office supply' }).textContent || '';
  assert.match(text, /Source: Statement import/);
  assert.match(text, /Import batch: batch-7/);
  assert.match(text, /reported by the import, not verified.*דצמבר.csv, row 14/);
  assert.match(text, /Rules that suggested this line: rule-a, rule-b/);
  assert.doesNotMatch(text, /secret-fingerprint/);
  rerender(<BankLineDetails line={{ ...line, source: 'statement_import', importRow: 3 }} transactions={[]} />);
  assert.match(screen.getByRole('region').textContent || '', /File not recorded, row 3/);
  assert.doesNotMatch(screen.getByRole('region').textContent || '', /rule-a/);
});

test('G-6/B-5: bank-line provenance is in the screen translation table and displayed in Hebrew', () => {
  const bundle = SCREEN_TRANSLATION_TABLE.find(item => item.screenId === 'reconciliation');
  for (const key of ['region', 'title', 'source', 'plaid', 'statement', 'notRecorded', 'batch', 'fileRow', 'fileMissing', 'rowMissing', 'row', 'suggestedRules', 'none', 'matched', 'unloaded']) {
    const entry = bundle?.strings.find(item => item.key === `details.${key}`);
    assert.ok(entry?.en.trim() && entry.he.trim(), `details.${key} has both translations`);
  }
  useUIStore.getState().setLanguage('he');
  try {
    render(<BankLineDetails line={{ ...line, description: 'חיוב דוגמה', source: 'statement_import', status: 'pending', matchedTransactionId: undefined, importFile: 'מסמך.csv', importRow: 9 }} transactions={[]} />);
    const details = screen.getByRole('region', { name: 'פרטים על חיוב דוגמה' });
    assert.match(details.textContent || '', /פרטי תנועת בנק/);
    assert.match(details.textContent || '', /ייבוא דף בנק/);
    assert.match(details.textContent || '', /כפי שדווחו בייבוא, ללא אימות/);
    assert.match(details.textContent || '', /מסמך.csv, שורה 9/);
    assert.match(details.textContent || '', /כללים שהציעו תנועה זו/);
  } finally { useUIStore.getState().setLanguage('en'); }
});
