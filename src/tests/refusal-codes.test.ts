/**
 * N-3: the 30 refusal codes the server uses most each say what happened and what to do, in English and Hebrew.
 * The ranking is recounted from `src/server` every run, so a code that becomes common without words fails here.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { describeRefusalCode, loadRefusalWords, refusalCodeOf } from '../lib/refusalCodes';
import { REFUSAL_CODES } from '../lib/refusalCodeWords';
import { describeError } from '../lib/errorRemedies';
import { ServerCommandError, commandErrorMessage } from '../lib/runCommand';

function serverFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? serverFiles(full) : entry.name.endsWith('.ts') ? [full] : [];
  });
}

function topRefusalCodes(count: number): string[] {
  const uses = new Map<string, number>();
  for (const file of serverFiles('src/server')) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/code: '([A-Z][A-Z0-9_]{3,})'/g)) uses.set(match[1], (uses.get(match[1]) ?? 0) + 1);
  }
  return [...uses].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, count).map(([code]) => code);
}

test('the 30 most-used server refusal codes all have plain words in English and Hebrew', () => {
  const missing = topRefusalCodes(30).filter(code => !REFUSAL_CODES[code]);
  assert.deepEqual(missing, [], 'add these codes to src/lib/refusalCodes.ts');
  for (const [code, entry] of Object.entries(REFUSAL_CODES)) {
    for (const language of ['en', 'he'] as const) {
      assert.ok(entry[language].title.trim() && entry[language].remedy.trim(), `${code} ${language}`);
    }
    assert.match(entry.he.title + entry.he.remedy, /[֐-׿]/, `${code}: the Hebrew is Hebrew`);
  }
});

test('a coded refusal is explained by its code; the server words are kept where they are the fact', async () => {
  await loadRefusalWords();
  const locked = new ServerCommandError(409, 'The date 2026-01-31 is on or before the lock date 2026-03-31', { code: 'PERIOD_LOCKED', message: 'x' });
  assert.equal(refusalCodeOf(locked), 'PERIOD_LOCKED');
  const en = describeError(locked);
  assert.equal(en.title, 'That date is in a closed period');
  assert.match(en.remedy, /^The date 2026-01-31 .* Use a date after the lock date/);
  const he = describeError(locked, undefined, 'he');
  assert.equal(he.title, 'התאריך בתקופה סגורה');
  assert.ok(he.remedy.includes('\u2068The date 2026-01-31'), 'the server words keep their reading order inside Hebrew');
  const quota = new ServerCommandError(429, 'quota', { code: 'QUOTA_EXCEEDED' });
  assert.equal(commandErrorMessage(quota), 'This plan’s limit is reached. Wait for the limit to reset, or an owner can choose a larger plan in Settings → Billing.');
  assert.equal(describeRefusalCode('NOT_A_REAL_CODE', 'x'), null, 'an unknown code falls back to the older wording rules');
});

test('an API key refused with PERSON_ONLY or WORKSPACE_SCOPE is told what the key needs, not to ask an owner', async () => {
  await loadRefusalWords();
  for (const code of ['PERSON_ONLY', 'WORKSPACE_SCOPE']) {
    const message = commandErrorMessage(new ServerCommandError(403, 'refused', { code }));
    const entry = describeRefusalCode(code, 'refused')!;
    assert.equal(message, `${entry.title}. ${entry.remedy}`);
    assert.doesNotMatch(message, /Ask an owner or admin/);
  }
  assert.equal(commandErrorMessage(new ServerCommandError(403, 'nope')), 'Your role cannot do that. Ask an owner or admin.');
});

test('payment volume refusal keeps the projected amount and cap in both languages', async () => {
  await loadRefusalWords();
  const serverWords = 'Payment Required: Monthly payment volume limit reached (1,050.00 USD would exceed the 1,000.00 USD plan allowance). Upgrade the workspace plan in Settings → Billing & Plan to process more this month.';
  const en = describeRefusalCode('PAYMENT_VOLUME_CAPACITY_EXCEEDED', serverWords, 'en')!;
  assert.match(en.remedy, /1,050\.00 USD/);
  assert.match(en.remedy, /1,000\.00 USD/);
  assert.match(en.remedy, /If this payment fits within the monthly allowance/);
  const he = describeRefusalCode('PAYMENT_VOLUME_CAPACITY_EXCEEDED', serverWords, 'he')!;
  assert.ok(he.remedy.startsWith('\u2068Payment Required:'), 'the server words keep their reading order inside Hebrew');
  assert.match(he.remedy, /1,050\.00 USD/);
  assert.match(he.remedy, /1,000\.00 USD plan allowance/);
  assert.match(he.remedy, /אם התשלום הזה נכנס למגבלה החודשית/);
});

test('an unavailable attachment target offers a workspace-local remedy in both languages', async () => {
  await loadRefusalWords();
  const en = describeRefusalCode('LINK_TARGET_NOT_FOUND', 'internal target identity', 'en');
  const he = describeRefusalCode('LINK_TARGET_NOT_FOUND', 'internal target identity', 'he');
  assert.match(en!.remedy, /record in this workspace/);
  assert.match(he!.remedy, /סביבת העבודה הזו/);
  assert.doesNotMatch(JSON.stringify([en, he]), /internal target identity/);
});
