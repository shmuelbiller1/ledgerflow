/**
 * Navigation access (P4.7 P2): one shared page-access rule closes the pin, Alt+number, action
 * bookmark, typed hash/URL and command-palette entry points. A refused request shows a clear
 * message and never leaves the current page.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import PinnedPagesBar from '../components/layout/PinnedPagesBar';
import BookmarksGroup from '../components/layout/BookmarksGroup';
import CommandPalette from '../components/layout/CommandPalette';
import MainViewSwitcher from '../components/layout/MainViewSwitcher';
import { pageLabel } from '../config/pageLabels';
import { APP_TABS, SCREEN_TABS_REGISTRY } from '../config/registry';
import { SCREEN_ACCESS_IDS, OWNER_ONLY_SCREEN_IDS, DEVELOPER_ONLY_SCREEN_IDS, SCREEN_MODULE_TABS } from '../config/screenAccess';
import { moduleOfTab } from '../lib/modules';
import { bookmarkStorageKey } from '../lib/bookmarks';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { WorkspaceRole } from '../hooks/useCurrentRole';
import { setComponentWorkspace } from './helpers/componentFixtures';

const realToastError = toast.error;
let errors: string[] = [];

function workspaceWith(role: WorkspaceRole = 'owner', modules?: Record<string, boolean>, isAdmin = false) {
  const workspace = setComponentWorkspace(role);
  useAuthStore.setState({ isAdmin, ...(modules ? { workspaces: [{ ...workspace, modules }] } : {}) });
  return workspace;
}

function resetLocation() {
  window.history.replaceState(null, '', '/#dashboard');
  useUIStore.setState({
    activeTab: 'dashboard' as never,
    pinnedPages: [],
    activeReportTab: 'pnl',
    activeSettingsTab: 'appearance',
    focusRecord: null,
    newRecord: null,
    isQuickEntryOpen: false,
    isImporterOpen: false,
    isSidebarOpen: false,
    developerMode: false,
    language: 'en',
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  errors = [];
  toast.error = ((message: unknown) => { errors.push(String(message)); return 'error'; }) as typeof toast.error;
  useLedgerStore.setState({ inventory: [] as never });
  resetLocation();
});

afterEach(() => {
  toast.error = realToastError;
  cleanup();
  useAuthStore.setState({ user: null, workspaces: [], currentWorkspaceId: null, isGuest: false, isAdmin: false });
  useLedgerStore.setState({ inventory: [] as never });
});

describe('Page access: five entry points use one rule', () => {
  test('the light page-access index matches the screen registry and module map', () => {
    assert.deepEqual([...SCREEN_ACCESS_IDS].sort(), SCREEN_TABS_REGISTRY.map(tab => tab.id).sort(), 'screen IDs');
    for (const tab of SCREEN_TABS_REGISTRY) {
      const flags = tab as { id: string; requiresOwner?: boolean; developerOnly?: boolean };
      assert.equal(OWNER_ONLY_SCREEN_IDS.has(flags.id), Boolean(flags.requiresOwner), `${flags.id} owner flag`);
      assert.equal(DEVELOPER_ONLY_SCREEN_IDS.has(flags.id), Boolean(flags.developerOnly), `${flags.id} developer flag`);
    }
    for (const tab of APP_TABS) assert.equal(SCREEN_MODULE_TABS[tab.id], moduleOfTab(tab.id), `${tab.id} module`);
  });

  test('a pin to an owner-only page is refused and leaves the current page open', () => {
    workspaceWith('owner', undefined, false);
    const page = { tab: 'system-command-center' };
    const label = pageLabel(page, 'en');
    useUIStore.setState({ pinnedPages: [page] });
    render(<PinnedPagesBar />);
    fireEvent.click(screen.getByText(label).closest('button')!);
    assert.equal(useUIStore.getState().activeTab, 'dashboard');
    assert.equal(window.location.hash, '#dashboard');
    assert.match(errors[0] || '', new RegExp(`You do not have access to ${label}`));

    act(() => { useAuthStore.setState({ isAdmin: true }); });
    fireEvent.click(screen.getByText(label).closest('button')!);
    assert.equal(useUIStore.getState().activeTab, 'system-command-center');
  });

  test('Alt+number refuses a pin whose module is off and stays on the current page', () => {
    workspaceWith('owner', { payroll: false });
    useUIStore.setState({ pinnedPages: [{ tab: 'payroll' }] });
    function AltHarness() {
      useKeyboardShortcuts({
        'alt+1': () => {
          const ui = useUIStore.getState();
          const page = ui.pinnedPages[0];
          if (page) ui.goToPage(page);
        },
      });
      return null;
    }
    render(<AltHarness />);
    fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
    assert.equal(useUIStore.getState().activeTab, 'dashboard');
    assert.equal(window.location.hash, '#dashboard');
    assert.match(errors[0] || '', /You do not have access to Payroll/);
  });

  test('an action bookmark is refused for a viewer and stays on the current page', () => {
    const workspace = workspaceWith('viewer');
    const uid = useAuthStore.getState().user!.uid;
    localStorage.setItem(bookmarkStorageKey(uid, workspace.id), JSON.stringify({
      version: 1,
      pages: [{ tab: 'sales', action: 'newInvoice' }],
    }));
    render(<BookmarksGroup expanded />);
    fireEvent.click(screen.getByRole('button', { name: 'Open bookmark New invoice' }));
    assert.equal(useUIStore.getState().activeTab, 'dashboard');
    assert.equal(useUIStore.getState().newRecord, null);
    assert.equal(window.location.hash, '#dashboard');
    assert.match(errors[0] || '', /Your role cannot create or change records/);
  });

  test('typed hash and direct URL refuse a page the role may not see, then allow the admin', () => {
    workspaceWith('owner', { payroll: false });
    render(<MainViewSwitcher activeTab="dashboard" />);
    act(() => {
      window.location.hash = '#payroll';
      window.dispatchEvent(new window.Event('hashchange'));
    });
    assert.equal(useUIStore.getState().activeTab, 'dashboard');
    assert.equal(window.location.hash, '#dashboard');
    assert.match(errors[0] || '', /You do not have access to Payroll/);

    // A first load of the owner-only URL shows the refusal panel, not the admin screen.
    act(() => {
      useUIStore.setState({ activeTab: 'system-command-center' as never });
      window.history.replaceState(null, '', '/#system-command-center');
    });
    cleanup();
    render(<MainViewSwitcher activeTab="system-command-center" />);
    assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Admin Panel/);
    assert.equal(screen.queryByText('Interface Refused'), null);

    act(() => { useAuthStore.setState({ isAdmin: true }); });
    cleanup();
    act(() => {
      resetLocation();
      window.location.hash = '#system-command-center';
      window.dispatchEvent(new window.Event('hashchange'));
    });
    assert.equal(useUIStore.getState().activeTab, 'system-command-center');
  });

  test('a command-palette result that points at a hidden module page is refused', async () => {
    workspaceWith('owner', { inventory: false });
    useLedgerStore.setState({
      inventory: [{ id: 'item-1', uid: 'test-user', workspaceId: 'component-workspace', sku: 'SKU-500', name: 'Blue Bolt', unitPriceCents: 450, unitCostCents: 200, quantityAtHand: 12, reorderPoint: 2, createdAt: '2026-01-01' }] as never,
    });
    render(<CommandPalette isOpen onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'SKU-500' } });
    await act(async () => { fireEvent.click(screen.getByText('Blue Bolt (SKU-500)')); });
    assert.equal(useUIStore.getState().activeTab, 'dashboard');
    assert.equal(useUIStore.getState().focusRecord, null);
    assert.equal(window.location.hash, '#dashboard');
    assert.match(errors[0] || '', /You do not have access to Inventory/);
  });
});
