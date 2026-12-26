/**
 * #1333 P1.9 (OPEN-044) batch 9: settings and transaction row controls.
 *
 * These seven files move their remaining clickable controls to shared button primitives and real
 * interactive elements, keeping their accessible names and behavior. Selected toggles keep the
 * shared `.option-state` treatment paired with a shared button variant.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

const read = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
const count = (text: string, pattern: RegExp) => (text.match(pattern) || []).length;

test('P1.9 batch 9: settings panels use shared button primitives and real interactive elements', () => {
  for (const [file, expected] of [
    ['src/components/platform/settings/AISettings.tsx', 3],
    ['src/components/platform/settings/BlueprintSettings.tsx', 2],
    ['src/components/platform/settings/LabelImportExport.tsx', 3],
    ['src/components/platform/settings/PasskeySettings.tsx', 3],
  ] as const) {
    const text = read(file);
    assert.equal(count(text, /<AsyncButton\b/g), expected, `${file} keeps its AsyncButton controls`);
    assert.equal(count(text, /role="button"/g), expected, `${file} gives every AsyncButton role="button"`);
  }

  const labels = read('src/components/platform/settings/LabelImportExport.tsx');
  assert.match(labels, /\bbtn-tonal\b/);
  assert.equal(labels.includes('min-h-11 px-4 py-2 bg-[var(--surface)]'), false, 'label import/export uses the shared tonal button');

  const passkeys = read('src/components/platform/settings/PasskeySettings.tsx');
  assert.match(passkeys, /\bbtn-tonal\b/);
  assert.match(passkeys, /\bbtn-primary\b/);
  assert.equal(passkeys.includes("const buttonClass = 'min-h-11 max-w-full'"), false, 'passkey controls use shared variants');
});

test('P1.9 batch 9: selected settings toggles pair .option-state with a shared variant', () => {
  const blueprint = read('src/components/platform/settings/BlueprintSettings.tsx');
  assert.match(blueprint, /option-state btn-(primary|tonal|quiet|danger|icon)\b/);
  assert.match(blueprint, /aria-pressed=/);
});

test('P1.9 batch 9: transaction controls use shared primitives, role="button" and guard row clicks', () => {
  const edit = read('src/components/transactions/TransactionEditModalView.tsx');
  assert.equal(count(edit, /<AsyncButton\b/g), 1);
  assert.equal(count(edit, /role="button"/g), 2, 'the save AsyncButton and the backdrop motion button carry role="button"');
  assert.match(edit, /<motion\.button[\s\S]{0,260}?role="button"[\s\S]{0,260}?aria-hidden="true"/);
  assert.match(edit, /<motion\.button[\s\S]{0,400}?onClick=\{onClose\}/);
  assert.equal(/<motion\.div[^>]*onClick=\{onClose\}/.test(edit), false, 'the backdrop is a real button');
  assert.match(edit, /\bbtn-primary\b/);
  assert.match(edit, /\bbtn-tonal\b/);
  assert.match(edit, /\bbtn-quiet\b/);
  assert.equal(edit.includes('px-3 py-1.5 bg-[var(--warn)]'), false, 'reverse/correct uses the shared button family');
  assert.equal(edit.includes('bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)]'), false, 'add split uses the shared button family');

  const row = read('src/components/transactions/TransactionRow.tsx');
  assert.equal(count(row, /<AsyncButton\b/g), 1);
  assert.match(row, /<AsyncButton\b[^>]*\brole="button"/);
  assert.equal(row.includes('onClick={() => onSelect?.(tx.id)}'), false, 'row selection no longer sits on a custom-clickable grid');
  assert.match(row, /onClickCapture=/);
  assert.match(row, /\bbtn-primary\b/);
  assert.match(row, /\bbtn-tonal\b/);
  assert.match(row, /\bbtn-quiet\b/);
  assert.equal(row.includes('px-3 py-1.5 bg-[var(--panel)]'), false, 'anomaly actions use shared variants');
});

test('P1.9 batch 9: auth screen controls use shared primitives and keep their accessible names', () => {
  const auth = read('src/core/auth/AuthScreen.tsx');
  assert.equal(count(auth, /<AsyncButton\b/g), 4);
  assert.equal(count(auth, /role="button"/g), 4);
  assert.match(auth, /\bbtn-primary\b/);
  assert.match(auth, /\bbtn-tonal\b/);
  assert.match(auth, /aria-label=\{t\('auth\.aria\.google'\)\}/);
  assert.match(auth, /aria-label=\{t\('auth\.aria\.guest'\)\}/);
});
