/** #1620 SF-57: search folds every alphabet case-insensitively, not only Latin and Hebrew. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldSearchText, parseSearchQuery, scoreSearchDocument, type SearchDocument } from '../areas/search/domain/searchQuery';

function finds(text: string, query: string): boolean {
  const doc: SearchDocument = {
    collection: 'invoices', id: 'doc-1', title: text, type: 'invoice',
    fields: [{ key: 'name', value: text, weight: 1 }], amounts: [], dates: [], statuses: [], nav: {},
  };
  return Boolean(scoreSearchDocument(parseSearchQuery(query), doc));
}

test('Russian words fold case-insensitively and find the record', () => {
  assert.equal(foldSearchText('Привет МИР'), 'привет мир');
  assert.equal(parseSearchQuery('ПРИВЕТ').textTerms[0], 'привет');
  assert.equal(finds('Привет МИР', 'привет мир'), true);
});

test('Arabic words fold diacritics and find the record', () => {
  assert.equal(foldSearchText('مَرْحَبًا بِالعَالَم'), 'مرحبا بالعالم');
  assert.equal(finds('مَرْحَبًا بِالعَالَم', 'مرحبا بالعالم'), true);
});

test('Japanese words stay searchable', () => {
  assert.equal(foldSearchText('日本語 テスト'), '日本語 テスト');
  assert.equal(finds('日本語 テスト', '日本語'), true);
});

test('Latin diacritics and Hebrew still fold and match as before', () => {
  assert.equal(foldSearchText('Café Ñandú'), 'cafe nandu');
  assert.equal(foldSearchText('שָׁלוֹם עוֹלָם'), 'שלום עולם');
  assert.equal(finds('Café Ñandú', 'CAFE NANDU'), true);
  assert.equal(finds('שָׁלוֹם עוֹלָם', 'שלום'), true);
});
