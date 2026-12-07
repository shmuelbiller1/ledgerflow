/**
 * The Vault keeps an uploaded file's card on screen while it is saved (e2e smoke "6. Receipt Ingestion" clicked a
 * card that a list refresh had swapped out): the card keeps one key, and a file still being saved survives a refresh.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeUploads } from '../lib/vaultUploads';

type Row = { id: string; name: string; uploadKey?: string };

test('a file still being saved stays at the top when the list refreshes', () => {
  const shown: Row[] = [{ id: 'doc-1-abc', uploadKey: 'doc-1-abc', name: 'receipt.png' }, { id: 'a', name: 'old.pdf' }];
  assert.deepEqual(mergeUploads(shown, [{ id: 'a', name: 'old.pdf' }]).map(r => r.id), ['doc-1-abc', 'a']);
});

test('a saved file keeps the key its card was shown under; other rows are as listed', () => {
  const shown: Row[] = [{ id: 'real-9', uploadKey: 'doc-1-abc', name: 'receipt.png' }];
  const merged = mergeUploads(shown, [{ id: 'real-9', name: 'receipt.png' }, { id: 'b', name: 'new.pdf' }]);
  assert.deepEqual(merged, [{ id: 'real-9', name: 'receipt.png', uploadKey: 'doc-1-abc' }, { id: 'b', name: 'new.pdf' }]);
});

test('a saved file removed elsewhere leaves the list (only unsaved uploads are held)', () => {
  const shown: Row[] = [{ id: 'real-9', uploadKey: 'doc-1-abc', name: 'receipt.png' }];
  assert.deepEqual(mergeUploads(shown, []), []);
});
