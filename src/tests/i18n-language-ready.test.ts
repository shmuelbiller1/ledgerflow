import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE_LANGUAGE, isLanguage, isMenuLanguage, LANGUAGES, localeOf, MENU_LANGUAGES, type Language } from '../locales/config';
import { pluralCategory, readText, registerAreaText } from '../locales/table';
import { directionOf } from '../lib/i18n/uiLanguage';
import { partText } from '../lib/i18n/screenText';
import { SETTINGS_TEXT } from '../lib/i18n/screens/settingsText';

/**
 * I18N-1 proof that the code is ready for a language before its translation exists:
 * a made-up language code ('qaa') fills the same table and is read the same way, and a language
 * with more than two plural forms (Polish) gets each form from the one text table.
 */
const PSEUDO = 'qaa' as Language;
const AREA = 'pseudo-proof';

test('Spanish is configured for code and server, but not offered in menus yet', () => {
  assert.ok(LANGUAGES.includes('es'));
  assert.ok(isLanguage('es'));
  assert.equal(isMenuLanguage('es'), false, 'Spanish joins the menu in PR 3');
  assert.deepEqual([...MENU_LANGUAGES], ['en', 'he']);
  assert.equal(localeOf('es'), 'es-ES');
  assert.equal(directionOf('es'), 'ltr');
  assert.equal(directionOf('he'), 'rtl');
});

test('a made-up test language fills the same table and is read by the same code', () => {
  registerAreaText(BASE_LANGUAGE, AREA, { greeting: 'Hello', blank: 'English fallback' });
  registerAreaText(PSEUDO, AREA, { greeting: 'Pseudo greeting' });
  assert.equal(readText(AREA, 'greeting', undefined, PSEUDO), 'Pseudo greeting');
  assert.equal(readText(AREA, 'blank', undefined, PSEUDO), 'English fallback', 'a missing row falls back to English');
  assert.equal(directionOf(PSEUDO), 'ltr');
  assert.equal(readText(AREA, 'greeting', undefined, BASE_LANGUAGE), 'Hello');
});

test('a third language is read through a real screen table, not only the raw table', () => {
  registerAreaText('es', 'screen-settings', { 'settings.title': 'Ajustes' });
  assert.equal(partText(SETTINGS_TEXT, 'es', 'settings.title', 'Settings'), 'Ajustes');
  assert.equal(partText(SETTINGS_TEXT, 'es', 'settings.description', 'Description'), 'Manage your workspace, appearance, backups and integrations.', 'a blank row falls back to English');
});

test('a language with more than two plural forms gets every form from the table', () => {
  const PL = 'pl' as Language;
  registerAreaText(BASE_LANGUAGE, AREA, { item: '{count} item', 'item.one': '{count} item', 'item.other': '{count} items' });
  registerAreaText(PL, AREA, {
    'item.one': 'jeden {count} element',
    'item.few': 'kilka {count} elementów',
    'item.many': 'wiele {count} elementów',
    'item.other': '{count} elementu',
  });
  assert.equal(pluralCategory(PL, 1), 'one');
  assert.equal(pluralCategory(PL, 2), 'few');
  assert.equal(pluralCategory(PL, 5), 'many');
  assert.equal(pluralCategory(PL, 1.5), 'other');
  assert.equal(readText(AREA, 'item', { count: 1 }, PL), 'jeden 1 element');
  assert.equal(readText(AREA, 'item', { count: 2 }, PL), 'kilka 2 elementów');
  assert.equal(readText(AREA, 'item', { count: 5 }, PL), 'wiele 5 elementów');
  assert.equal(readText(AREA, 'item', { count: 1.5 }, PL), '1.5 elementu');
});
