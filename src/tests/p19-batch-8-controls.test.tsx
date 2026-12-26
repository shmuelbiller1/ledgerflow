/**
 * #1333 P1.9 (OPEN-044) batch 8: small custom-clickable files.
 *
 * These six files now use the shared button primitives and real interactive elements while keeping
 * their labels, layout and click/stop-propagation behavior. Selected template cards pair
 * `.option-state` with a shared button variant.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

const read = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');

test('P1.9 batch 8: small custom-clickable files use shared controls and keep their propagation guards', () => {
  const oldLabels = read('src/areas/platform/ui/OldLabelConversion.tsx');
  assert.match(oldLabels, /\bbtn-tonal\b/);
  assert.match(oldLabels, /\bbtn-primary\b/);
  assert.equal(oldLabels.includes('bg-[var(--surface)] border border-[var(--brass)]/40'), false);
  assert.equal(oldLabels.includes('bg-[var(--brass)] hover:bg-[var(--brass)]'), false);
  assert.equal((oldLabels.match(/<AsyncButton/g) || []).length, 2);
  assert.equal((oldLabels.match(/role="button"/g) || []).length, 2);

  const footer = read('src/areas/purchases/ui/BillFooter.tsx');
  assert.match(footer, /\bbtn-primary\b/);
  assert.match(footer, /\bbtn-tonal\b/);
  assert.match(footer, /\bbtn-quiet\b/);
  assert.equal(footer.includes('bg-[var(--contrast-bg)] text-[var(--contrast-fg)]'), false);
  assert.equal((footer.match(/<AsyncButton/g) || []).length, 3);
  assert.equal((footer.match(/role="button"/g) || []).length, 3);

  const why = read('src/components/common/CategoryWhyPopover.tsx');
  assert.match(why, /\bbtn-quiet\b/);
  assert.equal(why.includes('role="presentation" onClick={(e) => e.stopPropagation()}'), false);
  assert.equal(why.includes('role="presentation" aria-hidden="true" onClick={() => setIsOpen(false)}'), false);
  assert.match(why, /<button[\s\S]*?aria-hidden="true"[\s\S]*?onClick=\{\(e\) => \{ e\.stopPropagation\(\); setIsOpen\(false\); \}\}/);
  assert.match(why, /onClickCapture=\{\(e\) => e\.stopPropagation\(\)\}/);

  const intercompany = read('src/components/finance/IntercompanyManager.tsx');
  assert.match(intercompany, /\bbtn-primary\b/);
  assert.match(intercompany, /\bbtn-tonal\b/);
  assert.equal(intercompany.includes('flex-[2] h-14 bg-[var(--brass)]'), false);
  assert.match(intercompany, /<motion\.button[\s\S]*?role="button"[\s\S]*?onClick=\{closeTransferModal\}/);
  assert.match(intercompany, /<AsyncButton[\s\S]*?role="button"[\s\S]*?variant="primary"/);

  const templates = read('src/components/layout/TemplateSelector.tsx');
  assert.match(templates, /option-state btn-(primary|tonal|quiet|danger|icon)\b/);
  assert.match(templates, /\bbtn-primary\b/);
  assert.match(templates, /\bbtn-tonal\b/);
  assert.equal((templates.match(/<AsyncButton/g) || []).length, 2);
  assert.equal((templates.match(/role="button"/g) || []).length, 2);

  const bankFeed = read('src/components/ledger/BankFeedImport.tsx');
  assert.match(bankFeed, /data-dropzone-ignore-click/);
  assert.equal(bankFeed.includes('role="presentation" className="mt-6 text-left" onClick'), false);
  assert.equal(bankFeed.includes('role="presentation" className="flex gap-4 items-center mt-4" onClick'), false);
  assert.match(bankFeed, /\bbtn-primary\b/);
  assert.match(bankFeed, /\bbtn-tonal\b/);
  assert.match(bankFeed, /getRootProps\(\{\s*onClick:/);
  assert.equal(bankFeed.includes('bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)]'), false);
});
