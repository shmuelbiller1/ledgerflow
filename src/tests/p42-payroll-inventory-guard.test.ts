/**
 * #1333 P4.2 (OPEN-461) payroll and inventory guard.
 *
 * The browser proof is in e2e/p42-payroll-inventory-interactions.spec.ts. These source rules keep
 * the real gaps found in that batch closed:
 *   - inventory table row actions are visible without a hover pointer and stay 44px targets;
 *   - a failed item dialog save keeps the unsaved-changes guard until a save closes the dialog;
 *   - the payroll and inventory pickers have visible labelled triggers, and the browser test drives
 *     the real file chooser instead of setting files programmatically;
 *   - compact payroll row/dialog controls are a counted leftover set that may only shrink.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSource } from './helpers/sourceGuard';

const root = process.cwd();
const read = (relativePath: string) => readSource(root, relativePath);

/** Payroll and inventory controls on the P4.2 surfaces (not every stock dialog in the app). */
function p42ControlFiles(): string[] {
  const hr = fs.readdirSync(path.join(root, 'src/components/hr')).filter(name => name.endsWith('.tsx')).map(name => `src/components/hr/${name}`);
  const payrollUi = fs.readdirSync(path.join(root, 'src/areas/payroll/ui')).filter(name => name.endsWith('.tsx')).map(name => `src/areas/payroll/ui/${name}`);
  return [
    ...hr,
    ...payrollUi,
    'src/components/inventory/Inventory.tsx',
    'src/areas/stock/ui/inventoryColumns.tsx',
    'src/areas/stock/ui/InventoryItemDialog.tsx',
    'src/areas/stock/ui/ItemImagePanel.tsx',
  ];
}

/** Opening <button ...> tags in a source file that do not declare a 44px minimum height. */
function buttonsWithout44(file: string): number[] {
  const source = read(file);
  const lines: number[] = [];
  let at = 0;
  while ((at = source.indexOf('<button', at)) >= 0) {
    let end = at + 7;
    let quote: string | null = null;
    let braces = 0;
    for (; end < source.length; end += 1) {
      const char = source[end];
      if (quote) {
        if (char === '\\') { end += 1; continue; }
        if (char === quote) quote = null;
        else if (quote === '`' && char === '$' && source[end + 1] === '{') { braces += 1; end += 1; }
        continue;
      }
      if (char === '"' || char === "'" || char === '`') { quote = char; continue; }
      if (char === '{') braces += 1;
      else if (char === '}') braces -= 1;
      if (char === '>' && braces === 0) break;
    }
    const tag = source.slice(at, end + 1);
    if (!tag.includes('min-h-11')) lines.push(source.slice(0, at).split('\n').length);
    at = end + 1;
  }
  return lines;
}

/**
 * Files that still hold compact secondary payroll controls. Each entry says why it is not in this
 * batch. The test compares the exact set and count: fixing one of these controls, or adding a new
 * small control in any other scanned file, fails until the list is updated (only downward).
 */
const LEFTOVER_COMPACT_CONTROLS: Record<string, { count: number; why: string; holder: string }> = {
  'src/components/hr/DeductionsCell.tsx': {
    count: 4,
    why: 'employee-cell deduction dialog actions (open, close, remove, add) still use compact text and 36px buttons',
    holder: 'AI #3 follow-up for payroll employee-cell dialogs',
  },
  'src/components/hr/DirectDepositDialog.tsx': {
    count: 5,
    why: 'direct-deposit dialog close, save-account, cancel, change-account and download buttons still use compact padding',
    holder: 'AI #3 follow-up for payroll employee-cell dialogs',
  },
  'src/components/hr/EmployeeLabelsCell.tsx': {
    count: 3,
    why: 'employee-cell labels trigger, cancel and save buttons still use compact padding',
    holder: 'AI #3 follow-up for payroll employee-cell dialogs',
  },
  'src/components/hr/HourlyPayCell.tsx': {
    count: 3,
    why: 'employee-cell pay trigger, cancel and save buttons still use compact padding',
    holder: 'AI #3 follow-up for payroll employee-cell dialogs',
  },
  'src/components/hr/TimeOffCell.tsx': {
    count: 5,
    why: 'employee-cell time-off trigger, close, allowance save, record and remove buttons still use compact padding',
    holder: 'AI #3 follow-up for payroll employee-cell dialogs',
  },
};

test('P4.2 payroll/inventory: compact controls are a counted leftover set that may only shrink', () => {
  const actual: Record<string, number> = {};
  for (const file of p42ControlFiles()) {
    const count = buttonsWithout44(file).length;
    if (count > 0) actual[file] = count;
  }
  const expected: Record<string, number> = Object.fromEntries(
    Object.entries(LEFTOVER_COMPACT_CONTROLS).map(([file, entry]) => [file, entry.count]),
  );
  assert.deepEqual(actual, expected,
    'new compact (<44px) payroll/inventory controls must be fixed; a fixed leftover must be removed from LEFTOVER_COMPACT_CONTROLS');
  for (const [file, entry] of Object.entries(LEFTOVER_COMPACT_CONTROLS)) {
    assert.ok(entry.why.trim().length > 20, `${file} must say why it remains`);
    assert.ok(entry.holder.trim().length > 5, `${file} must name who holds the follow-up`);
  }
});

test('P4.2 inventory: row actions are visible without hover, reveal on keyboard focus, and are 44px targets', () => {
  const columns = read('src/areas/stock/ui/inventoryColumns.tsx');
  assert.match(columns, /className="inventory-row-actions flex items-center justify-end gap-2"/);
  assert.doesNotMatch(columns, /md:opacity-0 md:group-hover:opacity-100/, 'touch/tablet readers must not depend on hover to see row actions');
  for (const action of ['onCogsItem', 'onAdjustItem', 'onHistoryItem', 'onEditItem', 'onDeleteItem']) {
    const near = columns.slice(columns.indexOf(`{canChangeStock && item.quantityAtHand > 0`), columns.length);
    void near;
    assert.ok(columns.includes(action), `${action} must remain a table action`);
  }
  const css = read('src/index.css');
  assert.match(css, /\.inventory-row-actions \{ opacity: 1; transition: opacity 150ms; \}/);
  assert.match(css, /@media \(hover: hover\) and \(min-width: 768px\) \{\s*\.inventory-row-actions \{ opacity: 0; \}\s*\.group:hover \.inventory-row-actions,\s*\.group:focus-within \.inventory-row-actions \{ opacity: 1; \}/,
    'hover-only reveal applies only with a hover pointer, and keyboard focus keeps actions visible');
  const buttonClasses = [...columns.matchAll(/<button\b[\s\S]*?className="([^"]*)"/g)].map(match => match[1]);
  assert.equal(buttonClasses.length, (columns.match(/<button\b/g) ?? []).length, 'every inventory action button has a readable className');
  assert.ok(buttonClasses.length >= 3);
  for (const classes of buttonClasses) assert.ok(/\bmin-h-11\b/.test(classes), `inventory action button lacks a 44px target: ${classes}`);
  assert.match(columns, /<ConfirmButton[\s\S]*?className="min-h-11 min-w-11 p-2/);
});

test('P4.2 inventory: a failed item save keeps the unsaved-changes guard and the draft', () => {
  const dialog = read('src/areas/stock/ui/InventoryItemDialog.tsx');
  assert.doesNotMatch(dialog, /setFormEdited\(false\);\s*onSubmit\(event\);/,
    'submitting must not clear the dirty guard before the server answers; a failed save must still ask before closing');
  assert.match(dialog, /if \(partsProblem\) \{ event\.preventDefault\(\);[^}]*return; \} onSubmit\(event\);/);
});

test('P4.2 payroll/inventory: pickers have visible labelled triggers and the browser proof uses the real file chooser', () => {
  const importDialog = read('src/components/hr/PayrollImportDialog.tsx');
  assert.match(importDialog, /<label htmlFor="payroll-import-file"[^>]*>\{t\('payrollImportDialog\.csvFile'\)\}<\/label>/);
  assert.match(importDialog, /<input id="payroll-import-file" type="file"/);
  assert.match(importDialog, /className=\{field\}/, 'the payroll file input stays a visible control, not a hidden input');

  const imagePanel = read('src/areas/stock/ui/ItemImagePanel.tsx');
  assert.match(imagePanel, /<input id=\{inputId\} type="file"[^>]*className="sr-only" aria-label=/);
  assert.ok((imagePanel.match(/<label htmlFor=\{inputId\}/g) ?? []).length >= 2,
    'the hidden image input has a visible Add item image / Choose replacement image label');

  const spec = read('e2e/p42-payroll-inventory-interactions.spec.ts');
  assert.match(spec, /waitForEvent\('filechooser'\)/, 'the browser proof opens the real file chooser');
  assert.doesNotMatch(spec, /\.setInputFiles\(/, 'the browser proof must not depend on programmatic upload');
  assert.match(spec, /Import from payroll provider/);
  assert.match(spec, /Add item image/);
});
