/**
 * C-52: the C-3/C-4 contract for the tax screens — every control a person can reach has an
 * accessible name a screen reader can say, every control is focusable from the keyboard, and
 * axe finds no critical/serious violation. Shared by the per-screen C-52 tests.
 */
import assert from 'node:assert/strict';
import axe from 'axe-core';

/** The name assistive technology would announce: aria-label, aria-labelledby, then label/text. */
export function accessibleName(el: Element): string {
  const label = el.getAttribute('aria-label');
  if (label && label.trim()) return label.trim();
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map(id => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
    if (text) return text;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    if (el.id) {
      const explicit = el.ownerDocument.querySelector(`label[for="${el.id}"]`);
      if (explicit?.textContent?.trim()) return explicit.textContent.trim();
    }
    const wrapping = el.closest('label');
    if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
    if (el instanceof HTMLInputElement && (el.type === 'button' || el.type === 'submit' || el.type === 'reset') && el.value.trim()) return el.value.trim();
  }
  return (el.textContent ?? '').trim();
}

/** Every focusable control under `root` that a screen reader would hear as an unnamed button/input. */
export function unnamedInteractives(root: HTMLElement): string[] {
  const unnamed: string[] = [];
  for (const el of root.querySelectorAll('button, select, input, a[href], [role="button"], [role="link"], [tabindex]')) {
    if (el instanceof HTMLElement && el.tabIndex < 0) continue; // hidden from the tab order on purpose
    if (!accessibleName(el)) unnamed.push(el.outerHTML.slice(0, 160));
  }
  return unnamed;
}

/**
 * Keyboard reach: every *enabled* control sits in the real Tab order and takes focus (native
 * Tab/Enter/Space behaviour, C-4). Disabled controls are unreachable by design — the contract is
 * about what a person can operate. A roving tablist (ARIA tabs: one tabbable tab, the rest
 * `tabindex=-1`, arrow/Home/End move between them) is one keyboard stop by design, so a tab is
 * accepted when its list keeps a tabbable tab for the roster.
 */
export function assertKeyboardReachable(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>('button, select, input, a[href]')) {
    if ('disabled' in el && (el as HTMLButtonElement).disabled) continue;
    if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
    const rovingTab = el.getAttribute('role') === 'tab'
      && el.tabIndex < 0
      && !!el.closest('[role="tablist"]')
      && Array.from(el.closest('[role="tablist"]')!.querySelectorAll('[role="tab"]'))
        .some(tab => (tab as HTMLElement).tabIndex >= 0);
    if (rovingTab) continue;
    // A negative tabindex still answers .focus() while the browser's Tab order can never land
    // there — the false assurance this contract exists to prevent (Codex P1 on #1201).
    assert.ok(el.tabIndex >= 0, `the Tab order skips this control (tabindex=${el.tabIndex}): ${el.outerHTML.slice(0, 120)}`);
    el.focus();
    assert.equal(document.activeElement, el, `the keyboard must reach: ${el.outerHTML.slice(0, 120)}`);
  }
}

/** Every table carries a caption, so a screen reader hears a name instead of "table". */
export function assertTablesNamed(root: HTMLElement): void {
  const tables = root.querySelectorAll('table');
  assert.ok(tables.length > 0, 'the screen renders its tables');
  for (const table of tables) {
    const caption = table.querySelector('caption')?.textContent?.trim();
    assert.ok(caption, `table without an accessible name: ${table.outerHTML.slice(0, 120)}`);
  }
}

/**
 * The whole C-3/C-4 contract in one call: named controls, keyboard reach, captioned tables
 * (when the screen has any) and zero critical/serious axe findings. One home for the sequence
 * so per-screen tests share it instead of restating it (Sonar new-code duplication).
 */
export async function assertScreenContract(
  view: { container: HTMLElement },
  label: string,
  options: { tables?: boolean } = {},
): Promise<void> {
  assert.deepEqual(unnamedInteractives(view.container), []);
  assertKeyboardReachable(view.container);
  if (options.tables !== false) assertTablesNamed(view.container);
  await assertNoSeriousAxeViolations(view.container, label);
}

/** Zero critical/serious axe violations (jsdom cannot do colour contrast — that runs in Playwright). */
export async function assertNoSeriousAxeViolations(container: HTMLElement, label: string): Promise<void> {
  const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  const severe = results.violations.filter(v => v.impact === 'critical' || v.impact === 'serious');
  assert.deepEqual(
    severe.map(v => `${v.id} (${v.impact}): ${v.nodes.map(n => n.html).join(' | ')}`),
    [],
    `Unexpected critical/serious axe violations on ${label}`,
  );
}
