import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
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
afterEach(cleanup);

function menu() {
  return render(<Sidebar activeTab={'dashboard' as never} setActiveTab={() => {}} onLogout={() => {}} projects={[]}
    onNewProject={() => {}} workspaces={useAuthStore.getState().workspaces}
    currentWorkspaceId={useAuthStore.getState().currentWorkspaceId} onSelectWorkspace={() => {}}
    onNewWorkspace={() => {}} onAction={() => {}} />);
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
