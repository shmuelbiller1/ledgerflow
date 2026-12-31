/**
 * Text sizes follow the person's Text size setting (Settings → Appearance), which scales the root font size
 * (App.tsx). A size written in pixels (`text-[10px]`) ignores that setting, and the sizes that were written that way
 * were also the smallest on the site (7–11px). Owner, 29 Nov 2026: "think deep about the font and sizing of words and
 * numbers through the whole site". So: no pixel text sizes, and nothing below `text-xs` (0.75rem, 12px at 100%).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : files(full);
    return /\.(tsx|ts|css)$/.test(entry.name) ? [full] : [];
  });
}

test('no text size is written in pixels, so every size follows the Text size setting', () => {
  const found: string[] = [];
  for (const file of files('src')) {
    const text = fs.readFileSync(file, 'utf8');
    // font-size in px is checked in the app's stylesheets only: an e-mail's HTML (emailService, notificationEmail…) keeps
    // px, because e-mail programs do not follow this app's Text size setting
    const pattern = file.endsWith('.css') ? /text-\[[0-9.]+px\]|font-size:\s*[0-9.]+px/g : /text-\[[0-9.]+px\]/g;
    for (const match of text.matchAll(pattern)) found.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(found, [], 'use text-xs, text-sm… or a rem size instead');
});

test('no rem text size is smaller than text-xs (0.75rem)', () => {
  const found: string[] = [];
  for (const file of files('src')) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/text-\[([0-9.]+)rem\]/g)) if (Number(match[1]) < 0.75) found.push(`${file}: ${match[0]}`);
  }
  assert.deepEqual(found, []);
});
