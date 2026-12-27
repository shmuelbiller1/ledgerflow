/**
 * #1333 P1.9: standard 44px tonal and primary actions use the shared button family.
 *
 * A repeated hand-rolled button class shipped on 50 screens (Reports, Settings, Purchases, Work and
 * shared notes): it copied the 44px height, padding and border from .btn-tonal but used 4px
 * `rounded` instead of the shared 8px `rounded-lg`, and had no disabled look. The fix replaced
 * every copy with `.btn-tonal` in `src/index.css`, which owns the family and its disabled state.
 *
 * The leftover map is a ratchet: counts may go down, never up. A file that falls to zero must be
 * removed in the same commit, and a new file using one-off standard button copy fails. This guards
 * the family rule without claiming every remaining one-off button is already migrated.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const FIXED_CLASS = 'min-h-11 px-4 rounded border border-[var(--line)]';
const LEFTOVER_FILE = 'src/tests/fixtures/p19-standard-buttons-leftover.json';
const BASELINE = JSON.parse(fs.readFileSync(path.join(ROOT, LEFTOVER_FILE), 'utf8')) as Record<string, number>;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === 'node_modules') continue;
      sourceFiles(full, out);
    } else if (/\.(tsx|jsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** A one-off standard action: 44px, horizontal button padding, bordered, not on the shared family. */
function isLegacyStandardButton(text: string): boolean {
  return text.includes('min-h-11')
    && /(px-4|py-2|py-3)/.test(text)
    && text.includes('border')
    && (text.includes('border-[var(--line)]') || text.includes('border-[var(--brass)]'))
    && !/\bbtn-/.test(text)
    && !text.includes('option-state');
}

function scan() {
  const counts = new Map<string, number>();
  const fixed: string[] = [];
  for (const full of sourceFiles(path.join(ROOT, 'src'))) {
    const relative = path.relative(ROOT, full).replace(/\\/g, '/');
    const text = fs.readFileSync(full, 'utf8');
    const file = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        if (node.text.includes(FIXED_CLASS)) fixed.push(relative);
        if (isLegacyStandardButton(node.text)) counts.set(relative, (counts.get(relative) ?? 0) + 1);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { counts, fixed };
}

test('P1.9: the shared button family owns standard tonal actions and their disabled look', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  assert.match(css, /\.btn-primary, \.btn-tonal, \.btn-quiet, \.btn-danger, \.btn-icon\s*\{/);
  assert.match(css, /@apply min-h-11 px-4 rounded-lg border[\s\S]*disabled:opacity-50 disabled:cursor-not-allowed;/);
  assert.match(css, /\.btn-tonal\s*\{[\s\S]*bg-\[var\(--surface\)\] border-\[var\(--line\)\]/);
});

test('P1.9: the legacy copy is gone everywhere and the leftover set only shrinks', () => {
  const { counts, fixed } = scan();

  assert.deepEqual(
    [...new Set(fixed)].sort(),
    [],
    `standard tonal buttons must use .btn-tonal, not ${FIXED_CLASS}; replace them in src/index.css's family`,
  );

  for (const [file, allowed] of Object.entries(BASELINE)) {
    const actual = counts.get(file) ?? 0;
    assert.equal(
      actual,
      allowed,
      actual < allowed
        ? `${file} has fewer one-off standard buttons (${actual} < ${allowed}); lower or remove its ${LEFTOVER_FILE} entry`
        : `${file} added a one-off standard button (${actual} > ${allowed}); use .btn-primary or .btn-tonal`,
    );
  }
  for (const file of counts.keys()) {
    assert.ok(
      Object.hasOwn(BASELINE, file),
      `${file} adds one-off standard button copy; use .btn-primary or .btn-tonal in src/index.css`,
    );
  }
});
