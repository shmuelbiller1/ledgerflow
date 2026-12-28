/**
 * Area walk #5 guard: Payments, Payouts and Flo real-fault ratchets.
 *
 * Each check keeps today's remaining offenders as an exact set. Fixing one means removing it
 * from the set here; adding a new offender fails.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { countByFile, exists, filesWhere, read, walk } from './helpers/areaWalkGuard';

const areaFiles = [...new Set([
  ...walk('src/components/intelligence'),
  'src/components/ledger/PreparedWork.tsx',
  'src/components/ledger/AgentQuestions.tsx',
  'src/components/ledger/SandboxReviewView.tsx',
  'src/components/platform/settings/RecordingChoice.tsx',
  'src/components/platform/settings/OnlinePaymentsSettings.tsx',
  'src/components/sales/CustomerPortalPage.tsx',
  'src/components/sales/CustomerPortalLink.tsx',
  'src/components/sales/PublicInvoicePage.tsx',
  'src/components/sales/ReceivePaymentModal.tsx',
  'src/components/sales/EstimateDepositDialog.tsx',
  'src/areas/sales/ui/ReturnedPaymentDialog.tsx',
  'src/components/banking/MakeDepositDialog.tsx',
  'src/components/common/UnappliedPayments.tsx',
  'src/components/common/PartyProfilePanel.tsx',
  'src/components/finance/CreditActionDialog.tsx',
  'src/components/finance/ApplyCreditsButton.tsx',
  'src/components/finance/PaymentsView.tsx',
  'src/components/purchases/PaymentRunDialog.tsx',
  'src/components/ui/BulkPaymentDialog.tsx',
])].filter(exists);

/** Waiting controls in Payments/Payouts/Flo that still lack aria-busy. Only shrinks. */
const WAITING_LEFTOVERS: Record<string, number> = {};

/** Scrollable lists without keyboard reach. Only shrinks. */
const SCROLL_LEFTOVERS: Record<string, number> = {};

test('Payments/Payouts/Flo waiting controls: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(areaFiles, source => [...source.matchAll(/<button\b(?:=>|[^>])*>/g)]
    .filter(match => /disabled=\{[^}]*(busy|saving|loading|submitting|isPaying|working|pending)/i.test(match[0]) && !/aria-busy/.test(match[0]))
    .length);
  assert.deepEqual(leftovers, WAITING_LEFTOVERS);
});

test('Payments/Payouts/Flo scrollable lists are keyboard reachable: exact leftovers that can only shrink', () => {
  const leftovers = countByFile(areaFiles, source => [...source.matchAll(/<[a-zA-Z][^>]*\boverflow-y-auto\b[^>]*>/g)]
    .filter(match => !/tabIndex=\{?0\}?|tabIndex:\s*0/.test(match[0])).length);
  assert.deepEqual(leftovers, SCROLL_LEFTOVERS);
});

test('Payments/Payouts/Flo dialogs use the shared focus owner: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(areaFiles, (source, file) => file.endsWith('.tsx') && /role=["']dialog["']/.test(source) && !/useDialog\(/.test(source));
  assert.deepEqual(leftovers, []);
  const hook = read('src/hooks/useDialog.ts');
  assert.match(hook, /e\.key !== 'Tab'/, 'useDialog handles Tab');
  assert.match(hook, /document\.activeElement === last[\s\S]*first\.focus\(\)/, 'Tab at the last control returns to the first');
  assert.match(hook, /document\.activeElement === first[\s\S]*last\.focus\(\)/, 'Shift+Tab at the first control returns to the last');
});

test('Payments/Payouts/Flo hard-coded 0.00 money placeholders: exact leftovers that can only shrink', () => {
  const leftovers = filesWhere(areaFiles, source => /placeholder="0\.00"/.test(source));
  assert.deepEqual(leftovers, []);
});

test('Flo prepared-work controls stay behind the shared writer role gate', () => {
  for (const file of [
    'src/components/ledger/PreparedWork.tsx',
    'src/components/ledger/AgentQuestions.tsx',
    'src/components/ledger/SandboxReviewView.tsx',
    'src/components/intelligence/RuleOffers.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /const canWrite = hasRoleAtLeast\(useCurrentRole\(\), 'bookkeeper'\)/, `${file} uses the writer role gate`);
  }
  const prepared = read('src/components/ledger/PreparedWork.tsx');
  assert.match(prepared, /\{!canWrite[\s\S]*Only owners, accountants and bookkeepers can accept or answer prepared work\./);
  assert.match(read('src/components/ledger/AgentQuestions.tsx'), /if \(!canWrite\) return <p role="status"/);
  assert.match(read('src/components/ledger/AgentQuestions.tsx'), /if \(!canWrite\) return;\n\s{4}let on = true;/);
  assert.match(read('src/components/ledger/SandboxReviewView.tsx'), /if \(!canWrite\) return <p role="status"/);
  assert.match(read('src/components/intelligence/RuleOffers.tsx'), /if \(!canWrite \|\| answered === 'no' \|\| !workspaceId\) return null;/);
});

test('Saving dialogs cannot close or submit twice and say they are busy', () => {
  const pairs: Array<[string, string, string]> = [
    ['src/components/ui/BulkPaymentDialog.tsx', 'saving', 'submit'],
    ['src/components/sales/EstimateDepositDialog.tsx', 'saving', 'save'],
    ['src/components/finance/CreditActionDialog.tsx', 'busy', 'submit'],
    ['src/components/purchases/PaymentRunDialog.tsx', 'saving', 'sendPayoutRun'],
    ['src/components/intelligence/FloFeedbackDialog.tsx', 'busy', 'submit'],
  ];
  for (const [file, flag, action] of pairs) {
    const source = read(file);
    assert.match(source, new RegExp(`const requestClose = \\(\\) => \\{ (?:if \\(!${flag}\\) guardedClose\\(\\);|if \\(${flag}\\) return; guardedClose\\(\\);|if \\(${flag}\\) return; onClose\\(\\);) \\};|const close = \\(\\) => \\{ (?:if \\(!${flag}\\) guardedClose\\(\\);|if \\(${flag}\\) return; guardedClose\\(\\);|if \\(${flag}\\) return; onClose\\(\\);) \\};`), `${file} blocks close while ${flag}`);
    assert.match(source, new RegExp(`if \\([^\\n]*${flag}[^\\n]*\\) return;`), `${file} blocks a second ${action}`);
    assert.match(source, new RegExp(`disabled=\\{${flag}\\}`), `${file} disables a closing control while ${flag}`);
  }
  const receive = read('src/components/sales/ReceivePaymentModal.tsx');
  assert.match(receive, /if \(isSubmitting\) return;/);
  assert.match(receive, /const requestClose = \(\) => \{ if \(!isSubmitting\) guardedClose\(\); \};/);
  const run = read('src/components/purchases/PaymentRunDialog.tsx');
  assert.match(run, /const sendPayoutRun = async \(run: PayoutRun\) => \{\n\s{4}if \(saving\) return;/);
  const highRisk = read('src/components/intelligence/FloDraftSteps.tsx');
  assert.match(highRisk, /useDialog\(\(\) => \{ if \(!busy\) onClose\(\); \}\);/);
});

test('Payments keep document amounts in their own currency and trim search text', () => {
  const portal = read('src/components/sales/CustomerPortalPage.tsx');
  assert.match(portal, /data\.invoices\.filter\(inv => inv\.currency === data\.currency\)/);
  assert.match(portal, /billedInvoices\.reduce\(\(sum, inv\) => sum \+ inv\.totalCents, 0\)/);
  assert.match(portal, /billedInvoices\.reduce\(\(sum, inv\) => sum \+ Math\.max\(0, inv\.totalCents - inv\.dueCents\), 0\)/);
  assert.match(portal, /customerPortalPage\.otherCurrenciesNotIncluded/);
  const receive = read('src/components/sales/ReceivePaymentModal.tsx');
  assert.match(receive, /openDocs\.reduce\(\(sum, doc\) => doc\.currency === payCurrency \? sum \+ minorIn\(allocationsMap\[doc\.id\] \|\| '', currencyDigits\(doc\.currency\)\) : sum, 0\)/);
  assert.match(receive, /amountCents: minorIn\(allocationsMap\[doc\.id\] \|\| '', currencyDigits\(doc\.currency\)\)/);
  assert.match(receive, /disabled=\{Boolean\(payDoc\) && docItem\.currency !== payCurrency\}/);
  assert.match(receive, /\{docItem\.currency\}<\/span>/);
  const publicInvoice = read('src/components/sales/PublicInvoicePage.tsx');
  assert.match(publicInvoice, /if \(!invoice \|\| payingRef\.current\) return;/);
  assert.match(publicInvoice, /aria-busy=\{paying === 'card'\}/);
  assert.match(publicInvoice, /aria-busy=\{paying === 'ach'\}/);
  const unapplied = read('src/components/common/UnappliedPayments.tsx');
  assert.match(unapplied, /placeholder=\{formatDecimal\(0, currency\)\}/);
  const payments = read('src/components/finance/PaymentsView.tsx');
  assert.match(payments, /const term = searchTerm\.trim\(\)\.toLowerCase\(\)/);
});

test('Flo keeps useful loading and error states with a retry path', () => {
  const drafts = read('src/components/intelligence/FloDraftSteps.tsx');
  assert.match(drafts, /if \(!loaded\) return <p role="status"[^>]*>\{t\('Loading…'\)\}<\/p>;/);
  assert.match(drafts, /setLoaded\(true\)/);
  const memory = read('src/components/intelligence/FloMemorySettings.tsx');
  assert.match(memory, /const loading = open && !memory && !error;/);
  assert.match(memory, /\{loading && <p role="status">\{t\('Loading…'\)\}<\/p>\}/);
  assert.match(memory, /role="alert"[\s\S]*setTick\(t => t \+ 1\)/);
  const data = read('src/components/intelligence/FloDataSettings.tsx');
  assert.match(data, /\{loading && !options && !error && !loadFailed && <p role="status">\{t\('Loading…'\)\}<\/p>\}/);
  assert.match(data, /role="alert"[\s\S]*setLoadFailed\(false\); void load\(\)/);
});
