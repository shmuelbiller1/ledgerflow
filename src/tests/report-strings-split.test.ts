import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { REPORTS_TRANSLATION_BUNDLE, translateReportString } from '../lib/i18n/reportTranslations';
import { SHARED_REPORT_STRINGS, translateSharedReportString } from '../lib/i18n/reportTranslationsShared';
import { MAIN_SCREEN_TRANSLATIONS, translateScreenString } from '../lib/i18n/screenTranslations';
import { SCREEN_TRANSLATION_TABLE } from '../lib/i18n/allScreenTranslations';

/**
 * D-62: the report strings (the largest translation table, ~180 KB gzip) come only with the screens that
 * need them. Before, one static import chain put them into the page frame (RootLayout) and into Sales and
 * Purchases, so nearly every screen downloaded them.
 */

/** The files a module pulls in with static `import` (what downloads with it; `import()` is left out). */
async function staticImports(entry: string): Promise<Set<string>> {
  const result = await build({
    entryPoints: [entry], bundle: true, write: false, metafile: true, platform: 'browser', format: 'esm',
    packages: 'external', logLevel: 'silent', jsx: 'automatic',
    loader: { '.svg': 'empty', '.png': 'empty', '.css': 'empty' },
  });
  const inputs = result.metafile.inputs;
  const seen = new Set([entry]);
  const queue = [entry];
  while (queue.length) {
    for (const imported of inputs[queue.shift()!]?.imports ?? []) {
      if (imported.kind !== 'import-statement' || imported.external || seen.has(imported.path)) continue;
      seen.add(imported.path);
      queue.push(imported.path);
    }
  }
  return seen;
}

const FULL_REPORT_TABLE = /src\/lib\/i18n\/reportTranslations(More\d?)?\.ts$/;

test('D-62: the page frame, the dashboard, Insights, Sales, Purchases and Banking do not download the full report strings', async () => {
  for (const entry of ['src/core/layout/RootLayout.tsx', 'src/components/Dashboard.tsx', 'src/components/intelligence/IntelligenceCenter.tsx',
    'src/components/sales/Sales.tsx', 'src/components/purchases/Purchases.tsx', 'src/components/banking/Banking.tsx']) {
    const files = [...await staticImports(entry)];
    assert.ok(files.length > 50, `${entry}: the import graph was read (${files.length} files)`);
    assert.deepEqual(files.filter(file => FULL_REPORT_TABLE.test(file)), [], `${entry} pulls in the full report strings`);
  }
});

test('D-62: a report screen still gets them (the check above can fail)', async () => {
  const files = [...await staticImports('src/components/ledger/ProfitAndLossView.tsx')];
  assert.ok(files.some(file => /reportTranslations\.ts$/.test(file)));
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

test('D-62: every key a shared widget shows is in the shared table, in English and Hebrew', () => {
  const shared = new Map(SHARED_REPORT_STRINGS.map(entry => [entry.key, entry]));
  const users = sourceFiles('src/components').filter(file => /=\s*useSharedReportText\(\)/.test(readFileSync(file, 'utf8')));
  assert.ok(users.length >= 4, `the shared widgets were found (${users.join(', ')})`);
  for (const file of users) {
    const source = readFileSync(file, 'utf8');
    // keys are literal (the translation guards need them literal too); a non-literal first argument would hide one
    assert.doesNotMatch(source, /reportText\(\s*[^'\s]/, `${file}: a reportText key that is not a literal`);
    const keys = [...source.matchAll(/'(r\.[a-z0-9.-]+)'/g)].map(match => match[1]);
    assert.ok(keys.length > 0, file);
    for (const key of keys) {
      const entry = shared.get(key);
      assert.ok(entry, `${file}: '${key}' is not in reportTranslationsShared.ts (it would show English to a Hebrew reader)`);
      assert.ok(entry.en.trim() && entry.he.trim(), `${key} has both languages`);
    }
  }
});

test('D-62: report screens read the shared keys exactly as the shared widgets do, and nothing is listed twice', () => {
  for (const { key } of SHARED_REPORT_STRINGS) for (const language of ['en', 'he'] as const) {
    assert.equal(translateReportString(key, language), translateSharedReportString(key, language), `${key} (${language})`);
  }
  const keys = REPORTS_TRANSLATION_BUNDLE.strings.map(entry => entry.key);
  const shared = new Set(SHARED_REPORT_STRINGS.map(entry => entry.key));
  assert.deepEqual(keys.filter(key => shared.has(key)), [...shared], 'each shared key appears once in the Reports table');
  // a string from deep in the full table still answers (it was not moved)
  assert.equal(translateReportString('r.total-outstanding', 'he'), 'סך הכול פתוח');
});

test('D-62: the main-screen table and the full table agree', () => {
  assert.equal(SCREEN_TRANSLATION_TABLE.length, MAIN_SCREEN_TRANSLATIONS.length + 1);
  assert.deepEqual(SCREEN_TRANSLATION_TABLE.map(bundle => bundle.screenId), [
    'overview', 'transactions', 'sales', 'purchases', 'banking', 'reconciliation', 'reports', 'planning', 'forensics', 'settings', 'help', 'support',
  ]);
  assert.equal(SCREEN_TRANSLATION_TABLE.find(bundle => bundle.screenId === 'reports'), REPORTS_TRANSLATION_BUNDLE);
  assert.equal(translateScreenString('sales', 'tab.invoices', 'he'), 'חשבוניות');
});
