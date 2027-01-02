/**
 * Guard tests for the eight Appwalk report screen faults (phone, tablet and small desktop).
 * Each test pins the visible fix so a later change cannot bring the fault back.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RecordPage } from '../components/common/RecordPage';
import DocumentLineEditor from '../components/common/DocumentLineEditor';
import { InvoiceRowActions } from '../areas/sales/ui/InvoiceRowActions';
import { invoiceDuePhrase } from '../components/sales/salesColumns';
import { screenStrings } from '../locales/areas/screen-strings';
import { registerBrowserWorkspacePrefs } from '../lib/workspacePrefs';
import { addDaysYMD } from '../lib/calendarDate';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';

afterEach(() => {
  cleanup();
  registerBrowserWorkspacePrefs(null);
});

function readSource(path: string): string {
  return fs.readFileSync(path, 'utf8');
}

function luminance(hex: string): number {
  const rgb = hex.replace('#', '');
  return [0, 2, 4].map(index => parseInt(rgb.slice(index, index + 2), 16) / 255)
    .map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
}

function contrastRatio(foreground: string, background: string): number {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

function tintOver(foreground: string, background: string, alpha: number): string {
  const fg = foreground.replace('#', '');
  const bg = background.replace('#', '');
  const parts = [0, 2, 4].map(index => Math.round(
    alpha * parseInt(fg.slice(index, index + 2), 16) + (1 - alpha) * parseInt(bg.slice(index, index + 2), 16),
  ));
  return `#${parts.map(value => value.toString(16).padStart(2, '0')).join('')}`;
}

test('fault 1: tablet bottom menu sits above the 32px status bar', () => {
  const nav = readSource('src/components/layout/BottomNav.tsx');
  const statusBar = readSource('src/components/layout/StatusBar.tsx');
  assert.match(statusBar, /hidden md:flex h-8/, 'the status bar is 32px tall from the tablet breakpoint');
  assert.match(nav, /lg:hidden fixed bottom-0 md:bottom-8/, 'the bottom menu starts at the top edge of the status bar on a tablet');
});

test('fault 2: record header wraps its action buttons and keeps the title width', () => {
  render(
    <RecordPage
      backLabel="Back"
      onBack={() => {}}
      title={`Invoice for ${'A very long customer name '.repeat(2)}`}
      secondaryActions={<><button type="button">Edit</button><button type="button">Email</button><button type="button">Download PDF</button></>}
    />,
  );
  const heading = screen.getByRole('heading');
  const titleBlock = heading.parentElement?.parentElement;
  assert.match(titleBlock?.parentElement?.className || '', /lg:flex-wrap/);
  assert.match(titleBlock?.className || '', /min-w-0/);
  assert.match(titleBlock?.className || '', /lg:shrink-0/);
});

test('fault 3: the shell reserves a clear strip for the floating Ask Flo button at every breakpoint', () => {
  const layout = readSource('src/core/layout/RootLayout.tsx');
  const css = readSource('src/index.css');
  const flo = readSource('src/components/intelligence/FloatingAssistant.tsx');
  assert.match(flo, /bottom-20 md:bottom-28 lg:bottom-20/, 'the launcher positions match the reserve values');
  assert.match(layout, /canUseAssistant && <div aria-hidden="true" data-flo-reserve className="h-\[var\(--flo-reserve\)\] print:hidden" \/>/,
    'the shared scroll content ends with a spacer only while Ask Flo can float');
  assert.doesNotMatch(css, /#main-content\.has-flo-reserve\s*>\s*\[data-flo-reserve\]\s*\{[^}]*height:\s*0\b/,
    'the shared spacer keeps its real height instead of collapsing to zero');
  const base = css.match(/:root\s*\{\s*--flo-reserve:\s*([0-9.]+)rem;/);
  const wide = css.match(/@media \(min-width: 1024px\)\s*\{\s*:root\s*\{\s*--flo-reserve:\s*([0-9.]+)rem;/);
  assert.ok(base && wide, 'the reserve is defined for small screens and desktop');
  // 80px bottom offset + 44px button + 12px gap - 64px phone nav = 72px; on desktop - 32px status bar = 104px.
  assert.ok(Number(base[1]) * 16 >= 72, 'phone and tablet reserve clears the launcher above the bottom navigation');
  assert.ok(Number(wide[1]) * 16 >= 104, 'desktop reserve clears the launcher above the status bar');
});

test('fault 4: the invoice row actions bin opens in a fixed menu and Escape closes it', () => {
  const actions = [
    { key: 'download', label: 'Download PDF', onSelect: () => {} },
    { key: 'void', label: 'Void invoice', danger: true, onSelect: () => {} },
  ];
  const { container } = render(<InvoiceRowActions moreLabel="More actions" actions={actions} />);
  assert.equal(container.querySelector('button[title="Void invoice"]'), null, 'the bin is not clipped in the row itself');
  const trigger = screen.getByRole('button', { name: 'More actions' });
  fireEvent.click(trigger);
  const menu = screen.getByRole('menu', { name: 'More actions' });
  assert.equal(menu.style.position, 'fixed', 'the menu escapes the table clipping box');
  assert.ok(screen.getByRole('menuitem', { name: 'Void invoice' }));
  fireEvent.keyDown(menu, { key: 'Escape' });
  assert.equal(screen.queryByRole('menu'), null);
});

test('fault 5: cs-CZ amount keeps its own auto column in the shared invoice line editor', () => {
  const account = makeChartAccount({ id: 'acc-sales', code: '4000', name: 'Sales', type: 'revenue' });
  setComponentWorkspace('owner');
  registerBrowserWorkspacePrefs(() => ({ moneyDisplay: { locale: 'cs-CZ' } }));
  const { container } = render(
    <DocumentLineEditor
      side="invoice"
      lines={[{ id: 'line-1', description: 'Design', quantity: 1, rateCents: 0, amountCents: 0, accountId: account.id }]}
      onChange={() => {}}
      createLine={() => ({ id: 'line-2', description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: account.id })}
      accounts={[account]}
      currency="USD"
      date="2026-12-31"
    />,
  );
  const grid = container.querySelector('#inv-item-desc-0')?.closest('.grid');
  assert.match(grid?.className || '', /md:grid-cols-\[repeat\(10,minmax\(0,1fr\)\)_auto_auto\]/,
    'the amount and bin columns size to their content instead of one narrow share');
  const amount = container.querySelector('.whitespace-nowrap.font-mono');
  assert.ok(amount, 'the amount does not wrap');
  assert.match(amount!.textContent || '', /0,00\s*US\$/);
});

test('fault 6: every invoice status has a translated label without an underscore in each language', () => {
  const keys = [
    'sales.status.draft', 'sales.status.sent', 'sales.status.pending', 'sales.status.overdue', 'sales.status.paid',
    'sales.status.partially_paid', 'sales.status.void', 'sales.status.written_off', 'sales.status.rejected', 'sales.status.cancelled',
  ] as const;
  for (const language of ['en', 'he', 'es'] as const) {
    for (const key of keys) {
      const label = screenStrings.t(key, undefined, language);
      assert.ok(label && label !== key && !label.includes('_'), `${language} has a label for ${key}`);
    }
  }
});

test('fault 7: light warning text meets 4.5:1 on its own banner and Export backup button tint', () => {
  const css = readSource('src/index.css');
  const lightBlock = css.match(/\.light\s*\{([^}]*)\}/)?.[1] || '';
  const token = (name: string) => lightBlock.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];
  const warn = token('warn');
  const surface = token('surface');
  assert.ok(warn && surface, 'the light warning and surface colours are defined');
  const banner = tintOver(warn!, surface!, 0.1);
  const button = tintOver(warn!, banner, 0.2);
  const hover = tintOver(warn!, banner, 0.3);
  for (const background of [banner, button, hover]) {
    const ratio = contrastRatio(warn!, background);
    assert.ok(ratio >= 4.5, `light warning on ${background} is ${ratio.toFixed(2)}:1`);
  }
});

test('fault 8: an invoice due today says Due today and never 0 T-Days Left', () => {
  const today = new Date(2026, 11, 31, 12, 0, 0);
  const dueToday = invoiceDuePhrase('2026-12-31', today);
  assert.deepEqual(dueToday, { overdue: false, text: 'Due today' });
  const tomorrow = invoiceDuePhrase(addDaysYMD('2026-12-31', 1), today);
  assert.equal(tomorrow?.text, 'Due in 1 day');
  assert.doesNotMatch(dueToday?.text || '', /T-Days|0 T-Days Left/);
});
