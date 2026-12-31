import './helpers/dom';
import React from 'react';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Sidebar from '../components/layout/Sidebar';
import BottomNav from '../components/layout/BottomNav';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';

describe('F-19 Mobile navigation: sidebar as a phone bottom sheet', () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    useAuthStore.setState({
      isGuest: true,
      user: null,
      currentWorkspaceId: 'ws-phone',
      workspaces: [{ id: 'ws-phone', name: 'Phone Books', uid: 'guest', currency: 'USD' } as never],
    });
    useLedgerStore.setState({ accounts: [], projects: [] });
    useUIStore.setState({
      isSidebarOpen: false,
      isCommandPaletteOpen: false,
      isShortcutOverlayOpen: false,
      language: 'en',
      activeTab: 'dashboard',
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalInnerWidth });
  });

  const renderNav = (onSelectTab = (_tab: string) => {}) =>
    render(
      <>
        <Sidebar
          activeTab={useUIStore.getState().activeTab}
          setActiveTab={(t) => onSelectTab(String(t))}
          onLogout={() => {}}
          projects={[]}
          onNewProject={() => {}}
          workspaces={useAuthStore.getState().workspaces}
          currentWorkspaceId="ws-phone"
          onSelectWorkspace={() => {}}
          onNewWorkspace={() => {}}
          onAction={() => {}}
        />
        <BottomNav activeTab={useUIStore.getState().activeTab} onTabChange={onSelectTab} />
      </>,
    );

  test('tapping More in BottomNav opens Sidebar as a bottom-anchored full-width phone sheet with grab handle', () => {
    renderNav();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    assert.equal(nav.getAttribute('data-mobile-sheet'), 'closed');
    assert.match(nav.className, /\bhidden\b/);

    const moreBtn = within(screen.getByRole('navigation', { name: 'Phone navigation' })).getByRole('button', { name: 'More' });
    fireEvent.click(moreBtn);
    assert.equal(useUIStore.getState().isSidebarOpen, true);

    cleanup();
    renderNav();
    const openSheet = screen.getByRole('navigation', { name: 'Main navigation' });
    assert.equal(openSheet.getAttribute('data-mobile-sheet'), 'open');
    assert.match(openSheet.className, /\bfixed\b/);
    assert.match(openSheet.className, /\binset-x-0\b/);
    assert.match(openSheet.className, /\bbottom-0\b/);
    assert.match(openSheet.className, /\bw-full\b/);
    assert.match(openSheet.className, /\brounded-t-2xl\b/);
    assert.ok(openSheet.className.includes('max-h-[calc(100dvh-1.75rem)]'));
    assert.ok(openSheet.className.includes('lg:start-0'));
    assert.ok(openSheet.querySelector('[data-testid="mobile-sheet-handle"]'));
  });

  test('Escape dismisses the phone bottom sheet unless a modal dialog is open on top', () => {
    useUIStore.setState({ isSidebarOpen: true });
    renderNav();
    assert.equal(useUIStore.getState().isSidebarOpen, true);

    // When a modal dialog is mounted, Escape belongs to the dialog first
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(useUIStore.getState().isSidebarOpen, true);
    document.body.removeChild(dialog);

    // When a nested control (e.g. WorkspaceSwitcher) already handled Escape via preventDefault(), keep the sheet open
    act(() => {
      const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      handled.preventDefault();
      window.dispatchEvent(handled);
    });
    assert.equal(useUIStore.getState().isSidebarOpen, true);

    // With no modal dialog open on a phone viewport, Escape closes the bottom sheet
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(useUIStore.getState().isSidebarOpen, false);
  });

  test('Escape does not collapse the desktop rail at >= 1024px', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
    useUIStore.setState({ isSidebarOpen: true });
    renderNav();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(useUIStore.getState().isSidebarOpen, true);
  });
});
