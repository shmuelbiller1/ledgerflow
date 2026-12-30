/**
 * #1333 P1.5 source guard: visible focus, keyboard-reachable controls, dialog focus ownership,
 * phone touch targets and loading text.
 *
 * The shared CSS ring covers native controls; this guard makes sure new custom controls are real
 * keyboard controls, every explicit dialog uses useDialog (focus trap, Escape and focus return),
 * shared busy controls say what is happening, and the remaining raw waiting buttons stay in an
 * exact leftover set that can only shrink. Rendered keyboard/focus behaviour stays covered by
 * use-dialog.test.tsx, theme-contrast-pairs.test.ts and the component tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parseLeftoverCounts, sourceFiles } from './helpers/sourceGuard';

const ROOT = process.cwd();
const CSS = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
const DIALOG_HOOK = fs.readFileSync(path.join(ROOT, 'src/hooks/useDialog.ts'), 'utf8');

const INTERACTIVE_ROLES = new Set(['button', 'switch', 'tab', 'option', 'menuitem', 'checkbox', 'radio']);
const NATIVE_INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'label', 'option']);

function attr(open: ts.JsxOpeningLikeElement, name: string, source: ts.SourceFile) {
  return open.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === name,
  );
}

function attrValue(a: ts.JsxAttribute | undefined, source: ts.SourceFile): string {
  if (!a?.initializer) return '';
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  if (ts.isJsxExpression(a.initializer) && a.initializer.expression) return a.initializer.expression.getText(source);
  return '';
}

function hasSpread(open: ts.JsxOpeningLikeElement, needle: string, source: ts.SourceFile): boolean {
  return open.attributes.properties.some(
    p => ts.isJsxSpreadAttribute(p) && p.expression.getText(source).includes(needle),
  );
}

function hasNativeDescendant(node: ts.Node, source: ts.SourceFile): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (n !== node && (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))) {
      const open = ts.isJsxElement(n) ? n.openingElement : n;
      if (NATIVE_INTERACTIVE.has(open.tagName.getText(source))) {
        found = true;
        return;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

const WORDS = /\b(loadingText|Loader2|LoaderCircle|Loader|animate-spin|\.\.\.|…)/;
const LOADING_TEXT = /loading|saving|pending|submitting|working|processing|approving|recording|restoring|migrating|repeating|refreshing|sending|deleting|updating|creating|converting|importing|exporting|uploading|syncing|computing|generating|building|running|applying|thinking/i;
const PENDING_STATE = /busy|loading|saving|pending|submitting|working|inflight|running|processing|approving|recording|restoring|migrating|repeating/i;
// A visible busy word may live in the locale table (for example "Reversing…"), not in the source string.
const BUSY_KEYS = new Set<string>();
for (const name of fs.readdirSync(path.join(ROOT, 'src/locales/en'))) {
  if (!name.endsWith('.json')) continue;
  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/en', name), 'utf8')) as Record<string, unknown>;
  for (const [key, value] of Object.entries(rows)) if (typeof value === 'string' && /(?:…|\.\.\.)$/.test(value)) BUSY_KEYS.add(key);
}
function referencesBusyKey(markup: string): boolean {
  for (const match of markup.matchAll(/['"]([A-Za-z][\w.-]*)['"]/g)) {
    if (BUSY_KEYS.has(match[1])) return true;
  }
  return false;
}

function scanSources() {
  const asyncButtonNoText: string[] = [];
  const busyNoText: string[] = [];
  const spinnerNoText: string[] = [];
  const dialogs: string[] = [];
  const dialogsWithoutTrap: string[] = [];
  const clickableNoKeyboard: string[] = [];
  const pendingNoText: Record<string, number> = {};

  for (const full of sourceFiles(ROOT, ['src/components', 'src/areas'], { skipDirs: [], skipTests: false })) {
    const file = path.relative(ROOT, full).split(path.sep).join('/');
    const text = fs.readFileSync(full, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;

    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = open.tagName.getText(source);
        const role = attrValue(attr(open, 'role', source), source);
        const line = lineOf(open);

        if (role === 'dialog' || attr(open, 'aria-modal', source)) {
          dialogs.push(`${file}:${line}`);
          if (!/\buseDialog\b/.test(text)) dialogsWithoutTrap.push(`${file}:${line}`);
        }

        if (tag === 'AsyncButton' && attr(open, 'loading', source) && !attr(open, 'loadingText', source)) {
          asyncButtonNoText.push(`${file}:${line}`);
        }

        if (tag === 'button') {
          const disabled = attrValue(attr(open, 'disabled', source), source);
          const busyAttr = attr(open, 'aria-busy', source);
          const busyValue = attrValue(busyAttr, source).trim();
          // a button that only waits marks itself aria-busy=false; it is not doing the work and needs no loading word
          const declaredBusy = Boolean(busyAttr) && busyValue !== 'false';
          const waitsOnly = Boolean(busyAttr) && busyValue === 'false';
          const markup = node.getText(source);
          const withoutClasses = markup.replace(/className="[^"]*"/g, '');
          // A title hint is not visible text; only the button's own content can say what it is doing.
          const withoutTitle = withoutClasses.replace(/\btitle=\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
          const hasLoadingText = WORDS.test(withoutTitle) || LOADING_TEXT.test(withoutTitle) || referencesBusyKey(withoutTitle);
          if (declaredBusy && !hasLoadingText) busyNoText.push(`${file}:${line}`);
          if (/animate-spin|Loader/.test(markup) && !hasLoadingText) spinnerNoText.push(`${file}:${line}`);
          if (PENDING_STATE.test(disabled) && !hasLoadingText && !waitsOnly) {
            pendingNoText[file] = (pendingNoText[file] ?? 0) + 1;
          }
        }

        if (/^[a-z][a-z0-9-]*$/.test(tag) && !NATIVE_INTERACTIVE.has(tag)) {
          const onClick = attrValue(attr(open, 'onClick', source), source);
          const hidden = attrValue(attr(open, 'aria-hidden', source), source);
          const tab = attrValue(attr(open, 'tabIndex', source), source) || attrValue(attr(open, 'tabindex', source), source);
          const key = Boolean(attr(open, 'onKeyDown', source) || attr(open, 'onKeyUp', source) || attr(open, 'onKeyPress', source));
          const pureStop = /^\(?\s*\w*\s*\)?\s*=>\s*\{?\s*\w+\.stopPropagation\(\);?\s*\}?$/.test(onClick.trim());
          const tabbable = tab !== '' && tab !== '-1' && tab !== '{-1}';
          const pointerConvenience = hidden === 'true' || role === 'presentation' || pureStop
            || hasSpread(open, 'rowKeyboardProps', source) || hasNativeDescendant(node, source);
          if (onClick && !pointerConvenience) {
            const keyboardControl = INTERACTIVE_ROLES.has(role) && tabbable && key;
            if (!keyboardControl) clickableNoKeyboard.push(`${file}:${line} <${tag}${role ? ` role="${role}"` : ''}>`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  const sortedPending = Object.fromEntries(
    Object.entries(pendingNoText).sort(([a], [b]) => a.localeCompare(b)),
  );
  return { asyncButtonNoText, busyNoText, spinnerNoText, dialogs, dialogsWithoutTrap, clickableNoKeyboard, pendingNoText: sortedPending };
}

const scan = scanSources();

test('focus ring, focus tokens and reduced motion stay in the shared CSS for both themes', () => {
  assert.match(
    CSS,
    /:where\(a, button, input, select, textarea, summary, \[tabindex\], \[role="button"\], \[role="switch"\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\)\s*!important/s,
    'every native control and custom button/switch gets the shared visible focus ring',
  );
  assert.match(CSS, /html\.high-contrast :where\(a, button, input, select, textarea, summary, \[tabindex\], \[role="button"\], \[role="switch"\]\):focus-visible\s*\{[^}]*outline-width:\s*3px\s*!important/s);
  const focusTokens = CSS.match(/--focus:\s*#[0-9A-Fa-f]{6}/g) ?? [];
  assert.ok(focusTokens.length >= 4, `light, dark and high-contrast themes define --focus (found ${focusTokens.length})`);
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?animation-duration:\s*0\.01ms\s*!important/);
});

test('phone width keeps 44px targets for controls and standalone links', () => {
  assert.match(
    CSS,
    /@media \(max-width: 767px\)\s*\{[\s\S]*?button, \[role="button"\], summary, select, textarea, input:not\(\[type="hidden"\]\)\s*\{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px;/s,
    'buttons, disclosures and form fields keep the phone 44px target',
  );
  assert.match(
    CSS,
    /\[data-report-view\] a\[href\]:not\(\.sr-only\):is\(:not\(p a\), \.block, \.inline-block, \.flex, \.inline-flex\),\s*\.single-link\s*\{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px;/s,
    'standalone report and .single-link targets outside prose keep the phone 44px target',
  );
});

test('every clickable custom control is keyboard reachable with a visible ring', () => {
  assert.deepEqual(
    scan.clickableNoKeyboard,
    [],
    'give new clickable controls a native button/link, or role + tabIndex + key handler; decorative backdrops use aria-hidden or role="presentation"',
  );
});

test('every explicit dialog uses useDialog so focus is trapped and returned', () => {
  assert.ok(scan.dialogs.length > 0, 'the scan still finds explicit dialogs');
  assert.deepEqual(scan.dialogsWithoutTrap, [], 'do not hand-roll role="dialog": use useDialog for trap, Escape and focus return');
  assert.match(DIALOG_HOOK, /previousFocus/, 'useDialog records the opener');
  assert.match(DIALOG_HOOK, /previous\.focus\(\)/, 'useDialog returns focus on close');
  assert.match(DIALOG_HOOK, /e\.key !== 'Tab'/, 'useDialog keeps Tab inside the dialog');
});

test('shared busy controls and aria-busy buttons say what is happening', () => {
  assert.deepEqual(scan.asyncButtonNoText, [], 'every AsyncButton with loading must pass loadingText');
  assert.deepEqual(scan.busyNoText, [], 'every button with aria-busy must show loading text, not only a disabled label');
  assert.deepEqual(scan.spinnerNoText, [], 'a spinner without loading text does not tell the person what is happening');
});

test('raw waiting buttons without loading text stay in an exact leftover set that can only shrink', () => {
  // Current leftovers on main (file:count). Fix a control and shrink its line; never add a line.
  const expected = parseLeftoverCounts(`
src/areas/accounting/ui/AccountQuestion.tsx:2
src/areas/platform/ui/PlatformAdmins.tsx:1
src/areas/work/ui/ProjectActivities.tsx:2
src/components/common/CurrencyDefaultNote.tsx:3
src/components/common/DimensionValueActions.tsx:6
src/components/common/PartyRowActions.tsx:1
src/components/common/RecordNotesPanel.tsx:3
src/components/finance/LoansView.tsx:3
src/components/forensics/WhoDidWhat.tsx:4
src/components/ledger/AccountantDesk.tsx:4
src/components/ledger/SandboxStepDialogs.tsx:1
src/components/platform/AdminOperationsPanel.tsx:14
src/components/platform/ApiHubIntegrations.tsx:1
src/components/platform/ApiHubWebhooks.tsx:4
src/components/platform/settings/BrandingProfilesSettings.tsx:1
src/components/platform/settings/ConnectionKeyCard.tsx:1
src/components/platform/settings/CustomFieldsSettings.tsx:2
src/components/platform/settings/FactsSettings.tsx:4
src/components/platform/settings/MoveHomeCurrency.tsx:1
src/components/platform/settings/PriceListsSettings.tsx:2
src/components/platform/settings/RememberedChoices.tsx:2
src/components/platform/settings/RequiredLabelRules.tsx:1
src/components/platform/settings/ResetLayoutPanel.tsx:1
src/components/platform/settings/RuleRecordAlone.tsx:2
src/components/platform/settings/SalesRepsSettings.tsx:2
src/components/platform/settings/ScheduledReportsSettings.tsx:2
src/components/platform/settings/StagesSettings.tsx:1
src/components/platform/settings/TagsSettings.tsx:2
src/components/public/FreeInvoiceMaker.tsx:2
src/components/sales/CreditLimitRefusalPanel.tsx:1
src/components/support/FeedbackWidget.tsx:5
src/components/transactions/EntryLinks.tsx:3
  `);
  assert.deepEqual(
    scan.pendingNoText,
    expected,
    'waiting buttons without loading text changed. Add loading text to new controls; when fixing an old one, shrink this exact set instead of raising it.',
  );
});
