import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Sidebar from '../components/layout/Sidebar';
import { APP_TABS } from '../config/registry';
import { TOOL_TOPICS } from '../ui/toolTopics';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { ChartAccount, Project } from '../types';

const accounts = [
  { id: 'a1', name: 'Checking', type: 'asset', category: 'Cash', balanceCents: 120000 },
] as ChartAccount[];

beforeEach(() => {
  setComponentWorkspace('owner');
  useAuthStore.setState({ isAdmin: true });
  useUIStore.setState({ language: 'en', activeTab: 'dashboard', isProMode: false, developerMode: true });
  useLedgerStore.setState({ accounts, projects: [] });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem('ledgerflow:all-tools-topics:v1');
  document.documentElement.dir = 'ltr';
});

function sidebar(activeTab = 'dashboard') {
  return <Sidebar activeTab={activeTab as never} setActiveTab={() => {}} onLogout={() => {}} projects={[]}
    onNewProject={() => {}} workspaces={useAuthStore.getState().workspaces}
    currentWorkspaceId={useAuthStore.getState().currentWorkspaceId} onSelectWorkspace={() => {}}
    onNewWorkspace={() => {}} onAction={() => {}} />;
}

function menu() {
  return render(sidebar());
}

test('MENU-B: one categorized menu has every tool with an icon, bookmarks at the top and no old lists or Pro switch', () => {
  useUIStore.setState({ isSidebarOpen: true });
  useLedgerStore.setState({ accounts, projects: [{ id: 'p1', name: 'Shop refit', budgetCents: 450000 }] as Project[] });
  menu();
  const all = screen.getByRole('navigation', { name: 'All tools' });
  const bookmarks = screen.getByRole('region', { name: 'Bookmarks' });
  assert.ok(bookmarks.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING, 'bookmarks stay above the categories');

  const summaries = all.closest('[role="region"]')!.querySelectorAll('summary');
  assert.equal(summaries.length, TOOL_TOPICS.length);
  for (const summary of summaries) assert.ok(summary.querySelector('svg'), 'every category has an icon');
  const toolButtons = [...all.querySelectorAll('button')];
  assert.equal(toolButtons.length, APP_TABS.length, 'every tool appears once in the one menu');
  for (const button of toolButtons) assert.ok(button.querySelector('svg'), `${button.textContent} has an icon`);

  const active = all.querySelector('[aria-current="page"]')!;
  assert.equal(active.textContent, 'Overview');
  assert.match(active.className, /option-state/);
  assert.equal(screen.queryByRole('navigation', { name: 'Daily tools' }), null);
  assert.equal(screen.queryByText('Show all tools'), null);
  assert.equal(screen.queryByText('More tools for this business'), null);
  assert.equal(screen.queryByLabelText('Pro mode'), null);
  assert.equal(screen.queryByRole('heading', { name: 'Projects' }), null);
  assert.ok(screen.getByRole('heading', { name: 'Balances by account type' }));
});

test('MENU-B UI-1: Overview and To review stand alone at the top, the selected page is highlighted, and long names are not cut off', () => {
  useUIStore.setState({ isSidebarOpen: true, language: 'en' });
  const { rerender } = render(sidebar('dashboard'));
  const all = screen.getByRole('navigation', { name: 'All tools' });
  const primary = screen.getByTestId('menu-primary');
  const firstCategory = all.querySelector('details')!;
  assert.equal(screen.queryByText('Every day'), null, 'there is no Every day group');
  assert.equal(all.querySelectorAll('summary').length, TOOL_TOPICS.length, 'only the remaining categories have summaries');
  assert.ok(primary.compareDocumentPosition(firstCategory) & Node.DOCUMENT_POSITION_FOLLOWING, 'the two primary pages sit above the categories');

  const overview = screen.getByTestId('nav-dashboard');
  const review = screen.getByTestId('nav-inbox');
  assert.equal(overview.textContent?.trim(), 'Overview');
  assert.equal(review.textContent?.trim(), 'To Review');
  assert.equal(overview.getAttribute('aria-current'), 'page');
  assert.match(overview.className, /option-state/);
  assert.equal(review.getAttribute('aria-current'), null);
  assert.ok(overview.querySelector('svg') && review.querySelector('svg'), 'both primary pages have an icon');

  for (const span of all.querySelectorAll('summary span.break-words, button > span')) {
    assert.equal(span.classList.contains('truncate'), false, `${span.textContent} is not cut off`);
    assert.match(span.className, /break-words/, `${span.textContent} wraps instead of clipping`);
  }
  for (const name of ['Payroll and loans', 'Settings and help']) {
    assert.ok([...all.querySelectorAll('summary')].some(summary => summary.textContent?.trim() === name), `${name} is shown in full`);
  }

  rerender(sidebar('inbox'));
  assert.equal(screen.getByTestId('nav-inbox').getAttribute('aria-current'), 'page');
  assert.equal(screen.getByTestId('nav-dashboard').getAttribute('aria-current'), null);
});

test('MENU-B UI-1: planted long names wrap with the full name on hover in English, Hebrew and Spanish', () => {
  const planted = {
    en: 'Northwind Harbour Freight and Customs Reporting',
    he: 'דוחות הובלה ומכסים של נמל צפון רוח',
    es: 'Informes de transporte y aduanas de Puerto Brisa del Norte',
  } as const;
  const tab = APP_TABS.find(item => item.id === 'reports')!;
  const originalLabel = tab.label;
  try {
    tab.label = { ...originalLabel, ...planted };
    useUIStore.setState({ isSidebarOpen: true, language: 'en' });
    const { rerender } = render(sidebar('dashboard'));
    for (const [language, direction] of [['en', 'ltr'], ['he', 'rtl'], ['es', 'ltr']] as const) {
      document.documentElement.lang = language;
      document.documentElement.dir = direction;
      act(() => { useUIStore.setState({ language }); });
      rerender(sidebar('dashboard'));
      const all = screen.getByTestId('nav-reports').closest('div[role="navigation"]')!;
      const button = screen.getByTestId('nav-reports');
      const label = button.querySelector('span')!;
      assert.equal(button.getAttribute('title'), planted[language], `${language}: full name on hover`);
      assert.equal(button.textContent?.trim(), planted[language], `${language}: full name shown`);
      assert.match(label.className, /break-words/, `${language}: long name wraps`);
      assert.equal(label.classList.contains('truncate'), false, `${language}: long name is not clipped`);
      assert.ok(button.className.includes('text-start'), `${language}: label starts on the reading side`);
      assert.equal(document.documentElement.dir, direction, `${language}: page direction`);
      for (const summary of all.querySelectorAll('summary')) {
        assert.equal(summary.getAttribute('title'), summary.textContent?.trim(), `${language}: category full name on hover`);
      }
    }
  } finally {
    tab.label = originalLabel;
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
  }
});

test('MENU-B: the selected page opens its category on load, stays open across language and RTL, and opens a new category on navigation', () => {
  useUIStore.setState({ isSidebarOpen: true, language: 'en' });
  localStorage.setItem('ledgerflow:all-tools-topics:v1', JSON.stringify(['sales']));

  const { rerender } = render(sidebar('reports'));
  const reports = screen.getByTestId('nav-reports').closest('details')!;
  assert.equal(reports.open, true, 'a deep link or reload opens the category of the active page');
  assert.equal(screen.getByTestId('nav-reports').getAttribute('aria-current'), 'page');

  fireEvent.click(reports.querySelector('summary')!);
  assert.equal(reports.open, true, 'the active page category stays open while the page is selected');

  document.documentElement.dir = 'rtl';
  act(() => { useUIStore.setState({ language: 'he' }); });
  assert.equal(document.documentElement.dir, 'rtl');
  assert.equal(screen.getByTestId('nav-reports').closest('details')!.open, true, 'the active category stays open after a language change in RTL');
  assert.equal(screen.getByTestId('nav-reports').getAttribute('aria-current'), 'page');

  rerender(sidebar('ledger'));
  const ledger = screen.getByTestId('nav-ledger').closest('details')!;
  assert.equal(ledger.open, true, 'navigating to a page in a closed category opens that category');
  assert.equal(screen.getByTestId('nav-ledger').getAttribute('aria-current'), 'page');
});

test('MENU-B: the closed rail centres the star, shortcuts and all-tools icon on one line', () => {
  useUIStore.setState({ isSidebarOpen: false });
  menu();
  const nav = screen.getByRole('navigation', { name: 'Main navigation' });
  const star = within(nav).getByRole('button', { name: /^Bookmark /i });
  const allTools = within(nav).getByRole('button', { name: 'Show all tools' });
  const daily = within(nav).getByRole('navigation', { name: 'Daily tools' });
  for (const control of [star, allTools, ...within(daily).getAllByRole('button')]) {
    assert.match(control.className, /\bjustify-center\b/, 'every rail icon is centred in the same column');
  }
  assert.equal(nav.querySelectorAll('[data-reorder-item]').length > 0, true);
});
