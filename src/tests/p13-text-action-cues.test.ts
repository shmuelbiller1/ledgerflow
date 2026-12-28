/**
 * #1333 P1.3: a text action must not rely on hover alone for its underline cue.
 *
 * Every text action that still writes `hover:underline` must also carry a resting cue:
 * the shared `.link-affordance` class, or a plain resting `underline` token. This guard
 * scans the shipped source (outside tests). The allowed leftovers below are the three
 * uses in EstimatesView.tsx that overlap the open sales/conversion pull requests; this
 * list can only shrink. Fix one, remove its line here.
 *
 * `.link-affordance` is a link style and must never sit on a filled button or a hidden label:
 * it would override the button colour and make the text unreadable.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { forEachStringText, sourceFiles } from './helpers/sourceGuard';

const HOVER_ONLY = /(?<![\w:-])hover:underline(?![\w-])/;
const RESTING_CUE = /(?<![\w:-])(?:link-affordance|underline)(?![\w-])/;
const LINK_AFFORDANCE = /(?<![\w:-])link-affordance(?![\w-])/;
const BUTTON_CLASSES = ['btn-primary', 'btn-danger', 'btn-tonal'] as const;

const ALLOWED_LEFTOVERS = new Set<string>();

function scannedSources(): Array<{ relative: string; source: ts.SourceFile }> {
  const root = process.cwd();
  return sourceFiles(root, 'src', { extensions: /\.(tsx?|mjs)$/, skipDirs: ['tests'], skipTests: true })
    .map(file => {
      const relative = path.relative(root, file).split(path.sep).join('/');
      return { relative, source: ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true) };
    });
}

test('P1.3: every text action with hover:underline has a resting cue; leftovers can only shrink', () => {
  const violations = new Set<string>();
  for (const { relative, source } of scannedSources()) {
    forEachStringText(source, text => {
      if (HOVER_ONLY.test(text) && !RESTING_CUE.test(text)) violations.add(`${relative}|${text}`);
    });
  }

  assert.deepEqual(
    [...violations].sort(),
    [...ALLOWED_LEFTOVERS].sort(),
    'A new hover-only text action appeared, or an allowed leftover was fixed: remove fixed leftovers from ALLOWED_LEFTOVERS. Never add a new leftover.',
  );
});

test('P1.3: link-affordance never stands with btn-primary, btn-danger or btn-tonal', () => {
  const violations = new Set<string>();
  for (const { relative, source } of scannedSources()) {
    forEachStringText(source, text => {
      if (!LINK_AFFORDANCE.test(text)) return;
      for (const buttonClass of BUTTON_CLASSES) {
        if (new RegExp(`(?<![\\w:-])${buttonClass}(?![\\w-])`).test(text)) {
          violations.add(`${relative}|${buttonClass}|${text}`);
        }
      }
    });
  }

  assert.deepEqual([...violations].sort(), [], 'link-affordance belongs on text links, not on filled buttons: take it off btn-primary, btn-danger and btn-tonal.');
});
