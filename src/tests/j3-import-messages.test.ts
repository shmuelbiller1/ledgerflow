/** J-3: what the contact import sends for its "already there" choices, and what it says when done. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicatesToSend, importDoneMessage, undoDoneMessage } from '../lib/importDuplicateChoices';

test('only rows changed away from Skip are sent, and only for customers and vendors', () => {
  assert.deepEqual(duplicatesToSend('customers', { 2: 'skip', 3: 'update', 5: 'create' }), { 3: 'update', 5: 'create' });
  assert.deepEqual(duplicatesToSend('vendors', { 4: 'update' }), { 4: 'update' });
  // every match left on Skip: nothing is sent, so the server's default (skip) applies
  assert.equal(duplicatesToSend('customers', { 2: 'skip', 3: 'skip' }), undefined);
  assert.equal(duplicatesToSend('customers', {}), undefined);
  // the server refuses `duplicates` for items and accounts, so it is never sent for them
  assert.equal(duplicatesToSend('items', { 2: 'update' }), undefined);
  assert.equal(duplicatesToSend('accounts', { 2: 'create' }), undefined);
});

test('the import-done sentence names what was created, updated and skipped', () => {
  assert.equal(importDoneMessage({ created: 3, skipped: [] }, 'customers'), 'Imported 3 customers.');
  assert.equal(importDoneMessage({ created: 3, updated: 0, skipped: [{}, {}] }, 'customers'), 'Imported 3 customers (2 already existed).');
  assert.equal(importDoneMessage({ created: 1, updated: 2, skipped: [{}] }, 'vendors'), 'Imported 1 vendors, updated 2 (1 already existed).');
});

test('the undo sentence: removed, kept in use, put back, and changes made since', () => {
  assert.equal(undoDoneMessage({ removed: 1, kept: [] }), 'Removed 1 imported record.');
  assert.equal(undoDoneMessage({ removed: 2, kept: ['Acme'] }), 'Removed 2 imported records; kept 1 already in use (Acme).');
  assert.equal(
    undoDoneMessage({ removed: 0, kept: ['A', 'B', 'C', 'D'], restored: 2, changedSince: ['Bolt Ltd'] }),
    'Removed 0 imported records; kept 4 already in use (A, B, C…); put back 2 updated (changes made since kept on Bolt Ltd).',
  );
  assert.equal(undoDoneMessage({ removed: 0, kept: [], restored: 1, changedSince: [] }), 'Removed 0 imported records; put back 1 updated.');
});
