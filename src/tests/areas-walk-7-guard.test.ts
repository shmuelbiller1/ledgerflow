/**
 * Area walk #7 guard: Documents, Emails and Transactions real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

const areaFiles = [
  'src/components/sales/InvoiceModal.tsx',
  'src/components/purchases/BillModal.tsx',
  'src/components/finance/CreditNotesView.tsx',
  'src/components/sales/EstimatesView.tsx',
  'src/components/common/AttachmentsPanel.tsx',
  'src/components/platform/settings/NumberingSettings.tsx',
  'src/components/platform/settings/RetentionSettingsPanel.tsx',
  'src/areas/purchases/ui/BillFooter.tsx',
  'src/components/purchases/SpreadBillDialog.tsx',
  'src/components/sales/InvoiceEmailDialog.tsx',
  'src/components/sales/EmailStatementsButton.tsx',
  'src/components/sales/EstimateSignLink.tsx',
  'src/components/platform/settings/EmailSettings.tsx',
  'src/components/reporting/DunningLettersReportView.tsx',
  'src/components/purchases/ReceiptEmailInboxModal.tsx',
  'src/components/reporting/EmailMeMondays.tsx',
  'src/components/sales/CustomerActivityTimeline.tsx',
  'src/components/ledger/TransactionGridToolbar.tsx',
  'src/components/ledger/TransactionGridBody.tsx',
  'src/components/ledger/JournalEntryModal.tsx',
  'src/components/ledger/JournalView.tsx',
  'src/components/common/OpeningDocumentsDialog.tsx',
  'src/components/common/PartyOpeningBalance.tsx',
  'src/components/onboarding/OpeningBalancesSetup.tsx',
  'src/components/finance/FiscalPeriodManager.tsx',
  'src/components/ledger/MonthEndCloseView.tsx',
  'src/components/ledger/GeneralLedgerView.tsx',
  'src/components/ledger/PeriodClosingPanel.tsx',
  'src/components/ledger/TransactionGridView.tsx',
].filter(file => fs.existsSync(path.join(root, file)));

/** Waiting controls in Documents/Emails/Transactions that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {
  // The dunning save, export and send controls are owned by the open #1991 branch.
  'src/components/reporting/DunningLettersReportView.tsx': 3,
};

/** Scrollable lists without keyboard reach. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {};

test('Documents/Emails/Transactions waiting controls: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<button\b(?:=>|[^>])*>/g)) {
      const tag = match[0];
      if (/disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending|sending|processing|reversing|templateBusy|savingEntry|bulkBusy)/i.test(tag) && !/aria-busy/.test(tag)) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Documents/Emails/Transactions scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers: Record<string, number> = {};
  for (const file of areaFiles) {
    let count = 0;
    for (const match of read(file).matchAll(/<[a-zA-Z][^>]*\boverflow-y-auto\b[^>]*>/g)) {
      if (!/tabIndex=\{?0\}?|tabIndex:\s*0/.test(match[0])) count++;
    }
    if (count) leftovers[rel(file)] = count;
  }
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Documents/Emails/Transactions dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles
    .filter(file => file.endsWith('.tsx'))
    .filter(file => /role=["']dialog["']/.test(read(file)) && !/useDialog\(/.test(read(file)))
    .map(rel);
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Documents/Emails/Transactions hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = areaFiles.filter(file => /placeholder="0\.00"/.test(read(file))).map(rel);
  assert.deepEqual(leftovers, []);
});

test('Document and period write controls stay behind writer role gates', () => {
  const credits = read('src/components/finance/CreditNotesView.tsx');
  assert.match(credits, /\{canEdit && usable\(cn\) && \(/);
  assert.match(credits, /\{canEdit && usable\(vc\) && \(<>/);
  const periods = read('src/components/finance/FiscalPeriodManager.tsx');
  assert.match(periods, /const canClose = CLOSE_ROLES\.includes\(useCurrentRole\(\)\)/);
  assert.match(periods, /\{lockDate && canClose && \(/);
  assert.match(periods, /!p\.isLocked && canClose && \(/);
  assert.match(periods, /\{canClose && <div className="space-y-3">/);
  assert.doesNotMatch(periods, /canWrite/);
  const statements = read('src/components/sales/EmailStatementsButton.tsx');
  assert.match(statements, /if \(!workspaceId \|\| role === 'viewer'\) return null;/);
  const dunning = read('src/components/reporting/DunningLettersReportView.tsx');
  assert.match(dunning, /\{canSendEmail && \(/);
});

test('Document, email and journal dialogs cannot close or submit twice while saving', () => {
  for (const [file, flag, fn] of [
    ['src/components/sales/InvoiceModal.tsx', 'isSubmitting', 'requestClose'],
    ['src/components/purchases/BillModal.tsx', 'isSubmitting', 'requestClose'],
    ['src/components/ledger/JournalEntryModal.tsx', 'savingEntry', 'requestClose'],
  ] as const) {
    const source = read(file);
    assert.match(source, new RegExp(`const ${fn} = \\(\\) => \\{\\n\\s*if \\(${flag}\\) return;`), `${file} blocks close while saving`);
  }
  assert.match(read('src/components/sales/EstimatesView.tsx'), /const closeCreateEstimate = \(\) => \{ if \(!isSubmitting\) guardedCloseCreateEstimate\(\); \};/);
  const credits = read('src/components/finance/CreditNotesView.tsx');
  assert.match(credits, /const closeCreateModal = \(\) => \{ if \(!saving\) guardedCreateClose\(\); \};/);
  assert.match(read('src/components/sales/EstimatesView.tsx'), /if \(isSubmitting\) return;/);
  assert.match(read('src/components/sales/InvoiceEmailDialog.tsx'), /const requestClose = \(\) => \{ if \(!busy\) guardedClose\(\); \};/);
  assert.match(read('src/components/sales/InvoiceEmailDialog.tsx'), /const send = async \(\) => \{\n\s*if \(busy\) return;/);
  assert.match(read('src/components/ledger/JournalEntryModal.tsx'), /if \(savingEntry\) return;/);
  const opening = read('src/components/common/OpeningDocumentsDialog.tsx');
  assert.match(opening, /const requestClose = \(\) => \{ if \(!busy\) guardedClose\(\); \};/);
  const journal = read('src/components/ledger/JournalView.tsx');
  assert.match(journal, /disabled=\{[^\n]*reversingBusy\}/);
  assert.match(journal, /if \(reversingBusy\) return; setReversingBusy\(true\);/);
});

test('Document, email and journal amounts keep their currency and closed periods explain refusals', () => {
  const estimates = read('src/components/sales/EstimatesView.tsx');
  assert.match(estimates, /placeholder=\{formatDecimal\(0, workspaceCurrency\)\}/);
  const opening = read('src/components/common/PartyOpeningBalance.tsx');
  assert.match(opening, /placeholder=\{formatDecimal\(0, currency\)\}/);
  assert.match(opening, /const add = async \(\) => \{\n\s*if \(busy\) return;/);
  const journal = read('src/components/ledger/JournalEntryModal.tsx');
  assert.match(journal, /if \(isLocked\) \{/);
  assert.match(journal, /ledgerPeriodSealedCannotModify/);
  const hold = read('src/components/common/AttachmentsPanel.tsx');
  assert.match(hold, /aria-busy=\{isRemoving\}/);
  const timeline = read('src/components/sales/CustomerActivityTimeline.tsx');
  assert.match(timeline, /emailLogStatus === 'failed'/);
  assert.match(timeline, /emailLogStatus === 'loading'/);
});
