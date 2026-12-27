/**
 * #1333 P1.3: a text action must not rely on hover alone for its underline cue.
 *
 * Every text action that still writes `hover:underline` must also carry a resting cue:
 * the shared `.link-affordance` class, or a plain resting `underline` token. This guard
 * scans the shipped source (outside tests). The allowed leftovers below are the three
 * uses in EstimatesView.tsx that overlap the open sales/conversion pull requests; this
 * list can only shrink. Fix one, remove its line here.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const HOVER_ONLY = /(?<![\w:-])hover:underline(?![\w-])/;
const RESTING_CUE = /(?<![\w:-])(?:link-affordance|underline)(?![\w-])/;

const ALLOWED_LEFTOVERS = new Set([
  'src/components/sales/EstimatesView.tsx|text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline',
  'src/components/sales/EstimatesView.tsx|px-2.5 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:underline',
  'src/components/sales/EstimatesView.tsx|text-[var(--muted)] hover:underline',
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'tests') out.push(...sourceFiles(full));
    } else if (/\.(tsx?|mjs)$/.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(full);
    }
  }
  return out;
}

function classTexts(source: ts.SourceFile): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      texts.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return texts;
}

test('P1.3: every text action with hover:underline has a resting cue; leftovers can only shrink', () => {
  const root = path.join(process.cwd(), 'src');
  const violations = new Set<string>();
  for (const file of sourceFiles(root)) {
    const relative = path.relative(process.cwd(), file).split(path.sep).join('/');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    for (const text of classTexts(source)) {
      if (HOVER_ONLY.test(text) && !RESTING_CUE.test(text)) {
        violations.add(`${relative}|${text}`);
      }
    }
  }

  assert.deepEqual(
    [...violations].sort(),
    [...ALLOWED_LEFTOVERS].sort(),
    'A new hover-only text action appeared, or an allowed leftover was fixed: remove fixed leftovers from ALLOWED_LEFTOVERS. Never add a new leftover.',
  );
});
