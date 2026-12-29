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

test('Japanese words stay searchable and precomposed letters fold like decomposed ones', () => {
  assert.equal(foldSearchText('日本語 テスト'), '日本語 テスト');
  assert.equal(finds('日本語 テスト', '日本語'), true);
  assert.equal(foldSearchText('ガス'), 'カス');
  assert.equal(foldSearchText('カ\u3099ス'), 'カス');
  assert.equal(foldSearchText('Йод'), 'иод');
  assert.equal(foldSearchText('И\u0306од'), 'иод');
  assert.equal(finds('ガス 部品', 'カス'), true);
  assert.equal(finds('Карта Йод', 'иод'), true);
});

test('Latin diacritics and Hebrew still fold and match as before', () => {
  assert.equal(foldSearchText('Café Ñandú'), 'cafe nandu');
  assert.equal(foldSearchText('שָׁלוֹם עוֹלָם'), 'שלום עולם');
  assert.equal(finds('Café Ñandú', 'CAFE NANDU'), true);
  assert.equal(finds('שָׁלוֹם עוֹלָם', 'שלום'), true);
});
