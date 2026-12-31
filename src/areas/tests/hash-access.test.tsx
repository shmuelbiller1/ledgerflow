/**
 * P2.1 hash access: every way into a screen passes the one guard in MainViewSwitcher.
 * Typed hash/address bar, saved/pasted link, Alt+number, pin, bookmark, command palette and
 * back/forward must show the not-allowed page for a role that may not see the screen, and
 * must still open the screen for a role that may.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PinnedPagesBar from '../components/layout/PinnedPagesBar';
import BookmarksGroup from '../components/layout/BookmarksGroup';
import CommandPalette from '../components/layout/CommandPalette';
import MainViewSwitcher from '../components/layout/MainViewSwitcher';
import { pageLabel } from '../config/pageLabels';
import { APP_TABS, SCREEN_TABS_REGISTRY, VIEW_COMPONENTS } from '../config/registry';
import { SCREEN_ACCESS_IDS, OWNER_ONLY_SCREEN_IDS, DEVELOPER_ONLY_SCREEN_IDS, SCREEN_MODULE_TABS } from '../areas/platform/domain/screenAccess';
import { moduleOfTab } from '../lib/modules';
import { bookmarkStorageKey } from '../lib/bookmarks';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import type { WorkspaceRole } from '../hooks/useCurrentRole';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetchWithBodies } from './helpers/dom';
import { getSupabase } from '../lib/db/client';

function workspaceWith(role: WorkspaceRole = 'owner', modules?: Record<string, boolean>, isAdmin = false) {
  const workspace = setComponentWorkspace(role);
  useAuthStore.setState({ isAdmin, ...(modules ? { workspaces: [{ ...workspace, modules }] } : {}) });
  return workspace;
}

function ScreenHost() {
  const activeTab = useUIStore(s => s.activeTab);
  return <MainViewSwitcher activeTab={activeTab} />;
}

function probeFor(tab: string) {
  const original = VIEW_COMPONENTS[tab];
  const Probe = () => <p>Screen mounted: {tab}</p>;
  VIEW_COMPONENTS[tab] = Probe;
  return () => { VIEW_COMPONENTS[tab] = original; };
}

function goHash(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new window.Event('hashchange'));
  });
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
    isSidebarOpen: false,
    developerMode: false,
    language: 'en',
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetLocation();
  useLedgerStore.setState({ inventory: [] as never });
});

afterEach(async () => {
  cleanup();
  useAuthStore.setState({ user: null, workspaces: [], currentWorkspaceId: null, isGuest: false, isAdmin: false });
  useLedgerStore.setState({ inventory: [] as never });
  await getSupabase().auth.dispose();
});

describe('Hash access: one guard closes every way into a screen', () => {
  test('the screen index matches the registry and module map', () => {
    assert.deepEqual([...SCREEN_ACCESS_IDS].sort(), SCREEN_TABS_REGISTRY.map(tab => tab.id).sort(), 'screen IDs');
    for (const tab of SCREEN_TABS_REGISTRY) {
      const flags = tab as { id: string; requiresOwner?: boolean; developerOnly?: boolean };
      assert.equal(OWNER_ONLY_SCREEN_IDS.has(flags.id), Boolean(flags.requiresOwner), `${flags.id} owner flag`);
      assert.equal(DEVELOPER_ONLY_SCREEN_IDS.has(flags.id), Boolean(flags.developerOnly), `${flags.id} developer flag`);
    }
    for (const tab of APP_TABS) assert.equal(SCREEN_MODULE_TABS[tab.id], moduleOfTab(tab.id), `${tab.id} module`);
  });

  test('typed hash and address bar: a switched-off module stays closed, and opens when the module is on', async () => {
    const restore = probeFor('payroll');
    try {
      workspaceWith('owner', { payroll: false });
      render(<ScreenHost />);
      goHash('#payroll');
      assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Payroll/);
      assert.equal(screen.queryByText('Screen mounted: payroll'), null);

      cleanup();
      resetLocation();
      workspaceWith('owner', { payroll: true });
      render(<ScreenHost />);
      goHash('#payroll');
      assert.ok(await screen.findByText('Screen mounted: payroll'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('typed hash and address bar: owner-only Admin Panel refuses a viewer and an accountant, and opens for a platform admin', async () => {
    const restore = probeFor('system-command-center');
    try {
      for (const role of ['viewer', 'accountant'] as const) {
        cleanup();
        resetLocation();
        workspaceWith(role, undefined, false);
        render(<ScreenHost />);
        goHash('#system-command-center');
        assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Admin Panel/);
        assert.equal(screen.queryByText('Screen mounted: system-command-center'), null);
      }

      cleanup();
      resetLocation();
      workspaceWith('owner', undefined, true);
      render(<ScreenHost />);
      goHash('#system-command-center');
      assert.ok(await screen.findByText('Screen mounted: system-command-center'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('saved or pasted link first load: a module-off screen is not mounted; the same link opens when the module is on', async () => {
    const restore = probeFor('payroll');
    try {
      workspaceWith('owner', { payroll: false });
      window.history.replaceState(null, '', '/#payroll');
      useUIStore.setState({ activeTab: 'payroll' as never });
      render(<ScreenHost />);
      assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Payroll/);
      assert.equal(screen.queryByText('Screen mounted: payroll'), null);

      cleanup();
      resetLocation();
      workspaceWith('owner', { payroll: true });
      window.history.replaceState(null, '', '/#payroll');
      useUIStore.setState({ activeTab: 'payroll' as never });
      render(<ScreenHost />);
      assert.ok(await screen.findByText('Screen mounted: payroll'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('Alt+1 to 9: a pin to a module-off screen is refused; the pin opens when the module is on', async () => {
    const restore = probeFor('inventory');
    try {
      workspaceWith('owner', { inventory: false });
      useUIStore.setState({ pinnedPages: [{ tab: 'inventory' }] });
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
      render(<><AltHarness /><ScreenHost /></>);
      fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
      assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Inventory/);
      assert.equal(screen.queryByText('Screen mounted: inventory'), null);

      cleanup();
      resetLocation();
      workspaceWith('owner', { inventory: true });
      useUIStore.setState({ pinnedPages: [{ tab: 'inventory' }] });
      render(<><AltHarness /><ScreenHost /></>);
      fireEvent.keyDown(window, { key: '1', code: 'Digit1', altKey: true });
      assert.ok(await screen.findByText('Screen mounted: inventory'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('pin button: a pin to a module-off screen is refused; the pin opens when the module is on', async () => {
    const restore = probeFor('budgets');
    try {
      workspaceWith('owner', { budgets: false });
      const page = { tab: 'budgets' };
      const label = pageLabel(page, 'en');
      useUIStore.setState({ pinnedPages: [page] });
      render(<><PinnedPagesBar /><ScreenHost /></>);
      fireEvent.click(screen.getByText(label).closest('button')!);
      assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Budgets/);
      assert.equal(screen.queryByText('Screen mounted: budgets'), null);

      cleanup();
      resetLocation();
      workspaceWith('owner', { budgets: true });
      useUIStore.setState({ pinnedPages: [page] });
      render(<><PinnedPagesBar /><ScreenHost /></>);
      fireEvent.click(screen.getByText(label).closest('button')!);
      assert.ok(await screen.findByText('Screen mounted: budgets'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('action bookmark: a viewer is refused; an owner gets the screen', async () => {
    const restore = probeFor('sales');
    try {
      const workspace = workspaceWith('viewer');
      const uid = useAuthStore.getState().user!.uid;
      localStorage.setItem(bookmarkStorageKey(uid, workspace.id), JSON.stringify({
        version: 1,
        pages: [{ tab: 'sales', action: 'newInvoice' }],
      }));
      render(<><BookmarksGroup expanded /><ScreenHost /></>);
      fireEvent.click(screen.getByRole('button', { name: 'Open bookmark New invoice' }));
      assert.match(screen.getByRole('alert').textContent || '', /Your role cannot create or change records/);
      assert.equal(screen.queryByText('Screen mounted: sales'), null);
      assert.equal(useUIStore.getState().newRecord, 'invoice');

      cleanup();
      localStorage.clear();
      resetLocation();
      const ownerWorkspace = workspaceWith('owner');
      const ownerUid = useAuthStore.getState().user!.uid;
      localStorage.setItem(bookmarkStorageKey(ownerUid, ownerWorkspace.id), JSON.stringify({
        version: 1,
        pages: [{ tab: 'sales', action: 'newInvoice' }],
      }));
      render(<><BookmarksGroup expanded /><ScreenHost /></>);
      fireEvent.click(screen.getByRole('button', { name: 'Open bookmark New invoice' }));
      assert.ok(await screen.findByText('Screen mounted: sales'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { restore(); }
  });

  test('command palette: a result on a switched-off module is refused; the same result opens when the module is on', async () => {
    const restore = probeFor('inventory');
    const send = globalThis.fetch;
    // the palette also asks the server: it finds nothing here, and must not answer "not available" in the middle of the test
    stubFetchWithBodies(200, { hits: [], count: 0, terms: [] });
    try {
      workspaceWith('owner', { inventory: false });
      useLedgerStore.setState({
        inventory: [{ id: 'item-1', uid: 'test-user', workspaceId: 'component-workspace', sku: 'SKU-500', name: 'Blue Bolt', unitPriceCents: 450, unitCostCents: 200, quantityAtHand: 12, reorderPoint: 2, createdAt: '2026-01-01' }] as never,
      });
      render(<><CommandPalette isOpen onClose={() => {}} /><ScreenHost /></>);
      fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'SKU-500' } });
      await act(async () => { fireEvent.click(screen.getByText('Blue Bolt (SKU-500)')); });
      assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Inventory/);
      assert.equal(screen.queryByText('Screen mounted: inventory'), null);

      cleanup();
      resetLocation();
      workspaceWith('owner', { inventory: true });
      useLedgerStore.setState({
        inventory: [{ id: 'item-1', uid: 'test-user', workspaceId: 'component-workspace', sku: 'SKU-500', name: 'Blue Bolt', unitPriceCents: 450, unitCostCents: 200, quantityAtHand: 12, reorderPoint: 2, createdAt: '2026-01-01' }] as never,
      });
      render(<><CommandPalette isOpen onClose={() => {}} /><ScreenHost /></>);
      fireEvent.change(screen.getByLabelText('Search commands or enter a transaction'), { target: { value: 'SKU-500' } });
      await act(async () => { fireEvent.click(screen.getByText('Blue Bolt (SKU-500)')); });
      assert.ok(await screen.findByText('Screen mounted: inventory'));
      assert.equal(screen.queryByRole('alert'), null);
    } finally { globalThis.fetch = send; restore(); }
  });

  test('back and forward: a forbidden hash shows the refusal, and going back opens the allowed screen again', async () => {
    workspaceWith('owner', { payroll: false });
    window.history.replaceState(null, '', '/#glossary');
    useUIStore.setState({ activeTab: 'glossary' as never });
    render(<ScreenHost />);
    assert.ok(await screen.findByRole('heading', { name: 'Accounting glossary' }));
    assert.equal(screen.queryByRole('alert'), null);

    goHash('#payroll');
    assert.match(screen.getByRole('alert').textContent || '', /You do not have access to Payroll/);
    assert.equal(screen.queryByRole('heading', { name: 'Accounting glossary' }), null);

    goHash('#glossary');
    await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Accounting glossary' })));
    assert.equal(screen.queryByRole('alert'), null);
  });
});
