/**
 * ARCH-2 step 3: a ledger line's label has one home, its `dimensions` map. The older fields (`line.class`, `line.location`,
 * `line.project`, `line.department`) are not stored on new entries, so code that reads one gets nothing for them. Read a
 * label with `lineLabel` or `getLineDimension`, and set one with `setLineDimension` or `withLineLabel`.
 *
 * The files below are the ones that may still name the fields: the shared readers, and the forms, which hold a line before
 * it is saved. A count only goes down. A file that is not here may not name them at all.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ALLOWED: Record<string, number> = {
  'src/components/ledger/JournalEntryModal.tsx': 10,
  'src/components/transactions/SplitEditor.tsx': 8,
  'src/components/transactions/TransactionEditModal.tsx': 6,
  'src/kernel/ledger/LedgerEngine.ts': 6,
  'src/lib/dimensionNodeActions.ts': 3,
  'src/lib/dimensionUtils.ts': 8,
  'src/lib/projectLines.ts': 3,
  'src/lib/projectRenameGuard.ts': 1,
  'src/lib/verticalAccounting.ts': 2,
  'src/services/auditor.ts': 3,
};
const DIRECT = /(?:\b(?:l|ln|line|leg|orig|original|labelLine|firstLine)|\blines(?:\?\.)?\[[^\]]*\])[!?]*\.(?:project|class|location|department)\b/g;

/** Direct uses in code; comments may name the fields. */
export function directUses(text: string): number {
  return (text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '').match(DIRECT) || []).length;
}

test('the guard sees a direct use and leaves the map, other objects and comments alone', () => {
  assert.equal(directUses('const a = line.project; const b = tx.lines[0]?.class; l.location'), 3);
  assert.equal(directUses('line.dimensions?.project; asset.location; // line.project\n/* l.class */ line.projectId'), 0);
});

test('a line\'s label is read from one place', () => {
  const found: Record<string, number> = {};
  for (const file of fs.readdirSync('src', { recursive: true }) as string[]) {
    const name = path.posix.join('src', file.split(path.sep).join('/'));
    if (!/\.tsx?$/.test(name) || name.startsWith('src/tests/') || name.includes('.generated')) continue;
    const uses = directUses(fs.readFileSync(name, 'utf8'));
    if (uses) found[name] = uses;
  }
  const more = Object.entries(found).filter(([name, uses]) => uses > (ALLOWED[name] ?? 0)).map(([name, uses]) => `${name}: ${uses}, allowed ${ALLOWED[name] ?? 0}`);
  assert.deepEqual(more, [], 'Read the label with lineLabel(line, "project"): the field is empty on new entries');
  const fewer = Object.entries(ALLOWED).filter(([name, uses]) => (found[name] ?? 0) < uses).map(([name]) => `${name}: ${found[name] ?? 0}`);
  assert.deepEqual(fewer, [], 'Fewer uses than allowed: lower the number here, so they cannot come back');
});
